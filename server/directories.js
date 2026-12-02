/**
 * Directory database: import/sync from directories.yaml, queueing, health checks.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { db, one, all, run, tx, log, domainOf, getSetting } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_YAML = path.resolve(__dirname, '..', 'data', 'directories.yaml');
const REMOTE_YAML = process.env.DIRECTORIES_YAML_URL ||
  'https://raw.githubusercontent.com/sheraz1001/backlinkflow/main/data/directories.yaml';

export const CATEGORY_INFO = {
  ai: 'AI tools & AI products',
  startup: 'Startups, SaaS & product launches',
  general: 'General web directories (any site)',
  travel: 'Travel sites, blogs & booking',
  community: 'Communities & forums',
  reddit: 'Subreddits (manual, account-based)',
  awesome: 'GitHub awesome lists',
  'dr-tracker': 'DR / domain-rating trackers (any site)',
  linkinbio: 'Link-in-bio profiles (any site)',
  coupon: 'Coupon & deal sites (stores)',
  coupon_sites: 'Coupon & deal sites (stores)',
  'ai-zh': 'Chinese-language AI directories',
  'general-zh': 'Chinese-language general directories',
  education: 'Education, exam prep & e-learning',
  health: 'Health & medical',
  business: 'Business listings & local directories',
  ecommerce: 'E-commerce & online stores',
  finance: 'Finance & fintech',
  news: 'News & media',
};

function normStatus(e) {
  const s = (e.status || '').toLowerCase();
  if (s === 'dead' || s === 'paid') return s;
  return 'alive';
}
function normAuto(a) {
  const s = String(a ?? '').toLowerCase();
  if (s === 'yes' || s === 'true') return 'yes';
  if (s === 'no' || s === 'false') return 'no';
  return 'manual';
}
function looksHomepageOnly(url) {
  try { const u = new URL(url); return (u.pathname === '/' || u.pathname === '') && !u.search; } catch { return false; }
}

/** Upsert a parsed YAML document. Keeps learned flags; source status (dead/paid) wins. */
export function importYamlDoc(doc, source = 'yaml') {
  let added = 0, updated = 0;
  const ins = db.prepare(`INSERT INTO directories(name, submit_url, domain, category, type, auto, lang, dr, dofollow, status, notes, source, homepage_only)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const upd = db.prepare(`UPDATE directories SET name=?, type=?, auto=?, lang=?, dr=COALESCE(?, dr), dofollow=COALESCE(?, dofollow),
    status=CASE WHEN ? IN ('dead','paid') THEN ? WHEN status IN ('dead','paid') AND source='yaml' THEN ? ELSE status END,
    notes=? WHERE id=?`);
  tx(() => {
    for (const [category, entries] of Object.entries(doc || {})) {
      for (const e of entries || []) {
        if (!e?.submitUrl || !e?.name) continue;
        const status = normStatus(e);
        const dr = Number(e.dr) > 0 ? Math.round(Number(e.dr)) : null; // 0 in the source lists means unknown
        const dof = e.dofollow === true ? 1 : e.dofollow === false ? 0 : null;
        const ex = one('SELECT id FROM directories WHERE category=? AND submit_url=?', category, e.submitUrl);
        if (ex) {
          upd.run(String(e.name), e.type || 'form', normAuto(e.auto), e.lang || 'en', dr, dof, status, status, status, e.notes || '', ex.id);
          updated++;
        } else {
          ins.run(String(e.name), e.submitUrl, domainOf(e.submitUrl), category, e.type || 'form', normAuto(e.auto), e.lang || 'en',
            dr, dof, status, e.notes || '', source, looksHomepageOnly(e.submitUrl) ? 1 : 0);
          added++;
        }
      }
    }
  });
  return { added, updated };
}

export function importLocalYaml() {
  if (!fs.existsSync(LOCAL_YAML)) return { added: 0, updated: 0 };
  return importYamlDoc(yaml.load(fs.readFileSync(LOCAL_YAML, 'utf8')));
}

/** Weekly: pull the latest directories.yaml from GitHub and merge it in. */
export async function syncFromGithub() {
  const res = await fetch(REMOTE_YAML, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`sync HTTP ${res.status}`);
  const r = importYamlDoc(yaml.load(await res.text()));
  log('sync', `Directory sync from GitHub: ${r.added} new, ${r.updated} refreshed`);
  if (r.added && getSetting('auto_queue_new') === '1') queueAllSites();
  return r;
}

/** Directories that fit a site: its categories, alive, not already queued, above min DR. */
export function eligibleDirectories(site) {
  const cats = (site.categories || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!cats.length) return [];
  const ph = cats.map(() => '?').join(',');
  const rows = all(`SELECT d.* FROM directories d
    WHERE d.category IN (${ph}) AND d.status IN ('alive','new')
      AND (? = 0 OR COALESCE(d.dr, 0) >= ?)
      AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.site_id = ? AND s.directory_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM submissions s2 JOIN directories d2 ON d2.id = s2.directory_id
                      WHERE s2.site_id = ? AND d2.domain = d.domain)`,
    ...cats, site.min_dr || 0, site.min_dr || 0, site.id, site.id);
  // de-duplicate same domain listed under several categories
  const seen = new Set();
  return rows.filter((d) => (seen.has(d.domain) ? false : (seen.add(d.domain), true)));
}

/** Decide whether a directory goes to the auto queue or straight to the human queue. */
export function routeFor(d) {
  if (d.has_captcha) return { mode: 'manual', reason: 'CAPTCHA on form' };
  if (d.needs_login) return one('SELECT 1 FROM logins WHERE domain=?', d.domain)
    ? { mode: 'auto', reason: '' } : { mode: 'manual', reason: 'Login required' };
  if (['reddit', 'community', 'awesome'].includes(d.category)) return { mode: 'manual', reason: 'Community post — needs a human' };
  if (d.auto === 'no') return { mode: 'manual', reason: 'Marked manual-only in source list' };
  return { mode: 'auto', reason: '' };
}

/** Score for queue order: DR first, then proven auto, then source auto flag. */
function priorityOf(d) {
  return (d.dr || 20) + (d.auto_ok ? 30 : 0) + (d.auto === 'yes' ? 15 : 0) - (d.homepage_only ? 10 : 0);
}

export function queueSite(siteId) {
  const site = one('SELECT * FROM sites WHERE id=?', siteId);
  if (!site) return 0;
  const dirs = eligibleDirectories(site);
  const ins = db.prepare(`INSERT OR IGNORE INTO submissions(site_id, directory_id, status, mode, reason, priority) VALUES(?,?,?,?,?,?)`);
  tx(() => {
    for (const d of dirs) {
      const r = routeFor(d);
      ins.run(site.id, d.id, r.mode === 'auto' ? 'queued' : 'needs_human', r.mode, r.reason, priorityOf(d));
    }
  });
  if (dirs.length) log('queue', `Queued ${dirs.length} directories for ${site.domain}`, { site_id: site.id });
  return dirs.length;
}

export function queueAllSites() {
  let n = 0;
  for (const s of all('SELECT id FROM sites WHERE active=1')) n += queueSite(s.id);
  return n;
}

/** Monthly: re-check that directories still respond. */
export async function healthCheck(limit = 400) {
  const rows = all(`SELECT * FROM directories WHERE status IN ('alive','new','dead')
    ORDER BY COALESCE(last_checked, '1970') ASC LIMIT ?`, limit);
  let dead = 0, revived = 0;
  const check = async (d) => {
    let ok = false;
    try {
      const r = await fetch(d.submit_url, { redirect: 'follow', signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36' } });
      ok = r.status < 400 || [401, 403, 429, 503].includes(r.status); // bot-walls still mean "alive"
    } catch { ok = false; }
    if (!ok && d.status !== 'dead') { run(`UPDATE directories SET status='dead', notes=TRIM(notes || ' [health-check: unreachable ' || date('now') || ']') WHERE id=?`, d.id); dead++; }
    if (ok && d.status === 'dead' && d.source !== 'yaml') { run(`UPDATE directories SET status='alive' WHERE id=?`, d.id); revived++; }
    run(`UPDATE directories SET last_checked=datetime('now') WHERE id=?`, d.id);
  };
  for (let i = 0; i < rows.length; i += 10) await Promise.all(rows.slice(i, i + 10).map(check));
  log('health', `Health check: ${rows.length} checked, ${dead} newly dead, ${revived} revived`);
  return { checked: rows.length, dead, revived };
}
