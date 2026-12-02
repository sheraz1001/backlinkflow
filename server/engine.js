/**
 * Submission engine: one site → one directory, in a real headless Chromium.
 *
 *   open (with saved login cookies) → find the real submit page if we only have a homepage
 *   → stop for a human on CAPTCHA / login walls (never bypassed)
 *   → read the form → AI maps fields to the site's copy (heuristic fallback)
 *   → fill (incl. logo upload) → submit → verify → screenshot proof
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import { chromium } from 'playwright';
import { one, run, PROOF_DIR, domainOf } from './db.js';
import { chatJSON, aiConfigured } from './ai.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SUCCESS_RE = /(thank you|thanks for|submitted|submission (has been )?received|we'?ve received|we('| wi)ll review|under review|pending (review|approval)|awaiting (review|approval|moderation)|successfully (added|submitted|created)|has been (added|submitted|listed|created)|check your (e-?mail|inbox)|confirm(ation)? (e-?mail|link)|verify your e-?mail)/i;
const CHECK_EMAIL_RE = /(check your (e-?mail|inbox)|confirm(ation)? (e-?mail|link)|verify your e-?mail|activation (e-?mail|link))/i;
const SUBMIT_LINK_RE = /(submit( (a|your))? ?(site|tool|link|url|listing|website|startup|product|app|business)?|add (a |your )?(site|tool|listing|link|url|website|startup|product|app|business)|list your|get listed|suggest (a )?(site|tool|link)|add listing|free listing|claim your listing)/i;

let browserPromise = null;
async function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'] });
    browserPromise.then((b) => b.on('disconnected', () => { browserPromise = null; })).catch(() => { browserPromise = null; });
  }
  return browserPromise;
}
export async function getBrowserPage() {
  const browser = await getBrowser();
  const context = await browser.newContext({ userAgent: UA });
  const page = await context.newPage();
  return { page, close: () => context.close().catch(() => {}) };
}
export async function closeEngine() { if (browserPromise) { const b = await browserPromise.catch(() => null); browserPromise = null; await b?.close().catch(() => {}); } }

async function detectCaptcha(page) {
  return page.evaluate(() => {
    const sel = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], iframe[title*="captcha" i], img[src*="captcha" i], input[name*="captcha" i]';
    const el = document.querySelector(sel);
    if (!el) return null;
    const s = (el.getAttribute('src') || el.className || el.getAttribute('name') || '').toString();
    if (/hcaptcha/i.test(s)) return 'hCaptcha';
    if (/turnstile|cloudflare/i.test(s)) return 'Cloudflare Turnstile';
    if (/recaptcha/i.test(s)) return 'reCAPTCHA';
    return 'CAPTCHA';
  }).catch(() => null);
}

async function isBotWall(page) {
  const t = (await page.title().catch(() => '')) + ' ' + ((await page.textContent('body').catch(() => '')) || '').slice(0, 600);
  return /(just a moment|attention required|verify you are human|checking your browser|access denied|are you a robot)/i.test(t);
}

/** Tag every visible field of the main form with data-blf and return descriptors. */
async function readForm(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
    };
    const forms = [...document.querySelectorAll('form')];
    const score = (f) => f.querySelectorAll('textarea').length * 3 + f.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button])').length
      - (f.querySelector('input[type=password]') ? 4 : 0) - (f.querySelector('input[type=search]') && f.querySelectorAll('input').length < 3 ? 6 : 0);
    const root = forms.sort((a, b) => score(b) - score(a))[0] || document.body;
    const labelOf = (el) => {
      if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.textContent.replace(/\s+/g, ' ').trim(); }
      const p = el.closest('label'); if (p) return p.textContent.replace(/\s+/g, ' ').trim();
      const wrap = el.closest('.field, .form-group, .form-field, .form-item, .input-group, div');
      const lab = wrap?.querySelector('label, .label, legend'); if (lab) return lab.textContent.replace(/\s+/g, ' ').trim();
      return el.getAttribute('aria-label') || '';
    };
    const out = []; let i = 0;
    for (const el of root.querySelectorAll('input, textarea, select')) {
      const type = (el.getAttribute('type') || el.tagName).toLowerCase();
      if (['hidden', 'submit', 'button', 'image', 'reset', 'password', 'search'].includes(type)) continue;
      if (!visible(el) && type !== 'file' && type !== 'checkbox' && type !== 'radio') continue;
      const name = el.getAttribute('name') || '';
      if (/(captcha|honeypot|hp_|_wpnonce|csrf|token)/i.test(name)) continue;
      el.setAttribute('data-blf', String(i));
      out.push({
        idx: i++, tag: el.tagName.toLowerCase(), type, name, id: el.id || '',
        label: labelOf(el).slice(0, 120), placeholder: el.getAttribute('placeholder') || '',
        required: el.required || el.getAttribute('aria-required') === 'true',
        maxlength: el.maxLength > 0 ? el.maxLength : undefined,
        options: el.tagName === 'SELECT' ? [...el.options].map((o) => o.text.trim()).filter(Boolean).slice(0, 60) : undefined,
        value: type === 'radio' || type === 'checkbox' ? (el.value || '') : undefined,
        accept: el.getAttribute('accept') || undefined,
      });
    }
    let btn = root.querySelector('button[type=submit], input[type=submit]') ||
      [...root.querySelectorAll('button, a.button, a.btn, [role=button]')].find((b) => /(submit|send|add|save|create|publish|list|launch|continue|next)/i.test(b.textContent || b.value || ''));
    if (btn) btn.setAttribute('data-blf-submit', '1');
    return { fields: out, hasSubmit: Boolean(btn), formFound: root.tagName === 'FORM' };
  });
}

