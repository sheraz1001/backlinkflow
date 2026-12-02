/* Rankmacy Links — dashboard UI (vanilla JS, hash router) */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const main = $('#main');

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { showLogin(); throw new Error('Signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = `toast${err ? ' err' : ''}`; t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), err ? 6000 : 3500);
}
const fail = (e) => toast(e.message, true);

const ICONS = {
  grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.6 5.4 3.6 8.5s-1.1 5.9-3.6 8.5c-2.5-2.6-3.6-5.4-3.6-8.5s1.1-5.9 3.6-8.5z"/>',
  hand: '<path d="M8 11V5.5a1.5 1.5 0 013 0V11m0-1V4.5a1.5 1.5 0 013 0V11m0-.5V6a1.5 1.5 0 013 0v7.5c0 4-2.5 7-6.5 7-3 0-4.5-1.5-6-4L4 13a1.6 1.6 0 012.6-1.8L8 13"/>',
  send: '<path d="M20.5 3.5L10 14M20.5 3.5l-6.5 17-4-6.5-6.5-4z"/>',
  book: '<path d="M5 4.5h10.5A3.5 3.5 0 0119 8v11.5H8.5A3.5 3.5 0 015 16z M5 16a3.5 3.5 0 013.5-3.5H19"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M4.6 4.6l1.7 1.7M17.7 17.7l1.7 1.7M2.8 12h2.4M18.8 12h2.4M4.6 19.4l1.7-1.7M17.7 6.3l1.7-1.7"/>',
};
$$('[data-ic]').forEach((i) => { i.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[i.dataset.ic]}</svg>`; });

const STATUS = {
  queued: ['Queued', 'var(--s-queued)'], running: ['Submitting', 'var(--s-running)'], submitted: ['Submitted', 'var(--s-submitted)'],
  confirmed: ['Email confirmed', 'var(--s-confirmed)'], live: ['Live link', 'var(--s-live)'], needs_human: ['Needs you', 'var(--s-human)'],
  failed: ['Failed', 'var(--s-failed)'], skipped: ['Skipped', 'var(--s-skipped)'], rejected: ['Rejected', 'var(--s-failed)'],
};
const tag = (s) => `<span class="tag" style="--c:${(STATUS[s] || [])[1] || 'var(--s-queued)'}">${esc((STATUS[s] || [s])[0])}</span>`;
const drBadge = (dr) => dr == null ? '<span class="dr">–</span>' : `<span class="dr ${dr >= 50 ? 'hi' : dr >= 30 ? 'mid' : ''}">${dr}</span>`;
const fav = (s) => s.logo_url ? `<span class="fav" style="background-image:url('${esc(s.logo_url)}')"></span>` : `<span class="fav">${esc((s.name || s.domain || '?')[0].toUpperCase())}</span>`;
const ago = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`); const s = (Date.now() - d) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`; return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const busy = (btn, on, label) => { if (!btn) return; if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin"></span>${label || 'Working…'}`; } else { btn.disabled = false; btn.innerHTML = btn.dataset.label; } };

/* ---------- drawer & modal ---------- */
function openDrawer(html, onMount) {
  const d = $('#drawer'); $('.drawer-panel', d).innerHTML = html; d.hidden = false;
  onMount?.($('.drawer-panel', d)); $('.drawer-panel input, .drawer-panel textarea, .drawer-panel button', d)?.focus();
}
const closeDrawer = () => { $('#drawer').hidden = true; };
function openModal(html) { const m = $('#modal'); $('.modal-panel', m).innerHTML = html; m.hidden = false; }
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { closeDrawer(); $('#modal').hidden = true; }
  const p = e.target.closest('[data-proof]'); if (p) openModal(`<img src="/proofs/${esc(p.dataset.proof)}" alt="Screenshot taken by the worker">`);
  const c = e.target.closest('.copy-btn'); if (c) copyText(c);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); $('#modal').hidden = true; } });
async function copyText(btn) {
  await navigator.clipboard.writeText(btn.dataset.copy);
  btn.classList.add('done'); btn.textContent = 'Copied'; setTimeout(() => { btn.classList.remove('done'); btn.textContent = 'Copy'; }, 1400);
}

/* ---------- auth ---------- */
function showLogin() { $('#shell').hidden = true; $('#login').hidden = false; }
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#loginError').textContent = '';
  try { await api('/login', { body: { password: e.target.password.value } }); $('#login').hidden = true; boot(); }
  catch (err) { $('#loginError').textContent = err.message; }
});
$('#logout').onclick = async () => { await api('/logout', { body: {} }).catch(() => {}); showLogin(); };

/* ---------- router ---------- */
const routes = { '': viewOverview, sites: viewSites, site: viewSite, human: viewHuman, submissions: viewSubmissions, directories: viewDirectories, activity: viewActivity, settings: viewSettings };
let current = null;
async function route() {
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  const r = routes[name] || viewOverview;
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === (name === 'site' ? 'sites' : name || 'overview')));
  current = name; document.onkeydown = null;
  main.innerHTML = '<div class="empty">Loading…</div>';
  try { await r(arg); } catch (e) { if (e.message !== 'Signed out') main.innerHTML = `<div class="empty"><h3>Could not load this page</h3>${esc(e.message)}</div>`; }
  main.focus({ preventScroll: true });
}
window.addEventListener('hashchange', route);

async function refreshChrome() {
  try {
    const [o] = await Promise.all([api('/submissions?status=needs_human&limit=1')]);
    $('#humanBadge').textContent = o.total ? (o.total > 999 ? '999+' : o.total) : '';
    const j = await api('/jobs'); const w = j.worker;
    $('#workerChip').innerHTML = w.current
      ? `<span class="dot busy"></span>Submitting<br><span class="muted">${esc(w.current.site)} → ${esc(w.current.directory)}</span>`
      : w.enabled ? '<span class="dot go"></span>Auto-submit on<br><span class="muted">Waiting for the next item</span>' : '<span class="dot"></span>Auto-submit paused';
  } catch { /* ignore */ }
}

async function boot() {
  const me = await fetch('/api/me').then((r) => r.json());
  if (!me.authed) return showLogin();
  $('#shell').hidden = false; route(); refreshChrome();
  setInterval(refreshChrome, 15000);
}

