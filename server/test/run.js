// End-to-end test: fixtures + real Chromium + SQLite in a temp dir. No AI, no network.
import fs from 'fs'; import os from 'os'; import path from 'path';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'blf-test-'));
process.env.NODE_ENV = 'test';
const { startFixtures, lastPost: _ } = await import('./fixtures.js');
const fx = await import('./fixtures.js');
const { one, run } = await import('../db.js');
const { importLocalYaml, queueSite } = await import('../directories.js');
const { processSubmission, checkLinks } = await import('../worker.js');
const { buildProfile } = await import('../profile.js');
const { closeEngine } = await import('../engine.js');

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '—', e.message); } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

const server = await startFixtures(4001);
const B = 'http://127.0.0.1:4001';
await t('imports bundled directory database', () => { const r = importLocalYaml(); if (r.added < 1000) throw new Error(`only ${r.added}`); });
let prof;
await t('builds a site profile from meta tags (no AI)', async () => { prof = await buildProfile(`${B}/mysite`); eq(prof.name, 'Exam Prep Pro', 'name'); });
run(`INSERT INTO sites(url, domain, name, tagline, short_desc, long_desc, tags, niche, categories, email, per_day) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  'https://examprep.test', 'examprep.test', 'Exam Prep Pro', 'Practice MCQs', 'Practice questions for Gulf exams.', 'Practice questions for medical licensing exams in the Gulf.', 'exam, mcq', 'medical exam prep', 'testcat', 'listings@example.com', 50);
const add = (name, url) => run(`INSERT INTO directories(name, submit_url, domain, category, auto, status, homepage_only) VALUES(?,?,?,?,?,?,?)`, name, url, `${name}.local`, 'testcat', 'yes', 'alive', url.endsWith('/home') ? 1 : 0);
add('formdir', `${B}/submit`); add('homedir', `http://localhost:4001/home`); add('capdir', `${B}/captcha`); add('logindir', `${B}/login`); add('deaddir', `${B}/gone`);
await t('queues matching directories for the site', () => eq(queueSite(1), 5, 'queued'));
const sub = (n) => one(`SELECT s.* FROM submissions s JOIN directories d ON d.id=s.directory_id WHERE d.name=?`, n);
await t('fills and submits an open form (heuristic filler)', async () => {
  const r = await processSubmission(sub('formdir').id); eq(r.status, 'submitted', r.reason);
  eq(fx.lastPost.website, 'https://examprep.test', 'url field'); eq(fx.lastPost.email, 'listings@example.com', 'email field');
  eq(fx.lastPost.terms, 'on', 'required terms box'); eq(fx.lastPost.news, undefined, 'newsletter left unticked'); eq(fx.lastPost.hp_trap, '', 'honeypot left empty');
  if (!sub('formdir').proof) throw new Error('no proof screenshot');
});
await t('finds the submit page from a homepage and learns it', async () => {
  const r = await processSubmission(sub('homedir').id); eq(r.status, 'submitted', r.reason);
  eq(one(`SELECT submit_url FROM directories WHERE name='homedir'`).submit_url, 'http://localhost:4001/submit', 'learned url');
});
await t('stops at a CAPTCHA and routes to the human queue', async () => {
  const r = await processSubmission(sub('capdir').id); eq(r.status, 'needs_human', r.reason);
  eq(one(`SELECT has_captcha FROM directories WHERE name='capdir'`).has_captcha, 1, 'learned captcha');
});
await t('stops at a login wall', async () => { const r = await processSubmission(sub('logindir').id); eq(r.status, 'needs_human', r.reason); });
await t('marks 404 submit pages dead', async () => { const r = await processSubmission(sub('deaddir').id); eq(r.status, 'failed', r.reason); eq(one(`SELECT status FROM directories WHERE name='deaddir'`).status, 'dead', 'dead'); });
await t('link checker marks a listing live', async () => {
  run(`UPDATE submissions SET listing_url=? WHERE id=?`, `${B}/listing`, sub('formdir').id);
  const r = await checkLinks(); eq(r.found, 1, 'found'); eq(sub('formdir').status, 'live', 'status');
});
await closeEngine(); server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