/** Heuristic mapping when no AI is configured. */
function heuristicMap(fields, p) {
  const m = [];
  const has = (f, re) => re.test(`${f.label} ${f.placeholder} ${f.name} ${f.id}`);
  for (const f of fields) {
    if (f.type === 'checkbox') { if (f.required && has(f, /(agree|terms|accept|confirm|consent)/i)) m.push({ idx: f.idx, value: true }); continue; }
    if (f.type === 'radio' || f.type === 'file') continue;
    if (f.type === 'email' || has(f, /e-?mail/i)) m.push({ idx: f.idx, value: p.email });
    else if (f.type === 'url' || has(f, /(url|website|link|homepage|domain)/i)) m.push({ idx: f.idx, value: p.url });
    else if (f.tag === 'textarea' || has(f, /(desc|about|detail|summary)/i)) m.push({ idx: f.idx, value: p.description });
    else if (has(f, /(tagline|slogan|short)/i)) m.push({ idx: f.idx, value: p.tagline });
    else if (has(f, /(tag|keyword)/i)) m.push({ idx: f.idx, value: p.tags });
    else if (has(f, /(name|title|product|tool|site|business|company)/i)) m.push({ idx: f.idx, value: p.name });
    else if (f.tag === 'select' && has(f, /categor/i)) m.push({ idx: f.idx, value: f.options?.find((o) => !/^(select|choose|--)/i.test(o)) || '' });
  }
  return m;
}

async function aiMap(fields, p, dir) {
  const r = await chatJSON(
    `You fill directory submission forms for the website owner. Map each form field to a value using ONLY the site data given.
Rules: never invent facts, prices, phone numbers, addresses or people; leave a field out if no data fits (unless required — then use the closest honest value).
Respect maxlength. For selects return one of the exact option texts. For checkboxes return true only for required terms/consent boxes, never newsletters or marketing.
For radio groups pick the free/basic option when it is about pricing. For file inputs return "logo" only if it asks for a logo/icon/image/screenshot.
Personal name fields: use the site/brand name. Output JSON: {"fields":[{"idx":number,"value":string|boolean}]}`,
    `Directory: ${dir.name} (${dir.submit_url})
Site data: ${JSON.stringify({ name: p.name, url: p.url, email: p.email, tagline: p.tagline, short_description: p.short_desc, description: p.description, tags: p.tags, category: p.category, country: p.country })}
Form fields: ${JSON.stringify(fields)}`,
    { maxTokens: 1500, temperature: 0.1 }
  );
  return Array.isArray(r.fields) ? r.fields : [];
}