/* ---------- Overview ---------- */
async function viewOverview() {
  const o = await api('/overview');
  const c = o.counts; const g = (k) => c[k] || 0;
  const stages = [['queued', 'Queued'], ['needs_human', 'Needs you'], ['submitted', 'Submitted'], ['confirmed', 'Confirmed'], ['live', 'Live links'], ['failed', 'Failed']];
  const flow = stages.reduce((a, [k]) => a + g(k), 0) || 1;
  const i = o.integrations;
  const setupLeft = [!o.sites.length, !i.ai, !i.imap, !i.search].filter(Boolean).length;
  main.innerHTML = `
  <div class="page-head"><div><h1>Overview</h1><p>${o.sites.length ? `${o.sites.length} site${o.sites.length > 1 ? 's' : ''}, ${fmt(o.dirs.alive)} live directories, ${fmt(o.today)} submitted today.` : 'Add your first site to start building links.'}</p></div>
    <div class="actions"><a class="btn" href="#/human">Open your queue</a><button class="btn primary" id="addSite">Add site</button></div></div>

  <section class="panel pipeline">
    <div class="pipe-top"><div class="pipe-total"><b class="num">${fmt(g('live'))}</b>live backlinks across all sites</div>
      <div class="legend"><span>Auto success rate <b>${o.autoSuccessRate == null ? '—' : `${o.autoSuccessRate}%`}</b></span><span>Approval rate <b>${o.approvalRate == null ? '—' : `${o.approvalRate}%`}</b></span></div></div>
    <div class="pipe-strip" aria-hidden="true">${stages.map(([k]) => `<span style="flex-grow:${g(k)};background:${STATUS[k][1]}"></span>`).join('')}</div>
    <div class="pipe-stages">${stages.map(([k, l]) => `<div class="stage"><a href="#/submissions?status=${k}"><div class="v num">${fmt(g(k))}</div><div class="l"><span class="sw" style="background:${STATUS[k][1]}"></span>${l}<span class="muted">${Math.round((g(k) / flow) * 100)}%</span></div></a></div>`).join('')}</div>
  </section>

  <div class="grid g-2">
    <section class="panel"><div class="panel-head"><h2>Last 30 days</h2><div class="legend"><span><i style="background:var(--s-submitted)"></i>Submitted</span><span><i style="background:var(--s-live)"></i>Went live</span><span><i style="background:var(--s-failed)"></i>Failed</span></div></div>
      <div class="panel-body">${chart(o.days)}</div></section>
    ${setupLeft ? `<section class="panel setup"><div class="panel-head"><h2>Finish setup</h2><span class="muted small">${4 - setupLeft} of 4 done</span></div><div class="panel-body"><ul>
      ${setupItem(o.sites.length, 'Add a site', 'The AI reads it and writes the listing copy.', '#/sites')}
      ${setupItem(i.ai, 'Connect an AI model', 'Fills unknown forms and writes unique copy per directory.', '#/settings')}
      ${setupItem(i.imap, 'Connect the submissions inbox', 'Confirmation emails get clicked automatically.', '#/settings')}
      ${setupItem(i.search, 'Add a search API key', 'Finds new directories in each site’s niche every week.', '#/settings')}
    </ul></div></section>` : `<section class="panel"><div class="panel-head"><h2>Directory database</h2><a class="small" href="#/directories">Browse</a></div>
      <div class="facts" style="grid-template-columns:1fr 1fr">${[['Alive', o.dirs.alive], ['Proven automatic', o.dirs.proven_auto], ['Found this month', o.dirs.new_found], ['CAPTCHA (yours)', o.dirs.captcha]].map(([l, v]) => `<div class="fact"><div class="v num">${fmt(v)}</div><div class="l">${l}</div></div>`).join('')}</div></section>`}
  </div>

  <div class="grid g-2 section-gap">
    <section class="panel"><div class="panel-head"><h2>Sites</h2><a class="small" href="#/sites">All sites</a></div>
      ${o.sites.length ? `<div class="table-wrap"><table><thead><tr><th>Site</th><th>Progress</th><th class="r">Live</th><th class="r">Submitted</th><th class="r">Needs you</th></tr></thead><tbody>
      ${o.sites.slice(0, 10).map((s) => { const t = (s.submitted || 0) + (s.queued || 0) + (s.human || 0) || 1; return `<tr><td><a class="site-cell" href="#/site/${s.id}">${fav(s)}<span class="cell-main">${esc(s.domain)}</span></a></td>
        <td><div class="bar"><span style="width:${(s.live || 0) / t * 100}%;background:var(--s-live)"></span><span style="width:${((s.submitted || 0) - (s.live || 0)) / t * 100}%;background:var(--s-submitted)"></span><span style="width:${(s.human || 0) / t * 100}%;background:var(--s-human)"></span></div></td>
        <td class="r num">${fmt(s.live || 0)}</td><td class="r num">${fmt(s.submitted || 0)}</td><td class="r num">${s.human ? `<a href="#/human">${fmt(s.human)}</a>` : 0}</td></tr>`; }).join('')}
      </tbody></table></div>` : '<div class="empty"><h3>No sites yet</h3>Add a site and the matching directories are queued straight away.<br><button class="btn primary" data-add>Add site</button></div>'}
    </section>
    <section class="panel"><div class="panel-head"><h2>Recent activity</h2><a class="small" href="#/activity">All activity</a></div>
      <div class="panel-body">${feed(o.activity)}</div></section>
  </div>
  ${o.topDirs.length ? `<section class="panel section-gap"><div class="panel-head"><h2>Directories giving you the most live links</h2></div><div class="table-wrap"><table><thead><tr><th>Directory</th><th>Category</th><th>DR</th><th class="r">Live links</th></tr></thead><tbody>
    ${o.topDirs.map((d) => `<tr><td class="cell-main">${esc(d.name)} <span class="muted small">${esc(d.domain)}</span></td><td>${esc(d.category)}</td><td>${drBadge(d.dr)}</td><td class="r num">${d.live}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`;
  $('#addSite').onclick = addSiteFlow; $('[data-add]')?.addEventListener('click', addSiteFlow);
}
const setupItem = (ok, title, text, href) => `<li><span class="tick ${ok ? 'ok' : ''}"></span><div><a href="${href}" class="cell-main" style="color:inherit">${title}</a><div class="muted small">${text}</div></div></li>`;

function chart(days) {
  const W = 640, H = 190, P = 26, max = Math.max(4, ...days.map((d) => d.submitted + d.failed));
  const bw = (W - P) / days.length;
  const y = (v) => H - 20 - (v / max) * (H - 36);
  const ticks = [0, Math.round(max / 2), max];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Submissions per day over the last 30 days">
    ${ticks.map((t) => `<line class="grid-l" x1="${P}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="0" y="${y(t) + 4}">${t}</text>`).join('')}
    ${days.map((d, i) => { const x = P + i * bw + 2, w = Math.max(bw - 5, 2); return `<g><title>${d.day}: ${d.submitted} submitted, ${d.live} live, ${d.failed} failed</title>
      <rect x="${x}" y="${y(d.submitted + d.failed)}" width="${w}" height="${H - 20 - y(d.failed)}" fill="var(--s-failed)" rx="1.5" opacity=".75"/>
      <rect x="${x}" y="${y(d.submitted)}" width="${w}" height="${H - 20 - y(d.submitted)}" fill="var(--s-submitted)" rx="1.5"/>
      <rect x="${x}" y="${y(d.live)}" width="${w}" height="${H - 20 - y(d.live)}" fill="var(--s-live)" rx="1.5"/></g>`; }).join('')}
    ${[0, 10, 20, 29].map((i) => `<text x="${i === 29 ? W : P + i * bw}" y="${H - 4}" text-anchor="${i === 29 ? 'end' : 'start'}">${new Date(days[i].day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</text>`).join('')}
  </svg>`;
}
function feed(rows) {
  if (!rows.length) return '<div class="muted">Nothing yet. Activity appears here as the worker runs.</div>';
  return `<ul class="feed">${rows.map((a) => `<li><span class="t">${ago(a.at)}</span><span class="lv-${a.level}">${esc(a.message)}</span></li>`).join('')}</ul>`;
}

/* ---------- Add site ---------- */
let CATS = null;
async function cats() { CATS ??= await api('/categories'); return CATS; }
async function addSiteFlow() {
  openDrawer(`<div class="drawer-head"><h2>Add a site</h2><button class="btn ghost sm" data-close>Close</button></div>
    <div class="drawer-body"><form class="form" id="analyzeForm">
      <label>Website address<input name="url" placeholder="prometricmcq.com" required></label>
      <p class="muted small" style="margin:0">The AI reads the homepage and drafts the listing: name, tagline, descriptions, tags, niche and which directory categories fit. You can edit everything before saving.</p>
      <div><button class="btn primary" type="submit">Analyze site</button></div></form><div id="profile"></div></div>`, (p) => {
    $('#analyzeForm', p).onsubmit = async (e) => {
      e.preventDefault(); const b = $('button', e.target); busy(b, true, 'Reading the site…');
      try { const prof = await api('/sites/preview', { body: { url: e.target.url.value } }); await renderProfileForm($('#profile', p), prof, true); }
      catch (err) { fail(err); } finally { busy(b, false); }
    };
  });
}
async function renderProfileForm(el, s, isNew) {
  const all = await cats(); const chosen = new Set((s.categories || '').split(',').filter(Boolean));
  el.innerHTML = `<form class="form section-gap" id="siteForm">
    ${isNew && !s.ai ? '<p class="reason">No AI model is connected, so this draft only uses the page’s meta tags. Connect one in Settings for better copy.</p>' : ''}
    <div class="form-row"><label>Name<input name="name" value="${esc(s.name)}" required></label><label>Contact email <span class="hint">Optional</span><input name="email" type="email" value="${esc(s.email || '')}"></label></div>
    <label>Tagline<input name="tagline" maxlength="90" value="${esc(s.tagline)}"></label>
    <label>Short description <span class="hint">Up to 160 characters</span><input name="short_desc" maxlength="200" value="${esc(s.short_desc)}"></label>
    <label>Full description<textarea name="long_desc" rows="5">${esc(s.long_desc)}</textarea></label>
    <div class="form-row"><label>Tags<input name="tags" value="${esc(s.tags)}"></label><label>Niche<input name="niche" value="${esc(s.niche)}"></label></div>
    <div class="form-row"><label>Logo URL<input name="logo_url" value="${esc(s.logo_url)}"></label><label>Main country<input name="country" value="${esc(s.country)}" placeholder="global"></label></div>
    <div><div class="split-head"><h3>Directory categories</h3><span class="muted small" id="catCount"></span></div>
      <div class="cats">${all.map((c) => `<label class="cat-opt ${chosen.has(c.category) ? 'on' : ''}"><input type="checkbox" value="${esc(c.category)}" ${chosen.has(c.category) ? 'checked' : ''}>${esc(c.label)} <small>${fmt(c.alive)}</small></label>`).join('')}</div></div>
    <div class="form-row"><label>Submissions per day <span class="hint">Automatic ones, for this site</span><input name="per_day" type="number" min="1" max="100" value="${s.per_day || 10}"></label>
      <label>Minimum DR <span class="hint">0 = include directories without a known DR</span><input name="min_dr" type="number" min="0" max="100" value="${s.min_dr || 0}"></label></div>
    <div class="actions"><button class="btn primary" type="submit">${isNew ? 'Save and queue directories' : 'Save changes'}</button>${isNew ? '' : '<button class="btn" type="button" id="requeue">Queue new matching directories</button>'}</div>
  </form>`;
  const count = () => { const n = $$('.cat-opt input:checked', el).reduce((a, i) => a + (all.find((c) => c.category === i.value)?.alive || 0), 0); $('#catCount', el).textContent = `about ${fmt(n)} directories`; };
  $$('.cat-opt', el).forEach((l) => l.querySelector('input').addEventListener('change', (e) => { l.classList.toggle('on', e.target.checked); count(); }));
  count();
  $('#requeue', el)?.addEventListener('click', async () => { const r = await api(`/sites/${s.id}/queue`, { body: {} }).catch(fail); if (r) toast(`${r.queued} new directories queued`); });
  $('#siteForm', el).onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const btn = $('button[type=submit]', f); busy(btn, true, 'Saving…');
    const body = Object.fromEntries(['name', 'email', 'tagline', 'short_desc', 'long_desc', 'tags', 'niche', 'logo_url', 'country'].map((k) => [k, f[k].value.trim()]));
    body.per_day = Number(f.per_day.value); body.min_dr = Number(f.min_dr.value);
    body.categories = $$('.cat-opt input:checked', el).map((i) => i.value).join(',');
    try {
      if (isNew) { const r = await api('/sites', { body: { ...body, url: s.url } }); closeDrawer(); toast(`Site saved — ${r.queued} directories queued`); location.hash = `#/site/${r.id}`; }
      else { await api(`/sites/${s.id}`, { method: 'PUT', body }); toast('Changes saved'); route(); }
    } catch (err) { fail(err); } finally { busy(btn, false); }
  };
}

