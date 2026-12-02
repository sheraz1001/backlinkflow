/**
 * Background worker: submission queue + scheduled jobs (inbox, link checks,
 * directory sync, discovery, health checks). All state lives in SQLite.
 */
import { one, all, run, getSetting, setSetting, log } from './db.js';
import { runSubmission, learn, pageLinksTo, closeEngine } from './engine.js';
import { buildPayload } from './profile.js';
import { syncFromGithub, healthCheck, routeFor } from './directories.js';
import { pollInbox, imapConfigured } from './email.js';
import { discover, searchConfigured } from './discovery.js';

const state = { running: false, current: null, lastTick: null, lastError: null, jobs: {} };
export const workerState = () => ({ ...state, enabled: getSetting('worker_enabled') === '1' });

const todayCount = (siteId) => one(`SELECT COUNT(*) n FROM submissions WHERE mode='auto' AND submitted_at >= date('now')
  AND status IN ('submitted','confirmed','live','needs_human','failed') ${siteId ? 'AND site_id=?' : ''}`, ...(siteId ? [siteId] : [])).n;

function nextJob() {
  if (todayCount() >= Number(getSetting('global_per_day') || 150)) return null;
  const rows = all(`SELECT s.*, si.per_day FROM submissions s JOIN sites si ON si.id = s.site_id JOIN directories d ON d.id = s.directory_id
    WHERE s.status='queued' AND si.active=1 AND d.status IN ('alive','new')
    ORDER BY s.priority DESC, s.id ASC LIMIT 50`);
  for (const r of rows) if (todayCount(r.site_id) < (r.per_day || 10)) return r;
  return null;
}

/** Submit one queued item. Exported so the dashboard can "Run now". */
export async function processSubmission(subId) {
  const sub = one('SELECT * FROM submissions WHERE id=?', subId);
  const site = one('SELECT * FROM sites WHERE id=?', sub.site_id);
  let dir = one('SELECT * FROM directories WHERE id=?', sub.directory_id);
  run(`UPDATE submissions SET status='running', attempts=attempts+1, updated_at=datetime('now') WHERE id=?`, sub.id);
  state.current = { id: sub.id, site: site.domain, directory: dir.name, startedAt: new Date().toISOString() };
  try {
    const payload = sub.payload ? JSON.parse(sub.payload) : await buildPayload(site, dir);
    run('UPDATE submissions SET payload=? WHERE id=?', JSON.stringify(payload), sub.id);
    // Re-check routing: the worker may have learned something since queueing.
    const route = routeFor(dir);
    if (route.mode === 'manual') {
      run(`UPDATE submissions SET status='needs_human', mode='manual', reason=?, updated_at=datetime('now') WHERE id=?`, route.reason, sub.id);
      return { status: 'needs_human', reason: route.reason };
    }
    const learned = {};
    const r = await runSubmission({ site, dir, payload, onLearn: (p) => { Object.assign(learned, p); learn(dir.id, p); } });
    run(`UPDATE directories SET attempts=attempts+1, successes=successes+?, auto_ok=MAX(auto_ok, ?) WHERE id=?`,
      r.status === 'submitted' ? 1 : 0, r.status === 'submitted' ? 1 : 0, dir.id);
    if (r.dead) run(`UPDATE directories SET status='dead', notes=TRIM(notes || ' [worker: submit page 404 ' || date('now') || ']') WHERE id=?`, dir.id);
    run(`UPDATE submissions SET status=?, mode=?, reason=?, proof=COALESCE(?, proof), listing_url=COALESCE(?, listing_url),
      submitted_at=CASE WHEN ? IN ('submitted') THEN datetime('now') ELSE COALESCE(submitted_at, datetime('now')) END, updated_at=datetime('now') WHERE id=?`,
      r.status, r.status === 'needs_human' ? 'manual' : 'auto', r.reason, r.proof || null, r.listing_url || null, r.status, sub.id);
    // A CAPTCHA/login learned here applies to every other site queued for this directory.
    if (learned.has_captcha || learned.needs_login) {
      dir = one('SELECT * FROM directories WHERE id=?', dir.id);
      const rr = routeFor(dir);
      if (rr.mode === 'manual') run(`UPDATE submissions SET status='needs_human', mode='manual', reason=? WHERE directory_id=? AND status='queued'`, rr.reason, dir.id);
    }
    log('submit', `${site.domain} → ${dir.name}: ${r.status} — ${r.reason}`, { level: r.status === 'failed' ? 'warn' : 'info', site_id: site.id, directory_id: dir.id });
    return r;
  } catch (e) {
    run(`UPDATE submissions SET status='failed', reason=?, updated_at=datetime('now') WHERE id=?`, `Error: ${e.message.slice(0, 200)}`, sub.id);
    log('submit', `${site.domain} → ${dir.name}: error ${e.message}`, { level: 'error', site_id: site.id });
    return { status: 'failed', reason: e.message };
  } finally {
    state.current = null;
  }
}

