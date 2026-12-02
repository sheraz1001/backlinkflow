/**
 * BacklinkFlow Dashboard — HTTP server (API + static UI).
 */
import express from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { db, one, all, run, tx, getSetting, setSetting, SECRET_KEYS, log, domainOf, PROOF_DIR } from './db.js';
import { importLocalYaml, queueSite, CATEGORY_INFO, routeFor } from './directories.js';
import { buildProfile, buildPayload } from './profile.js';
import { addManual } from './discovery.js';
import { startWorker, stopWorker, workerState, processSubmission, runJob } from './worker.js';
import { chat, aiConfigured } from './ai.js';
import { imapConfigured, pollInbox } from './email.js';
import { searchConfigured } from './discovery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || getSetting('session_secret') || (() => { const s = crypto.randomBytes(32).toString('hex'); setSetting('session_secret', s); return s; })();

// ---------- first boot ----------
if (!one('SELECT COUNT(*) n FROM directories').n) {
  const r = importLocalYaml();
  log('sync', `Imported ${r.added} directories from the bundled database`);
  setSetting('job_sync_last', new Date().toISOString());
  setSetting('job_health_last', new Date().toISOString());
}

// ---------- auth ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const makeToken = () => { const exp = String(Date.now() + 30 * 864e5); return `${exp}.${sign(exp)}`; };
const validToken = (t = '') => {
  const [exp, sig] = t.split('.');
  if (!exp || !sig || sig.length !== 64 || Number(exp) <= Date.now()) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(exp)));
};
const cookieOf = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1];
const authed = (req) => !ADMIN_PASSWORD ? false : validToken(decodeURIComponent(cookieOf(req, 'blf') || ''));

const attempts = new Map();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }); next(); });