/* ---------- Sites ---------- */
async function viewSites() {
  const sites = await api('/sites');
  main.innerHTML = `<div class="page-head"><div><h1>Sites</h1><p>Each site gets its own listing copy, categories and daily limit.</p></div><div class="actions"><button class="btn primary" id="addSite">Add site</button></div></div>
  <section class="panel">${sites.length ? `<div class="table-wrap"><table><thead><tr><th>Site</th><th>Niche</th><th>Progress</th><th class="r">Live</th><th class="r">Submitted</th><th class="r">Queued</th><th class="r">Needs you</th><th>Status</th></tr></thead><tbody>
    ${sites.map((s) => { const t = s.total || 1; return `<tr><td><a class="site-cell" href="#/site/${s.id}">${fav(s)}<div style="min-width:0"><div class="cell-main">${esc(s.name)}</div><div class="cell-sub">${esc(s.domain)}</div></div></a></td>
    <td class="ellipsis">${esc(s.niche)}</td>
    <td><div class="bar"><span style="width:${(s.live || 0) / t * 100}%;background:var(--s-live)"></span><span style="width:${(s.submitted || 0) / t * 100}%;background:var(--s-submitted)"></span><span style="width:${(s.human || 0) / t * 100}%;background:var(--s-human)"></span><span style="width:${(s.failed || 0) / t * 100}%;background:var(--s-failed)"></span></div></td>
    <td class="r num">${fmt(s.live || 0)}</td><td class="r num">${fmt(s.submitted || 0)}</td><td class="r num">${fmt(s.queued || 0)}</td><td class="r num">${fmt(s.human || 0)}</td>
    <td>${s.active ? '<span class="chip good">Active</span>' : '<span class="chip">Paused</span>'}</td></tr>`; }).join('')}
  </tbody></table></div>` : '<div class="empty"><h3>No sites yet</h3>Paste a site address and the AI drafts the listing for you.<br><button class="btn primary" data-add>Add site</button></div>'}</section>`;
  $('#addSite').onclick = addSiteFlow; $('[data-add]')?.addEventListener('click', addSiteFlow);
}