async function downloadLogo(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const ext = (res.headers.get('content-type') || '').includes('png') ? '.png' : (res.headers.get('content-type') || '').includes('svg') ? '.svg' : '.jpg';
    const f = path.join(os.tmpdir(), `blf-logo-${Date.now()}${ext}`);
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
    return f;
  } catch { return null; }
}

async function fill(page, fields, mapping, p) {
  let filled = 0; let logoFile = null;
  for (const m of mapping) {
    const f = fields.find((x) => x.idx === Number(m.idx));
    if (!f || m.value === undefined || m.value === null || m.value === '') continue;
    const loc = page.locator(`[data-blf="${f.idx}"]`);
    try {
      if (f.type === 'checkbox') { if (m.value === true || m.value === 'true') { await loc.check({ force: true, timeout: 5000 }); filled++; } continue; }
      if (f.type === 'radio') { await loc.check({ force: true, timeout: 5000 }); filled++; continue; }
      if (f.type === 'file') {
        if (String(m.value) === 'logo') { logoFile ??= await downloadLogo(p.logo_url); if (logoFile) { await loc.setInputFiles(logoFile); filled++; } }
        continue;
      }
      if (f.tag === 'select') {
        await loc.selectOption({ label: String(m.value) }, { timeout: 5000 }).catch(() => loc.selectOption(String(m.value), { timeout: 5000 }));
        filled++; continue;
      }
      let v = String(m.value);
      if (f.maxlength && v.length > f.maxlength) v = v.slice(0, f.maxlength);
      await loc.fill(v, { timeout: 8000 });
      filled++;
    } catch { /* one stubborn field should not sink the run */ }
  }
  if (logoFile) fs.rmSync(logoFile, { force: true });
  return filled;
}

async function findSubmitPage(page, dir) {
  const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => ({ text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80), href: a.href })));
  const host = domainOf(dir.submit_url);
  const cand = links.filter((l) => domainOf(l.href) === host && (SUBMIT_LINK_RE.test(l.text) || /\/(submit|add|new|suggest|list-?your|get-?listed)[\w-]*\/?$/i.test(l.href)));
  return cand[0]?.href || null;
}

/**
 * Run one submission. Returns { status, reason, proof, listing_url, filled }.
 * status: submitted | needs_human | failed
 */