app.post('/api/login', (req, res) => {
  const ip = req.ip; const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!ADMIN_PASSWORD) return res.status(500).json({ error: 'ADMIN_PASSWORD is not set on the server.' });
  const ok = typeof req.body?.password === 'string' && req.body.password.length === ADMIN_PASSWORD.length &&
    crypto.timingSafeEqual(Buffer.from(req.body.password), Buffer.from(ADMIN_PASSWORD));
  if (!ok) { a.n++; attempts.set(ip, a); return res.status(401).json({ error: 'Wrong password' }); }
  attempts.delete(ip);
  res.set('Set-Cookie', `blf=${encodeURIComponent(makeToken())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.set('Set-Cookie', 'blf=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ authed: authed(req) }));
app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(['/api', '/proofs'], (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Not logged in' })));
app.use('/proofs', express.static(PROOF_DIR, { maxAge: '7d' }));

const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));
const page = (req) => ({ limit: Math.min(Number(req.query.limit) || 50, 500), offset: Math.max(Number(req.query.offset) || 0, 0) });

// ---------- overview ----------
app.get('/api/overview', h((req, res) => {
  const counts = Object.fromEntries(all('SELECT status, COUNT(*) n FROM submissions GROUP BY status').map((r) => [r.status, r.n]));
  const dirs = one(`SELECT COUNT(*) total, SUM(status IN ('alive','new')) alive, SUM(status='dead') dead, SUM(status='paid') paid,
    SUM(status='new') new_found, SUM(has_captcha) captcha, SUM(auto_ok) proven_auto FROM directories`);
  const days = all(`WITH RECURSIVE d(day) AS (SELECT date('now','-29 days') UNION ALL SELECT date(day,'+1 day') FROM d WHERE day < date('now'))
    SELECT d.day,
      (SELECT COUNT(*) FROM submissions WHERE date(submitted_at)=d.day AND status IN ('submitted','confirmed','live')) submitted,
      (SELECT COUNT(*) FROM submissions WHERE date(live_at)=d.day) live,
      (SELECT COUNT(*) FROM submissions WHERE date(updated_at)=d.day AND status='failed') failed
    FROM d`);
  const sites = all(`SELECT si.id, si.name, si.domain, si.logo_url, si.active,
    SUM(s.status IN ('submitted','confirmed','live')) submitted, SUM(s.status='live') live, SUM(s.status='queued') queued, SUM(s.status='needs_human') human
    FROM sites si LEFT JOIN submissions s ON s.site_id = si.id GROUP BY si.id ORDER BY live DESC, submitted DESC`);
  const topDirs = all(`SELECT d.id, d.name, d.domain, d.dr, d.category, COUNT(s.id) live FROM submissions s JOIN directories d ON d.id=s.directory_id
    WHERE s.status='live' GROUP BY d.id ORDER BY live DESC, d.dr DESC LIMIT 8`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const attemptedAuto = one(`SELECT COUNT(*) n FROM submissions WHERE mode='auto' AND status IN ('submitted','confirmed','live','failed')`).n;
  const autoOk = one(`SELECT COUNT(*) n FROM submissions WHERE mode='auto' AND status IN ('submitted','confirmed','live')`).n;
  res.json({
    counts, total, dirs, days, sites, topDirs,
    autoSuccessRate: attemptedAuto ? Math.round((autoOk / attemptedAuto) * 100) : null,
    approvalRate: (counts.submitted || 0) + (counts.confirmed || 0) + (counts.live || 0) ? Math.round(((counts.live || 0) / ((counts.submitted || 0) + (counts.confirmed || 0) + (counts.live || 0))) * 100) : null,
    today: one(`SELECT COUNT(*) n FROM submissions WHERE submitted_at >= date('now') AND status IN ('submitted','confirmed','live')`).n,
    worker: workerState(),
    integrations: { ai: aiConfigured(), imap: imapConfigured(), search: searchConfigured() },
    activity: all('SELECT * FROM activity ORDER BY id DESC LIMIT 12'),
  });
}));

// ---------- sites ----------
const SITE_FIELDS = ['name', 'tagline', 'short_desc', 'long_desc', 'tags', 'niche', 'categories', 'email', 'logo_url', 'country', 'min_dr', 'per_day', 'active'];
app.get('/api/sites', h((req, res) => res.json(all(`SELECT si.*,
  SUM(s.status='queued') queued, SUM(s.status='needs_human') human, SUM(s.status IN ('submitted','confirmed')) submitted,
  SUM(s.status='live') live, SUM(s.status='failed') failed, COUNT(s.id) total
  FROM sites si LEFT JOIN submissions s ON s.site_id=si.id GROUP BY si.id ORDER BY si.created_at DESC`))));
app.post('/api/sites/preview', h(async (req, res) => {
  let url = String(req.body.url || '').trim(); if (!/^https?:\/\//.test(url)) url = `https://${url}`;
  const p = await buildProfile(url);
  const eligible = (p.categories || '').split(',').filter(Boolean);
  const n = eligible.length ? one(`SELECT COUNT(DISTINCT domain) n FROM directories WHERE status IN ('alive','new') AND category IN (${eligible.map(() => '?').join(',')})`, ...eligible).n : 0;
  res.json({ ...p, eligibleCount: n });
}));
app.post('/api/sites', h((req, res) => {
  const b = req.body; let url = String(b.url || '').trim().replace(/\/$/, ''); if (!/^https?:\/\//.test(url)) url = `https://${url}`;
  if (one('SELECT id FROM sites WHERE url=?', url)) throw new Error('This site is already added');
  const r = run(`INSERT INTO sites(url, domain, ${SITE_FIELDS.join(',')}) VALUES(?,?,${SITE_FIELDS.map(() => '?').join(',')})`,
    url, domainOf(url), ...SITE_FIELDS.map((f) => b[f] ?? (f === 'per_day' ? 10 : f === 'min_dr' ? 0 : f === 'active' ? 1 : '')));
  const id = Number(r.lastInsertRowid);
  const queued = b.queue === false ? 0 : queueSite(id);
  log('site', `Added site ${domainOf(url)} — ${queued} directories queued`, { site_id: id });
  res.json({ id, queued });
}));
app.get('/api/sites/:id', h((req, res) => {
  const s = one('SELECT * FROM sites WHERE id=?', req.params.id); if (!s) throw new Error('Not found');
  s.stats = Object.fromEntries(all('SELECT status, COUNT(*) n FROM submissions WHERE site_id=? GROUP BY status', s.id).map((r) => [r.status, r.n]));
  s.byCategory = all(`SELECT d.category, COUNT(*) total, SUM(s.status='live') live, SUM(s.status IN ('submitted','confirmed')) submitted
    FROM submissions s JOIN directories d ON d.id=s.directory_id WHERE s.site_id=? GROUP BY d.category ORDER BY total DESC`, s.id);
  res.json(s);
}));
app.put('/api/sites/:id', h((req, res) => {
  const keys = SITE_FIELDS.filter((k) => k in req.body);
  if (keys.length) run(`UPDATE sites SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...keys.map((k) => req.body[k]), req.params.id);
  res.json({ ok: true });
}));
app.delete('/api/sites/:id', h((req, res) => { run('DELETE FROM sites WHERE id=?', req.params.id); res.json({ ok: true }); }));
app.post('/api/sites/:id/queue', h((req, res) => res.json({ queued: queueSite(Number(req.params.id)) })));
app.get('/api/sites/:id/export.csv', h((req, res) => {
  const s = one('SELECT * FROM sites WHERE id=?', req.params.id);
  const rows = all(`SELECT d.name, d.domain, d.category, d.dr, s.status, s.mode, s.reason, s.listing_url, s.submitted_at, s.live_at
    FROM submissions s JOIN directories d ON d.id=s.directory_id WHERE s.site_id=? ORDER BY s.status, d.dr DESC`, s.id);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['Directory,Domain,Category,DR,Status,Mode,Note,Listing URL,Submitted,Live', ...rows.map((r) => Object.values(r).map(esc).join(','))].join('\n');
  res.set({ 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${s.domain}-backlinks.csv"` }).send(csv);
}));