async function viewSite(id) {
  const s = await api(`/sites/${id}`);
  const st = s.stats; const g = (k) => st[k] || 0;
  main.innerHTML = `<div class="page-head"><div class="site-cell">${fav(s)}<div><h1>${esc(s.name)}</h1><p><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.domain)}</a> · ${esc(s.niche || 'no niche set')}</p></div></div>
    <div class="actions"><a class="btn" href="/api/sites/${s.id}/export.csv">Export CSV</a><button class="btn" id="pause">${s.active ? 'Pause site' : 'Resume site'}</button><button class="btn danger" id="del">Delete</button></div></div>
  <section class="panel"><div class="facts" style="grid-template-columns:repeat(6,minmax(0,1fr))">${[['live', 'Live links'], ['submitted', 'Submitted'], ['confirmed', 'Confirmed'], ['queued', 'Queued'], ['needs_human', 'Needs you'], ['failed', 'Failed']].map(([k, l]) => `<a class="fact" style="color:inherit" href="#/submissions?site=${s.id}&status=${k}"><div class="v num">${fmt(g(k))}</div><div class="l">${l}</div></a>`).join('')}</div></section>
  <div class="grid g-2 section-gap">
    <section class="panel"><div class="panel-head"><h2>Listing profile</h2></div><div class="panel-body" id="pf"></div></section>
    <section class="panel"><div class="panel-head"><h2>By category</h2></div><div class="table-wrap"><table><thead><tr><th>Category</th><th class="r">Total</th><th class="r">Submitted</th><th class="r">Live</th></tr></thead><tbody>
      ${s.byCategory.map((c) => `<tr><td>${esc(c.category)}</td><td class="r num">${c.total}</td><td class="r num">${c.submitted || 0}</td><td class="r num">${c.live || 0}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nothing queued yet</td></tr>'}</tbody></table></div></section>
  </div>`;
  await renderProfileForm($('#pf'), s, false);
  $('#pause').onclick = async () => { await api(`/sites/${s.id}`, { method: 'PUT', body: { active: s.active ? 0 : 1 } }); toast(s.active ? 'Site paused' : 'Site resumed'); route(); };
  $('#del').onclick = async () => { if (!confirm(`Delete ${s.domain} and its submission history? This cannot be undone.`)) return; await api(`/sites/${s.id}`, { method: 'DELETE' }); toast('Site deleted'); location.hash = '#/sites'; };
}

/* ---------- Human queue ---------- */
async function viewHuman() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const sites = await api('/sites');
  const q = await api(`/submissions?status=needs_human&limit=300${params.get('site') ? `&site=${params.get('site')}` : ''}`);
  main.innerHTML = `<div class="page-head"><div><h1>Your queue</h1><p>${fmt(q.total)} submissions the worker could not finish alone — usually a CAPTCHA or a login. Everything is filled in for you: open the page, paste, submit.</p></div>
    <div class="actions"><select id="hqSite"><option value="">All sites</option>${sites.map((s) => `<option value="${s.id}" ${params.get('site') == s.id ? 'selected' : ''}>${esc(s.domain)}</option>`).join('')}</select>
    <span class="muted small"><span class="kbd">J</span> <span class="kbd">K</span> move · <span class="kbd">O</span> open · <span class="kbd">D</span> done · <span class="kbd">S</span> skip</span></div></div>
  ${q.rows.length ? `<div class="hq"><section class="panel hq-list" id="hqList">${q.rows.map((r, i) => `<button class="hq-item ${i === 0 ? 'on' : ''}" data-i="${i}">
      <div class="row1"><span class="cell-main ellipsis">${esc(r.dir_name)}</span>${drBadge(r.dr)}</div>
      <div class="cell-sub">${esc(r.site_domain)} · ${esc(r.reason || r.category)}</div></button>`).join('')}</section>
    <section class="panel hq-detail" id="hqDetail"></section></div>`
    : '<section class="panel"><div class="empty"><h3>Your queue is empty</h3>The worker handles everything it can on its own. Items appear here when a directory needs a CAPTCHA, a login or a check by you.</div></section>'}`;
  $('#hqSite').onchange = (e) => { location.hash = `#/human${e.target.value ? `?site=${e.target.value}` : ''}`; };
  if (!q.rows.length) return;
  let idx = 0; const rows = q.rows;
  const select = async (i) => {
    idx = Math.max(0, Math.min(rows.length - 1, i));
    $$('.hq-item').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === idx));
    $(`.hq-item[data-i="${idx}"]`)?.scrollIntoView({ block: 'nearest' });
    const r = rows[idx]; const d = $('#hqDetail');
    d.innerHTML = `<div class="panel-head"><div><h2>${esc(r.dir_name)}</h2><div class="muted small">${esc(r.dir_domain)} · ${esc(r.category)} · for <b>${esc(r.site_domain)}</b></div></div>${drBadge(r.dr)}</div>
      <div class="panel-body"><div class="reason">${esc(r.reason || 'Needs a human')}</div>
      <div class="actions" style="margin-bottom:16px"><a class="btn primary" id="hqOpen" href="${esc(r.submit_url)}" target="_blank" rel="noopener">Open submit page</a>
        <button class="btn" id="hqDone">Mark submitted</button><button class="btn" id="hqSkip">Skip</button>
        <button class="btn ghost" id="hqPaid">It’s paid</button><button class="btn ghost" id="hqDead">It’s dead</button><button class="btn ghost" id="hqAuto">Retry automatically</button></div>
      <div id="hqPayload" class="muted">Preparing the listing copy…</div>
      ${r.proof ? `<h3 class="section-gap">What the worker saw</h3><img class="proof" src="/proofs/${esc(r.proof)}" data-proof="${esc(r.proof)}" alt="Screenshot of ${esc(r.dir_name)}">` : ''}</div>`;
    const done = (msg) => { toast(msg); rows.splice(idx, 1); $(`.hq-item[data-i="${idx}"]`)?.remove(); $$('.hq-item').forEach((b, j) => { b.dataset.i = j; }); refreshChrome(); if (!rows.length) return route(); select(idx); };
    const act = (action, extra = {}) => api(`/submissions/${r.id}/action`, { body: { action, ...extra } });
    $('#hqDone').onclick = async () => { const url = prompt('Listing URL, if the directory showed one (optional):', ''); if (url === null) return; await act('done', { listing_url: url.trim() || undefined }).catch(fail); done('Marked as submitted'); };
    $('#hqSkip').onclick = async () => { await act('skip').catch(fail); done('Skipped'); };
    $('#hqPaid').onclick = async () => { await act('paid').catch(fail); done('Directory marked paid — skipped for every site'); };
    $('#hqDead').onclick = async () => { await act('dead').catch(fail); done('Directory marked dead — skipped for every site'); };
    $('#hqAuto').onclick = async () => { await act('force_auto').catch(fail); done('Back in the automatic queue'); };
    try {
      const p = await api(`/submissions/${r.id}/payload`, { body: {} });
      const fields = [['Website', p.url], ['Name', p.name], ['Email', p.email], ['Tagline', p.tagline], ['Short description', p.short_desc], ['Description', p.description], ['Category', p.category], ['Tags', p.tags], ['Logo URL', p.logo_url]].filter(([, v]) => v);
      if (rows[idx] !== r) return;
      $('#hqPayload').outerHTML = `<div>${fields.map(([k, v]) => `<div class="copy-field"><span class="k">${k}</span><span class="v">${esc(v)}</span><button class="btn copy-btn" data-copy="${esc(v)}">Copy</button></div>`).join('')}</div>`;
    } catch (e) { $('#hqPayload').textContent = e.message; }
  };
  $$('.hq-item').forEach((b) => (b.onclick = () => select(Number(b.dataset.i))));
  select(0);
  document.onkeydown = (e) => {
    if (current !== 'human' || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === 'j') select(idx + 1); else if (k === 'k') select(idx - 1);
    else if (k === 'o') $('#hqOpen')?.click(); else if (k === 'd') $('#hqDone')?.click(); else if (k === 's') $('#hqSkip')?.click();
  };
}