export async function runSubmission({ site, dir, payload, onLearn = () => {} }) {
  const browser = await getBrowser();
  const context = await browser.newContext({ userAgent: UA, viewport: { width: 1366, height: 900 }, locale: 'en-US' });
  const saved = one('SELECT cookies FROM logins WHERE domain=?', dir.domain);
  if (saved) { try { await context.addCookies(JSON.parse(saved.cookies)); } catch { /* bad cookie json */ } }
  const page = await context.newPage();
  const proofName = `${site.id}-${dir.id}-${Date.now()}.png`;
  const proofPath = path.join(PROOF_DIR, proofName);
  const shot = async () => { await page.screenshot({ path: proofPath, fullPage: false }).catch(() => {}); return fs.existsSync(proofPath) ? proofName : null; };
  try {
    const resp = await page.goto(dir.submit_url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(2500);
    if (resp && resp.status() === 404) return { status: 'failed', reason: 'Submit page returns 404', dead: true };
    if (await isBotWall(page)) { onLearn({ has_captcha: 1 }); return { status: 'needs_human', reason: 'Bot protection page (Cloudflare or similar)', proof: await shot() }; }

    let form = await readForm(page);
    const fillable = (fm) => fm.fields.filter((f) => !['checkbox', 'radio', 'file'].includes(f.type)).length;
    if (fillable(form) < 2) {
      const next = await findSubmitPage(page, dir);
      if (next && next !== page.url()) {
        await page.goto(next, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(2500);
        form = await readForm(page);
        if (fillable(form) >= 2) onLearn({ submit_url: next, homepage_only: 0 });
      }
    }
    const captcha = await detectCaptcha(page);
    if (captcha) { onLearn({ has_captcha: 1 }); return { status: 'needs_human', reason: `${captcha} on the form`, proof: await shot() }; }
    const hasPassword = await page.locator('input[type=password]:visible').count().catch(() => 0);
    if (fillable(form) < 2 && hasPassword) {
      onLearn({ needs_login: 1 });
      return { status: 'needs_human', reason: saved ? 'Saved login expired — log in again' : 'Login required (add a saved login to automate)', proof: await shot() };
    }
    if (fillable(form) < 2) return { status: 'needs_human', reason: 'No submission form found on this page', proof: await shot() };

    const mapping = aiConfigured() ? await aiMap(form.fields, payload, dir).catch(() => heuristicMap(form.fields, payload)) : heuristicMap(form.fields, payload);
    const filled = await fill(page, form.fields, mapping, payload);
    if (filled < 2) return { status: 'needs_human', reason: 'Could not fill the form automatically', proof: await shot() };
    const missing = await page.evaluate(() => [...document.querySelectorAll('[data-blf]')].filter((el) => el.required && !el.value && el.type !== 'checkbox' && el.type !== 'file').map((el) => el.name || el.id).slice(0, 5));
    if (missing.length) return { status: 'needs_human', reason: `Required fields we have no data for: ${missing.join(', ')}`, proof: await shot() };

    const before = page.url();
    const btn = page.locator('[data-blf-submit="1"]').first();
    if (await btn.count()) await btn.click({ timeout: 10000 }).catch(() => btn.click({ force: true, timeout: 5000 }));
    else await page.locator('[data-blf]').last().press('Enter');
    await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3500);

    const body = ((await page.textContent('body').catch(() => '')) || '').slice(0, 20000);
    const after = await detectCaptcha(page);
    const proof = await shot();
    if (SUCCESS_RE.test(body) || (page.url() !== before && !(await readForm(page)).fields.length)) {
      return { status: 'submitted', reason: CHECK_EMAIL_RE.test(body) ? 'Submitted — waiting for email confirmation' : 'Submitted — success message seen', proof, listing_url: page.url() !== before ? page.url() : null, filled };
    }
    if (after) { onLearn({ has_captcha: 1 }); return { status: 'needs_human', reason: `${after} appeared after submitting`, proof }; }
    if (/(already (exists|submitted|listed)|duplicate)/i.test(body)) return { status: 'submitted', reason: 'Directory says the site is already listed/submitted', proof, filled };
    return { status: 'needs_human', reason: 'Submitted but no success message — please check', proof, filled };
  } catch (e) {
    return { status: 'failed', reason: `Browser error: ${String(e.message).split('\n')[0].slice(0, 160)}`, proof: await shot() };
  } finally {
    await context.close().catch(() => {});
  }
}

/** Does a page contain a link to the site? Used by the live-link checker. */
export async function pageLinksTo(url, siteDomain) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': UA } });
    if (!res.ok) return { ok: false, status: res.status };
    const html = await res.text();
    const re = new RegExp(`href=["'][^"']*${siteDomain.replace(/\./g, '\\.')}[^"']*["'][^>]*>`, 'ig');
    const m = html.match(re) || [];
    return { ok: m.length > 0, nofollow: m.length > 0 && m.every((a) => /rel=["'][^"']*nofollow/i.test(a)) };
  } catch { return { ok: false }; }
}

export function learn(dirId, patch) {
  const keys = Object.keys(patch).filter((k) => ['has_captcha', 'needs_login', 'homepage_only', 'submit_url', 'auto_ok'].includes(k));
  if (!keys.length) return;
  try {
    run(`UPDATE directories SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => patch[k]), dirId);
  } catch {
    // The learned submit URL already exists as another entry in this category — keep the other flags.
    const rest = keys.filter((k) => k !== 'submit_url');
    if (rest.length) run(`UPDATE directories SET ${rest.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...rest.map((k) => patch[k]), dirId);
  }
}