// ---------- directories ----------
app.get('/api/categories', h((req, res) => res.json(all(`SELECT category, COUNT(*) total, SUM(status IN ('alive','new')) alive FROM directories GROUP BY category ORDER BY total DESC`)
  .map((c) => ({ ...c, label: CATEGORY_INFO[c.category] || c.category })))));
app.get('/api/directories', h((req, res) => {
  const w = []; const a = [];
  if (req.query.q) { w.push('(name LIKE ? OR domain LIKE ? OR notes LIKE ?)'); a.push(...Array(3).fill(`%${req.query.q}%`)); }
  if (req.query.category) { w.push('category=?'); a.push(req.query.category); }
  if (req.query.status) { w.push('status=?'); a.push(req.query.status); }
  if (req.query.source) { w.push('source=?'); a.push(req.query.source); }
  if (req.query.auto === 'yes') w.push("(auto='yes' OR auto_ok=1) AND has_captcha=0 AND needs_login=0");
  if (req.query.auto === 'captcha') w.push('has_captcha=1');
  if (req.query.auto === 'login') w.push('needs_login=1');
  if (req.query.min_dr) { w.push('COALESCE(dr,0) >= ?'); a.push(Number(req.query.min_dr)); }
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const sort = { dr: 'COALESCE(dr,-1) DESC', name: 'name COLLATE NOCASE ASC', newest: 'id DESC', success: 'successes DESC' }[req.query.sort] || 'COALESCE(dr,-1) DESC, name';
  const { limit, offset } = page(req);
  res.json({
    total: one(`SELECT COUNT(*) n FROM directories ${where}`, ...a).n,
    rows: all(`SELECT d.*, (SELECT COUNT(*) FROM submissions s WHERE s.directory_id=d.id AND s.status='live') live FROM directories d ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...a, limit, offset),
  });
}));
app.post('/api/directories', h(async (req, res) => {
  const r = await addManual(req.body);
  if (r.added) { log('directory', `Added directory ${req.body.url}`); for (const s of all('SELECT id FROM sites WHERE active=1')) queueSite(s.id); }
  res.json(r);
}));
app.put('/api/directories/:id', h((req, res) => {
  const keys = ['name', 'submit_url', 'category', 'status', 'dr', 'has_captcha', 'needs_login', 'notes'].filter((k) => k in req.body);
  if (keys.length) run(`UPDATE directories SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...keys.map((k) => req.body[k]), req.params.id);
  if ('submit_url' in req.body) run('UPDATE directories SET domain=?, homepage_only=0 WHERE id=?', domainOf(req.body.submit_url), req.params.id);
  if (['dead', 'paid'].includes(req.body.status)) run(`UPDATE submissions SET status='skipped', reason=? WHERE directory_id=? AND status IN ('queued','needs_human')`, `Directory marked ${req.body.status}`, req.params.id);
  res.json({ ok: true });
}));

// ---------- submissions ----------
app.get('/api/submissions', h((req, res) => {
  const w = []; const a = [];
  if (req.query.site) { w.push('s.site_id=?'); a.push(req.query.site); }
  if (req.query.status) { const st = String(req.query.status).split(','); w.push(`s.status IN (${st.map(() => '?').join(',')})`); a.push(...st); }
  if (req.query.category) { w.push('d.category=?'); a.push(req.query.category); }
  if (req.query.q) { w.push('(d.name LIKE ? OR d.domain LIKE ?)'); a.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const { limit, offset } = page(req);
  const order = req.query.status === 'queued' ? 's.priority DESC, s.id' : req.query.status === 'needs_human' ? 'COALESCE(d.dr,0) DESC, s.priority DESC' : 's.updated_at DESC';
  res.json({
    total: one(`SELECT COUNT(*) n FROM submissions s JOIN directories d ON d.id=s.directory_id ${where}`, ...a).n,
    rows: all(`SELECT s.*, d.name dir_name, d.domain dir_domain, d.submit_url, d.category, d.dr, d.dofollow, d.has_captcha, d.needs_login,
      si.name site_name, si.domain site_domain FROM submissions s JOIN directories d ON d.id=s.directory_id JOIN sites si ON si.id=s.site_id
      ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...a, limit, offset),
  });
}));
app.post('/api/submissions/:id/payload', h(async (req, res) => {
  const s = one('SELECT * FROM submissions WHERE id=?', req.params.id);
  if (s.payload && !req.body.regenerate) return res.json(JSON.parse(s.payload));
  const p = await buildPayload(one('SELECT * FROM sites WHERE id=?', s.site_id), one('SELECT * FROM directories WHERE id=?', s.directory_id));
  run('UPDATE submissions SET payload=? WHERE id=?', JSON.stringify(p), s.id);
  res.json(p);
}));
function applyAction(id, action, body = {}) {
  const s = one('SELECT * FROM submissions WHERE id=?', id); if (!s) return;
  const set = (status, reason, extra = '', ...extraArgs) => run(`UPDATE submissions SET status=?, reason=?, updated_at=datetime('now') ${extra} WHERE id=?`, status, reason, ...extraArgs, id);
  const listing = body.listing_url ? String(body.listing_url).slice(0, 500) : null;
  switch (action) {
    case 'done': set('submitted', 'Submitted by hand', ", mode='manual', submitted_at=datetime('now'), listing_url=COALESCE(?, listing_url)", listing); break;
    case 'live': set('live', 'Marked live by hand', ", live_at=datetime('now'), listing_url=COALESCE(?, listing_url)", listing); break;
    case 'skip': set('skipped', body.reason || 'Skipped'); break;
    case 'reject': set('rejected', body.reason || 'Rejected by directory'); break;
    case 'requeue': { const d = one('SELECT * FROM directories WHERE id=?', s.directory_id); const r = routeFor(d); set(r.mode === 'auto' ? 'queued' : 'needs_human', r.reason, `, mode='${r.mode}'`); break; }
    case 'force_auto': set('queued', 'Forced back to auto queue', ", mode='auto'"); run('UPDATE directories SET has_captcha=0, needs_login=0 WHERE id=?', s.directory_id); break;
    case 'paid': set('skipped', 'Directory is paid'); run(`UPDATE directories SET status='paid' WHERE id=?`, s.directory_id); break;
    case 'dead': set('skipped', 'Directory is dead'); run(`UPDATE directories SET status='dead' WHERE id=?`, s.directory_id); break;
    default: throw new Error('Unknown action');
  }
}
app.post('/api/submissions/:id/action', h(async (req, res) => {
  if (req.body.action === 'run') {
    if (workerState().running) throw new Error('The worker is busy with another submission — try again in a minute');
    return res.json(await processSubmission(Number(req.params.id)));
  }
  applyAction(Number(req.params.id), req.body.action, req.body);
  res.json({ ok: true });
}));
app.post('/api/submissions/bulk', h((req, res) => {
  const ids = (req.body.ids || []).map(Number).slice(0, 2000);
  tx(() => ids.forEach((id) => applyAction(id, req.body.action, req.body)));
  res.json({ ok: true, n: ids.length });
}));

// ---------- activity, jobs, logins, settings ----------
app.get('/api/activity', h((req, res) => {
  const { limit, offset } = page(req);
  const w = req.query.level ? 'WHERE level=?' : ''; const a = req.query.level ? [req.query.level] : [];
  res.json(all(`SELECT a.*, si.domain site_domain FROM activity a LEFT JOIN sites si ON si.id=a.site_id ${w} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...a, limit, offset));
}));
app.get('/api/jobs', h((req, res) => res.json({ worker: workerState(), last: Object.fromEntries(['inbox', 'links', 'sync', 'discover', 'health'].map((j) => [j, getSetting(`job_${j}_last`)])) })));
app.post('/api/jobs/:name', h(async (req, res) => res.json(await runJob(req.params.name))));

app.get('/api/logins', h((req, res) => res.json(all('SELECT id, domain, note, updated_at, length(cookies) size FROM logins ORDER BY domain'))));
app.post('/api/logins', h((req, res) => {
  const domain = domainOf(req.body.domain?.includes('://') ? req.body.domain : `https://${req.body.domain}`);
  let cookies = req.body.cookies; if (typeof cookies === 'string') cookies = JSON.parse(cookies);
  if (!Array.isArray(cookies)) cookies = cookies?.cookies; // Playwright storageState
  if (!Array.isArray(cookies) || !cookies.length) throw new Error('Paste the cookie export as a JSON array');
  const norm = cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain || `.${domain}`, path: c.path || '/', httpOnly: !!c.httpOnly,
    secure: c.secure !== false, sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax', expires: Number(c.expirationDate || c.expires || -1) }));
  run(`INSERT INTO logins(domain, cookies, note) VALUES(?,?,?) ON CONFLICT(domain) DO UPDATE SET cookies=excluded.cookies, note=excluded.note, updated_at=datetime('now')`, domain, JSON.stringify(norm), req.body.note || '');
  // Directories on this domain can go back to the auto queue.
  run(`UPDATE submissions SET status='queued', mode='auto', reason='Saved login added' WHERE status='needs_human' AND directory_id IN (SELECT id FROM directories WHERE domain=? AND has_captcha=0)`, domain);
  log('login', `Saved login for ${domain}`);
  res.json({ ok: true, domain });
}));
app.delete('/api/logins/:id', h((req, res) => { run('DELETE FROM logins WHERE id=?', req.params.id); res.json({ ok: true }); }));

const SETTING_KEYS = ['ai_base_url', 'ai_api_key', 'ai_model', 'imap_host', 'imap_port', 'imap_user', 'imap_pass', 'submit_email',
  'search_provider', 'search_api_key', 'worker_enabled', 'min_gap_seconds', 'global_per_day', 'auto_queue_new'];
app.get('/api/settings', h((req, res) => res.json(Object.fromEntries(SETTING_KEYS.map((k) => {
  const v = getSetting(k); return [k, SECRET_KEYS.includes(k) ? (v ? `••••${v.slice(-4)}` : '') : v];
})))));
app.put('/api/settings', h((req, res) => {
  for (const k of SETTING_KEYS) if (k in req.body && !(SECRET_KEYS.includes(k) && String(req.body[k]).startsWith('••••'))) setSetting(k, req.body[k]);
  res.json({ ok: true });
}));
app.post('/api/settings/test/:what', h(async (req, res) => {
  if (req.params.what === 'ai') { const t = await chat([{ role: 'user', content: 'Reply with the single word OK.' }], { maxTokens: 5 }); return res.json({ ok: /ok/i.test(t), reply: t }); }
  if (req.params.what === 'imap') return res.json({ ok: true, ...(await pollInbox()) });
  throw new Error('Unknown test');
}));

// ---------- UI ----------
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '1h' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const server = app.listen(PORT, () => {
  console.log(`BacklinkFlow dashboard on :${PORT}`);
  if (process.env.WORKER !== '0') startWorker();
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { server.close(); await stopWorker(); process.exit(0); });