/* ---------- Submissions ---------- */
async function viewSubmissions() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const sites = await api('/sites');
  const state = { status: params.get('status') || '', site: params.get('site') || '', q: '', offset: 0 };
  main.innerHTML = `<div class="page-head"><div><h1>Submissions</h1><p>Every site × directory pair, with the worker’s note and screenshot.</p></div></div>
  <section class="panel"><div class="filters">
    <input type="search" id="fq" placeholder="Search directories">
    <select id="fsite"><option value="">All sites</option>${sites.map((s) => `<option value="${s.id}">${esc(s.domain)}</option>`).join('')}</select>
    <select id="fstatus"><option value="">Any status</option>${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join('')}</select>
    <span class="grow"></span>
    <select id="bulk" disabled><option value="">With selected…</option><option value="requeue">Queue again</option><option value="skip">Skip</option><option value="force_auto">Retry automatically</option></select>
  </div><div id="subTable"></div></section>`;
  $('#fsite').value = state.site; $('#fstatus').value = state.status;
  const load = async () => {
    const qs = new URLSearchParams({ limit: 50, offset: state.offset, ...(state.status && { status: state.status }), ...(state.site && { site: state.site }), ...(state.q && { q: state.q }) });
    const r = await api(`/submissions?${qs}`);
    $('#subTable').innerHTML = r.rows.length ? `<div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="selAll" aria-label="Select all"></th><th>Directory</th><th>Site</th><th>DR</th><th>Status</th><th>Note</th><th>Proof</th><th>Updated</th><th></th></tr></thead><tbody>
      ${r.rows.map((s) => `<tr><td><input type="checkbox" class="sel" value="${s.id}" aria-label="Select"></td>
        <td><div class="cell-main ellipsis">${esc(s.dir_name)}</div><div class="cell-sub"><a href="${esc(s.listing_url || s.submit_url)}" target="_blank" rel="noopener">${esc(s.dir_domain)}</a> · ${esc(s.category)}</div></td>
        <td>${esc(s.site_domain)}</td><td>${drBadge(s.dr)}</td><td>${tag(s.status)}</td><td><div class="cell-sub" title="${esc(s.reason)}">${esc(s.reason)}</div></td>
        <td>${s.proof ? `<img class="thumb" src="/proofs/${esc(s.proof)}" data-proof="${esc(s.proof)}" alt="Screenshot" loading="lazy">` : ''}</td>
        <td class="muted small" style="white-space:nowrap">${ago(s.updated_at)}</td>
        <td class="r">${['queued', 'failed', 'needs_human'].includes(s.status) ? `<button class="btn sm" data-run="${s.id}">Submit now</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div><div class="pager"><span>${fmt(state.offset + 1)}–${fmt(Math.min(state.offset + 50, r.total))} of ${fmt(r.total)}</span><span class="actions"><button class="btn sm" id="prev" ${state.offset ? '' : 'disabled'}>Previous</button><button class="btn sm" id="next" ${state.offset + 50 < r.total ? '' : 'disabled'}>Next</button></span></div>`
      : '<div class="empty"><h3>Nothing here</h3>No submissions match these filters.</div>';
    $('#prev')?.addEventListener('click', () => { state.offset -= 50; load(); });
    $('#next')?.addEventListener('click', () => { state.offset += 50; load(); });
    const sync = () => { $('#bulk').disabled = !$$('.sel:checked').length; };
    $$('.sel').forEach((c) => (c.onchange = sync));
    $('#selAll')?.addEventListener('change', (e) => { $$('.sel').forEach((c) => (c.checked = e.target.checked)); sync(); });
    $$('[data-run]').forEach((b) => (b.onclick = async () => {
      busy(b, true, 'Submitting…');
      try { const res = await api(`/submissions/${b.dataset.run}/action`, { body: { action: 'run' } }); toast(`${STATUS[res.status]?.[0] || res.status}: ${res.reason}`, res.status === 'failed'); load(); }
      catch (e) { fail(e); busy(b, false); }
    }));
  };
  let t; $('#fq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; state.offset = 0; load(); }, 250); };
  $('#fsite').onchange = (e) => { state.site = e.target.value; state.offset = 0; load(); };
  $('#fstatus').onchange = (e) => { state.status = e.target.value; state.offset = 0; load(); };
  $('#bulk').onchange = async (e) => {
    const ids = $$('.sel:checked').map((c) => Number(c.value)); if (!e.target.value || !ids.length) return;
    await api('/submissions/bulk', { body: { ids, action: e.target.value } }).catch(fail); toast(`${ids.length} updated`); e.target.value = ''; load(); refreshChrome();
  };
  load();
}

/* ---------- Directories ---------- */
async function viewDirectories() {
  const c = await cats();
  const state = { q: '', category: '', status: 'alive', auto: '', min_dr: '', source: '', sort: 'dr', offset: 0 };
  main.innerHTML = `<div class="page-head"><div><h1>Directories</h1><p>The shared database every site draws from. It grows weekly from the open-source lists and the directory finder.</p></div>
    <div class="actions"><button class="btn" id="runSync">Sync lists now</button><button class="btn" id="runFind">Find new directories</button><button class="btn primary" id="addDir">Add directory</button></div></div>
  <section class="panel"><div class="filters">
    <input type="search" id="dq" placeholder="Search name, domain or notes">
    <select id="dcat"><option value="">All categories</option>${c.map((x) => `<option value="${esc(x.category)}">${esc(x.label)} (${x.alive})</option>`).join('')}</select>
    <div class="seg" id="dstatus">${[['alive', 'Alive'], ['new', 'New'], ['dead', 'Dead'], ['paid', 'Paid'], ['', 'All']].map(([v, l]) => `<button data-v="${v}" class="${v === 'alive' ? 'on' : ''}">${l}</button>`).join('')}</div>
    <select id="dauto"><option value="">Any submit type</option><option value="yes">Automatic</option><option value="captcha">Has CAPTCHA</option><option value="login">Needs login</option></select>
    <select id="dsrc"><option value="">Any source</option><option value="yaml">Open-source lists</option><option value="discovered">Found by finder</option><option value="manual">Added by you</option></select>
    <input type="number" id="ddr" placeholder="Min DR" min="0" max="100" style="min-width:90px;width:90px">
    <select id="dsort"><option value="dr">Sort by DR</option><option value="name">Sort by name</option><option value="newest">Newest first</option><option value="success">Most successful</option></select>
  </div><div id="dirTable"></div></section>`;
  const load = async () => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries({ ...state, limit: 50 }).filter(([, v]) => v !== '')));
    const r = await api(`/directories?${qs}`);
    $('#dirTable').innerHTML = r.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Directory</th><th>Category</th><th>DR</th><th>Submit type</th><th class="r">Tried</th><th class="r">Live</th><th>Status</th><th></th></tr></thead><tbody>
      ${r.rows.map((d) => `<tr><td><div class="cell-main ellipsis">${esc(d.name)}</div><div class="cell-sub"><a href="${esc(d.submit_url)}" target="_blank" rel="noopener">${esc(d.submit_url.replace(/^https?:\/\/(www\.)?/, ''))}</a></div></td>
        <td>${esc(d.category)}</td><td>${drBadge(d.dr)}</td>
        <td>${d.has_captcha ? '<span class="chip warn">CAPTCHA</span>' : d.needs_login ? '<span class="chip warn">Login</span>' : d.auto_ok ? '<span class="chip good">Proven auto</span>' : d.auto === 'yes' ? '<span class="chip good">Automatic</span>' : '<span class="chip">Try auto</span>'}${d.homepage_only ? ' <span class="chip">Homepage</span>' : ''}</td>
        <td class="r num">${d.attempts}</td><td class="r num">${d.live}</td>
        <td><select class="dstat" data-id="${d.id}" style="height:28px;width:auto">${['alive', 'new', 'dead', 'paid'].map((s) => `<option ${d.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
        <td class="r"><button class="btn sm ghost" data-edit="${d.id}">Edit</button></td></tr>`).join('')}
    </tbody></table></div><div class="pager"><span>${fmt(state.offset + 1)}–${fmt(Math.min(state.offset + 50, r.total))} of ${fmt(r.total)}</span><span class="actions"><button class="btn sm" id="prev" ${state.offset ? '' : 'disabled'}>Previous</button><button class="btn sm" id="next" ${state.offset + 50 < r.total ? '' : 'disabled'}>Next</button></span></div>`
      : '<div class="empty"><h3>No directories match</h3>Try another category or status.</div>';
    $('#prev')?.addEventListener('click', () => { state.offset -= 50; load(); });
    $('#next')?.addEventListener('click', () => { state.offset += 50; load(); });
    $$('.dstat').forEach((s) => (s.onchange = async () => { await api(`/directories/${s.dataset.id}`, { method: 'PUT', body: { status: s.value } }).catch(fail); toast(`Marked ${s.value}`); }));
    $$('[data-edit]').forEach((b) => (b.onclick = () => editDir(r.rows.find((d) => d.id == b.dataset.edit), load)));
  };
  const set = (k) => (e) => { state[k] = e.target.value; state.offset = 0; load(); };
  let t; $('#dq').oninput = (e) => { clearTimeout(t); t = setTimeout(() => set('q')(e), 250); };
  $('#dcat').onchange = set('category'); $('#dauto').onchange = set('auto'); $('#dsrc').onchange = set('source'); $('#ddr').onchange = set('min_dr'); $('#dsort').onchange = set('sort');
  $$('#dstatus button').forEach((b) => (b.onclick = () => { $$('#dstatus button').forEach((x) => x.classList.toggle('on', x === b)); state.status = b.dataset.v; state.offset = 0; load(); }));
  $('#runSync').onclick = (e) => job('sync', e.currentTarget, load);
  $('#runFind').onclick = (e) => job('discover', e.currentTarget, load);
  $('#addDir').onclick = () => openDrawer(`<div class="drawer-head"><h2>Add a directory</h2><button class="btn ghost sm" data-close>Close</button></div>
    <form class="drawer-body form" id="dirForm"><label>Submit page URL<input name="url" type="url" required placeholder="https://example.com/submit"></label>
      <label>Name <span class="hint">Optional — read from the page if blank</span><input name="name"></label>
      <label>Category<select name="category">${c.map((x) => `<option value="${esc(x.category)}">${esc(x.label)}</option>`).join('')}</select></label>
      <p class="muted small" style="margin:0">It is queued for every active site that targets this category.</p>
      <div><button class="btn primary">Add directory</button></div></form>`, (p) => {
    $('#dirForm', p).onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; const b = $('button', f); busy(b, true, 'Checking the page…');
      try { const r = await api('/directories', { body: { url: f.url.value, name: f.name.value, category: f.category.value } }); closeDrawer(); toast(r.added ? (r.formDetected ? 'Directory added' : 'Added — no form seen on that page, the worker will look for one') : 'That directory is already in the database'); CATS = null; load(); }
      catch (err) { fail(err); } finally { busy(b, false); }
    };
  });
  load();
}
function editDir(d, reload) {
  openDrawer(`<div class="drawer-head"><h2>${esc(d.name)}</h2><button class="btn ghost sm" data-close>Close</button></div>
    <form class="drawer-body form" id="ed"><label>Name<input name="name" value="${esc(d.name)}"></label>
    <label>Submit page URL<input name="submit_url" value="${esc(d.submit_url)}"></label>
    <div class="form-row"><label>DR<input name="dr" type="number" min="0" max="100" value="${d.dr ?? ''}"></label><label>Category<input name="category" value="${esc(d.category)}"></label></div>
    <label class="check"><input type="checkbox" name="has_captcha" ${d.has_captcha ? 'checked' : ''}>Has a CAPTCHA (always goes to your queue)</label>
    <label class="check"><input type="checkbox" name="needs_login" ${d.needs_login ? 'checked' : ''}>Needs a login</label>
    <label>Notes<textarea name="notes">${esc(d.notes)}</textarea></label>
    <dl class="kv"><dt>Source</dt><dd>${esc(d.source)}</dd><dt>Attempts</dt><dd>${d.attempts} (${d.successes} worked)</dd><dt>Last checked</dt><dd>${ago(d.last_checked)}</dd></dl>
    <div><button class="btn primary">Save directory</button></div></form>`, (p) => {
    $('#ed', p).onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      await api(`/directories/${d.id}`, { method: 'PUT', body: { name: f.name.value, submit_url: f.submit_url.value, dr: f.dr.value === '' ? null : Number(f.dr.value), category: f.category.value, has_captcha: f.has_captcha.checked ? 1 : 0, needs_login: f.needs_login.checked ? 1 : 0, notes: f.notes.value } }).catch(fail);
      closeDrawer(); toast('Directory saved'); reload();
    };
  });
}
async function job(name, btn, after) {
  busy(btn, true, 'Running…');
  try { const r = await api(`/jobs/${name}`, { body: {} }); toast(r?.skipped ? r.reason || 'Not configured yet' : `Done: ${Object.entries(r || {}).map(([k, v]) => `${k} ${v}`).join(', ')}`); after?.(); }
  catch (e) { fail(e); } finally { busy(btn, false); }
}