/** Daily: confirm that listings are live and link back. */
export async function checkLinks(limit = 200) {
  const rows = all(`SELECT s.*, si.domain site_domain, d.submit_url, d.domain dir_domain, d.name dir_name FROM submissions s
    JOIN sites si ON si.id=s.site_id JOIN directories d ON d.id=s.directory_id
    WHERE s.status IN ('submitted','confirmed','live') AND s.listing_url IS NOT NULL
      AND (s.last_link_check IS NULL OR s.last_link_check < datetime('now','-3 days'))
    ORDER BY s.last_link_check ASC LIMIT ?`, limit);
  let found = 0, lost = 0;
  for (const s of rows) {
    const r = await pageLinksTo(s.listing_url, s.site_domain);
    if (r.ok && s.status !== 'live') {
      run(`UPDATE submissions SET status='live', live_at=datetime('now'), reason=? WHERE id=?`, r.nofollow ? 'Live (nofollow link)' : 'Live (dofollow link)', s.id);
      run('UPDATE directories SET approvals=approvals+1 WHERE id=?', s.directory_id);
      log('links', `Backlink live: ${s.dir_name} → ${s.site_domain}${r.nofollow ? ' (nofollow)' : ''}`, { site_id: s.site_id });
      found++;
    } else if (!r.ok && s.status === 'live') {
      run(`UPDATE submissions SET status='submitted', reason='Backlink no longer found on listing page' WHERE id=?`, s.id);
      log('links', `Backlink lost: ${s.dir_name} → ${s.site_domain}`, { level: 'warn', site_id: s.site_id });
      lost++;
    }
    run(`UPDATE submissions SET last_link_check=datetime('now') WHERE id=?`, s.id);
  }
  return { checked: rows.length, found, lost };
}

const JOBS = {
  inbox: { every: 5 * 60e3, ok: imapConfigured, fn: pollInbox },
  links: { every: 24 * 3600e3, ok: () => true, fn: () => checkLinks() },
  sync: { every: 7 * 24 * 3600e3, ok: () => true, fn: syncFromGithub },
  discover: { every: 7 * 24 * 3600e3, ok: searchConfigured, fn: () => discover() },
  health: { every: 30 * 24 * 3600e3, ok: () => true, fn: () => healthCheck() },
};

export async function runJob(name) {
  const j = JOBS[name];
  if (!j) throw new Error('unknown job');
  state.jobs[name] = { ...(state.jobs[name] || {}), running: true };
  try {
    const result = await j.fn();
    setSetting(`job_${name}_last`, new Date().toISOString());
    state.jobs[name] = { running: false, last: new Date().toISOString(), result };
    return result;
  } catch (e) {
    state.jobs[name] = { running: false, last: new Date().toISOString(), error: e.message };
    log(name, `Job failed: ${e.message}`, { level: 'error' });
    throw e;
  }
}

let stopping = false;
export function startWorker() {
  run(`UPDATE submissions SET status='queued' WHERE status='running'`);
  let lastSubmit = 0;
  const loop = async () => {
    if (stopping) return;
    state.lastTick = new Date().toISOString();
    try {
      // scheduled jobs
      for (const [name, j] of Object.entries(JOBS)) {
        if (state.jobs[name]?.running || !j.ok()) continue;
        const last = Date.parse(getSetting(`job_${name}_last`) || 0) || 0;
        if (Date.now() - last > j.every) runJob(name).catch(() => {});
      }
      // submission queue
      const gap = Number(getSetting('min_gap_seconds') || 60) * 1000;
      if (getSetting('worker_enabled') === '1' && !state.running && Date.now() - lastSubmit > gap) {
        const job = nextJob();
        if (job) {
          state.running = true;
          try { await processSubmission(job.id); } finally { state.running = false; lastSubmit = Date.now(); }
        }
      }
    } catch (e) { state.lastError = e.message; }
    setTimeout(loop, 10e3);
  };
  setTimeout(loop, 5e3);
}
export async function stopWorker() { stopping = true; await closeEngine(); }
