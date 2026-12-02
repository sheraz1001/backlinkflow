/**
 * Directory finder: searches the web for new submission pages in each site's niche,
 * checks each one really has a submission form, and adds it to the database.
 * Needs a search API key (Brave Search or Serper) in Settings.
 */
import { one, all, run, getSetting, log, domainOf } from './db.js';
import { chatJSON, aiConfigured } from './ai.js';
import { queueSite } from './directories.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36';
const SKIP = /(facebook|twitter|x\.com|linkedin|youtube|instagram|pinterest|reddit|quora|medium|wikipedia|amazon|google|bing|github\.com\/(?!.*awesome))/i;

export function searchConfigured() { return Boolean(getSetting('search_api_key')); }

async function search(q) {
  const key = getSetting('search_api_key');
  const provider = getSetting('search_provider');
  if (provider === 'serper') {
    const r = await fetch('https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ q, num: 20 }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Serper HTTP ${r.status}`);
    return ((await r.json()).organic || []).map((x) => ({ url: x.link, title: x.title, snippet: x.snippet || '' }));
  }
  const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=20`, { headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Brave HTTP ${r.status}`);
  return ((await r.json()).web?.results || []).map((x) => ({ url: x.url, title: x.title, snippet: x.description || '' }));
}

/** Cheap check: does this page carry a real submission form? */
async function hasSubmissionForm(url) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': UA } });
    if (!r.ok) return null;
    const html = (await r.text()).slice(0, 400000);
    const form = /<form[\s\S]*?<\/form>/i.test(html);
    const fields = (html.match(/<(input|textarea)\b/gi) || []).length;
    const words = /(submit|add (your )?(site|listing|link|business|url)|get listed|suggest)/i.test(html);
    const paidOnly = /(only paid|paid listing only|\$\d+\s*(\/|per)\s*(listing|submission))/i.test(html) && !/free (listing|submission)/i.test(html);
    const captcha = /(g-recaptcha|h-captcha|cf-turnstile|data-sitekey)/i.test(html);
    if (!form || fields < 3 || !words) return null;
    const title = (html.match(/<title[^>]*>([^<]*)/i)?.[1] || domainOf(url)).trim().slice(0, 80);
    return { title, paidOnly, captcha, finalUrl: r.url || url };
  } catch { return null; }
}

function queriesFor(site) {
  const n = site.niche || site.tags.split(',')[0] || 'website';
  const c = site.country && site.country !== 'global' ? ` ${site.country}` : '';
  return [
    `${n} directory "submit your site"`,
    `${n}${c} "add listing" free directory`,
    `"submit a link" ${n} resources`,
    `${n} websites list "suggest a site"`,
    `best ${n} directories submit free`,
  ];
}

/** Main category for discovered directories of a site: its most specific category. */
function categoryFor(site) {
  const generic = new Set(['general', 'dr-tracker', 'linkinbio', 'community', 'reddit', 'awesome']);
  return (site.categories || '').split(',').map((s) => s.trim()).find((c) => c && !generic.has(c)) || 'general';
}

export async function discover({ maxPerSite = 15 } = {}) {
  if (!searchConfigured()) return { skipped: true, reason: 'No search API key' };
  const sites = all('SELECT * FROM sites WHERE active=1');
  const known = new Set(all('SELECT domain FROM directories').map((r) => r.domain));
  let added = 0;
  for (const site of sites) {
    let n = 0;
    const cands = new Map();
    for (const q of queriesFor(site)) {
      try { for (const r of await search(q)) { const d = domainOf(r.url); if (d && !known.has(d) && !SKIP.test(d) && !cands.has(d)) cands.set(d, r); } }
      catch (e) { log('discover', `Search failed: ${e.message}`, { level: 'warn' }); break; }
    }
    for (const [d, r] of cands) {
      if (n >= maxPerSite) break;
      const f = await hasSubmissionForm(r.url);
      if (!f || f.paidOnly) continue;
      // Optional AI sanity check: is this a directory that links back to listed sites?
      if (aiConfigured()) {
        try {
          const v = await chatJSON('You judge whether a web page is a legitimate directory/resource list where a website can submit itself and get a public listing with a link. Reject spam link farms, PBNs, paid-only, and unrelated pages. Output JSON {"ok":boolean,"reason":string}.',
            `Page: ${r.url}\nTitle: ${f.title}\nSnippet: ${r.snippet}\nSite to list: ${site.name} (${site.niche})`, { maxTokens: 120 });
          if (!v.ok) continue;
        } catch { /* keep going without the AI check */ }
      }
      const res = run(`INSERT OR IGNORE INTO directories(name, submit_url, domain, category, niches, type, auto, status, notes, source, has_captcha)
        VALUES(?,?,?,?,?, 'form', 'manual', 'new', ?, 'discovered', ?)`,
        f.title, f.finalUrl, d, categoryFor(site), site.niche, `[found ${new Date().toISOString().slice(0, 10)} for ${site.domain}: ${r.snippet.slice(0, 140)}]`, f.captcha ? 1 : 0);
      if (res.changes) { known.add(d); added++; n++; }
    }
    if (n) { log('discover', `Found ${n} new directories for ${site.domain} (${site.niche})`, { site_id: site.id }); queueSite(site.id); }
  }
  return { added };
}

/** Add one directory by hand (from the dashboard). */
export async function addManual({ url, name, category }) {
  const f = await hasSubmissionForm(url);
  const r = run(`INSERT OR IGNORE INTO directories(name, submit_url, domain, category, type, auto, status, source, has_captcha, notes)
    VALUES(?,?,?,?, 'form', 'manual', 'alive', 'manual', ?, ?)`, name || f?.title || domainOf(url), url, domainOf(url), category || 'general',
    f?.captcha ? 1 : 0, f ? '' : '[form not detected on add — will try to find the submit page]');
  return { added: r.changes > 0, formDetected: Boolean(f), id: one('SELECT id FROM directories WHERE submit_url=? AND category=?', url, category || 'general')?.id };
}