/* ---------- Activity ---------- */
async function viewActivity() {
  let level = ''; let offset = 0;
  main.innerHTML = `<div class="page-head"><div><h1>Activity</h1><p>What the worker, the inbox watcher and the scheduled jobs did.</p></div>
    <div class="seg" id="lv">${[['', 'Everything'], ['warn', 'Warnings'], ['error', 'Errors']].map(([v, l]) => `<button data-v="${v}" class="${v ? '' : 'on'}">${l}</button>`).join('')}</div></div>
    <section class="panel"><div class="panel-body" id="act"></div><div class="pager"><span></span><button class="btn sm" id="more">Load more</button></div></section>`;
  const rows = [];
  const load = async (reset) => {
    if (reset) { rows.length = 0; offset = 0; }
    const r = await api(`/activity?limit=100&offset=${offset}${level ? `&level=${level}` : ''}`); rows.push(...r); offset += r.length;
    $('#act').innerHTML = rows.length ? `<ul class="feed">${rows.map((a) => `<li><span class="t" title="${esc(a.at)} UTC">${ago(a.at)}</span><span class="lv-${a.level}">${a.site_domain ? `<span class="chip">${esc(a.site_domain)}</span> ` : ''}${esc(a.message)}</span></li>`).join('')}</ul>` : '<div class="muted">No activity yet.</div>';
    $('#more').disabled = r.length < 100;
  };
  $$('#lv button').forEach((b) => (b.onclick = () => { $$('#lv button').forEach((x) => x.classList.toggle('on', x === b)); level = b.dataset.v; load(true); }));
  $('#more').onclick = () => load();
  load(true);
}

/* ---------- Settings ---------- */
async function viewSettings() {
  const [s, j, logins] = await Promise.all([api('/settings'), api('/jobs'), api('/logins')]);
  const JOBS = [['inbox', 'Check the inbox', 'Every 5 minutes'], ['links', 'Check live links', 'Daily'], ['sync', 'Sync directory lists', 'Weekly'], ['discover', 'Find new directories', 'Weekly'], ['health', 'Health-check directories', 'Monthly']];
  main.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>Secrets are stored on your server and never shown again in full.</p></div></div>
  <div class="grid g-half">
    <form class="panel" id="sAi"><div class="panel-head"><h2>AI model</h2><button class="btn sm" type="button" data-test="ai">Test</button></div><div class="panel-body form">
      <label>API base URL <span class="hint">Any OpenAI-compatible endpoint, e.g. https://api.openai.com/v1 or https://openrouter.ai/api/v1</span><input name="ai_base_url" value="${esc(s.ai_base_url)}"></label>
      <div class="form-row"><label>API key<input name="ai_api_key" type="password" value="${esc(s.ai_api_key)}" autocomplete="off"></label><label>Model<input name="ai_model" value="${esc(s.ai_model)}"></label></div>
      <div><button class="btn primary">Save AI settings</button></div></div></form>
    <form class="panel" id="sMail"><div class="panel-head"><h2>Submissions inbox</h2><button class="btn sm" type="button" data-test="imap">Check now</button></div><div class="panel-body form">
      <label>Address used on directory forms <span class="hint">e.g. listings@rankmacy.com — confirmation emails go here</span><input name="submit_email" type="email" value="${esc(s.submit_email)}"></label>
      <div class="form-row"><label>IMAP host<input name="imap_host" value="${esc(s.imap_host)}" placeholder="mail.rankmacy.com"></label><label>Port<input name="imap_port" value="${esc(s.imap_port)}"></label></div>
      <div class="form-row"><label>Username<input name="imap_user" value="${esc(s.imap_user)}" autocomplete="off"></label><label>Password<input name="imap_pass" type="password" value="${esc(s.imap_pass)}" autocomplete="off"></label></div>
      <div><button class="btn primary">Save inbox</button></div></div></form>
    <form class="panel" id="sWork"><div class="panel-head"><h2>Automatic submissions</h2></div><div class="panel-body form">
      <label class="check"><input type="checkbox" name="worker_enabled" ${s.worker_enabled === '1' ? 'checked' : ''}>Submit automatically in the background</label>
      <label class="check"><input type="checkbox" name="auto_queue_new" ${s.auto_queue_new === '1' ? 'checked' : ''}>Queue newly found directories for matching sites</label>
      <div class="form-row"><label>Seconds between submissions<input name="min_gap_seconds" type="number" min="20" value="${esc(s.min_gap_seconds)}"></label><label>Maximum per day, all sites<input name="global_per_day" type="number" min="1" value="${esc(s.global_per_day)}"></label></div>
      <div><button class="btn primary">Save</button></div></div></form>
    <form class="panel" id="sSearch"><div class="panel-head"><h2>Directory finder</h2></div><div class="panel-body form">
      <p class="muted small" style="margin:0">Searches the web weekly for new submission pages in each site’s niche. Needs a search API key.</p>
      <div class="form-row"><label>Provider<select name="search_provider"><option value="brave" ${s.search_provider === 'brave' ? 'selected' : ''}>Brave Search API</option><option value="serper" ${s.search_provider === 'serper' ? 'selected' : ''}>Serper (Google results)</option></select></label>
      <label>API key<input name="search_api_key" type="password" value="${esc(s.search_api_key)}" autocomplete="off"></label></div>
      <div><button class="btn primary">Save finder settings</button></div></div></form>
  </div>
  <section class="panel section-gap"><div class="panel-head"><h2>Scheduled jobs</h2></div><div class="table-wrap"><table><thead><tr><th>Job</th><th>Runs</th><th>Last run</th><th></th></tr></thead><tbody>
    ${JOBS.map(([k, l, every]) => `<tr><td class="cell-main">${l}</td><td>${every}</td><td class="muted">${ago(j.last[k])}${j.worker.jobs?.[k]?.error ? ` <span class="chip bad">${esc(j.worker.jobs[k].error)}</span>` : ''}</td><td class="r"><button class="btn sm" data-job="${k}">Run now</button></td></tr>`).join('')}
  </tbody></table></div></section>
  <section class="panel section-gap"><div class="panel-head"><h2>Saved logins</h2><button class="btn sm primary" id="addLogin">Add saved login</button></div>
    <div class="panel-body"><p class="muted small" style="margin:0 0 12px">For directories that need an account. Log in once in your own browser, export the cookies for that site with a cookie-export extension (JSON), and paste them here. The worker then submits every site to that directory while logged in. CAPTCHAs still come to your queue.</p>
    ${logins.length ? `<table><thead><tr><th>Domain</th><th>Note</th><th>Saved</th><th></th></tr></thead><tbody>${logins.map((l) => `<tr><td class="cell-main">${esc(l.domain)}</td><td>${esc(l.note)}</td><td class="muted">${ago(l.updated_at)}</td><td class="r"><button class="btn sm danger" data-dl="${l.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted">No saved logins yet.</div>'}</div></section>`;
  const save = (id, keys, checks = []) => ($(id).onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const body = {};
    keys.forEach((k) => { body[k] = f[k].value.trim(); }); checks.forEach((k) => { body[k] = f[k].checked ? '1' : '0'; });
    await api('/settings', { method: 'PUT', body }).then(() => toast('Settings saved')).catch(fail); refreshChrome();
  });
  save('#sAi', ['ai_base_url', 'ai_api_key', 'ai_model']);
  save('#sMail', ['submit_email', 'imap_host', 'imap_port', 'imap_user', 'imap_pass']);
  save('#sWork', ['min_gap_seconds', 'global_per_day'], ['worker_enabled', 'auto_queue_new']);
  save('#sSearch', ['search_provider', 'search_api_key']);
  $$('[data-test]').forEach((b) => (b.onclick = async () => {
    busy(b, true, 'Testing…');
    try { const r = await api(`/settings/test/${b.dataset.test}`, { body: {} }); toast(b.dataset.test === 'ai' ? (r.ok ? 'AI model answered' : `Unexpected reply: ${r.reply}`) : r.skipped ? 'Inbox is not set up yet' : `Inbox read: ${r.seen} new emails, ${r.confirmed} confirmations clicked`); }
    catch (e) { fail(e); } finally { busy(b, false); }
  }));
  $$('[data-job]').forEach((b) => (b.onclick = () => job(b.dataset.job, b, () => {})));
  $$('[data-dl]').forEach((b) => (b.onclick = async () => { await api(`/logins/${b.dataset.dl}`, { method: 'DELETE' }); toast('Login removed'); route(); }));
  $('#addLogin').onclick = () => openDrawer(`<div class="drawer-head"><h2>Add a saved login</h2><button class="btn ghost sm" data-close>Close</button></div>
    <form class="drawer-body form" id="lf"><label>Directory domain<input name="domain" placeholder="saashub.com" required></label>
    <label>Cookies (JSON) <span class="hint">Exported from your browser while logged in</span><textarea name="cookies" rows="10" required placeholder='[{"name":"session","value":"…","domain":".saashub.com"}]'></textarea></label>
    <label>Note<input name="note" placeholder="Account: listings@rankmacy.com"></label><div><button class="btn primary">Save login</button></div></form>`, (p) => {
    $('#lf', p).onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      try { const r = await api('/logins', { body: { domain: f.domain.value, cookies: f.cookies.value, note: f.note.value } }); closeDrawer(); toast(`Login saved for ${r.domain}`); route(); } catch (err) { fail(err); }
    };
  });
}

boot();
