/**
 * Inbox watcher: reads the submission mailbox over IMAP, clicks confirmation links
 * from directories we submitted to, and records approval / "now live" emails.
 */
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { all, run, getSetting, log, domainOf } from './db.js';
import { getBrowserPage } from './engine.js';

const CONFIRM_RE = /(confirm|verify|verification|activate|activation|validate|approve your|complete (your )?(registration|submission))/i;
const LIVE_RE = /(approved|is (now )?live|has been (published|approved|listed)|now listed|listing is live|congratulations)/i;
const REJECT_RE = /(rejected|declined|not (been )?approved|unable to (approve|list))/i;

export function imapConfigured() {
  return Boolean(getSetting('imap_host') && getSetting('imap_user') && getSetting('imap_pass'));
}

function linksOf(mail) {
  const html = mail.html || '';
  const out = [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({ href: m[1].replace(/&amp;/g, '&'), text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }));
  for (const m of (mail.text || '').matchAll(/https?:\/\/[^\s<>"')]+/g)) out.push({ href: m[0], text: '' });
  return out.filter((l) => /^https?:/i.test(l.href));
}

/** Match an email to a pending submission by sender domain or link domains. */
function matchSubmission(fromDomain, links) {
  const pending = all(`SELECT s.id, s.site_id, s.directory_id, s.status, d.domain, d.name FROM submissions s
    JOIN directories d ON d.id = s.directory_id WHERE s.status IN ('submitted','confirmed','needs_human')`);
  const doms = new Set([fromDomain, ...links.map((l) => domainOf(l.href))].filter(Boolean));
  const root = (d) => d.split('.').slice(-2).join('.');
  const roots = new Set([...doms].map(root));
  return pending.filter((p) => doms.has(p.domain) || roots.has(root(p.domain)));
}

export async function pollInbox() {
  if (!imapConfigured()) return { skipped: true };
  const client = new ImapFlow({
    host: getSetting('imap_host'), port: Number(getSetting('imap_port') || 993), secure: true,
    auth: { user: getSetting('imap_user'), pass: getSetting('imap_pass') }, logger: false,
  });
  let confirmed = 0, live = 0, seen = 0;
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const since = new Date(Date.now() - 21 * 864e5);
    const uids = await client.search({ seen: false, since }, { uid: true });
    for (const uid of uids || []) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg?.source) continue;
      const mail = await simpleParser(msg.source);
      seen++;
      const from = (mail.from?.value?.[0]?.address || '').split('@')[1]?.toLowerCase() || '';
      const links = linksOf(mail);
      const subs = matchSubmission(from.replace(/^(mail|email|noreply|no-reply|mg|send|bounce)\./, ''), links);
      if (!subs.length) continue;
      const subject = mail.subject || '';
      const body = `${subject}\n${mail.text || ''}`;
      const confirmLink = links.find((l) => CONFIRM_RE.test(l.text) || CONFIRM_RE.test(l.href));
      for (const s of subs) {
        if (confirmLink && s.status !== 'confirmed') {
          const ok = await openLink(confirmLink.href);
          if (ok) {
            run(`UPDATE submissions SET status='confirmed', confirmed_at=datetime('now'), updated_at=datetime('now'), reason='Email confirmation link clicked' WHERE id=?`, s.id);
            log('email', `Confirmed submission to ${s.name} (clicked link in "${subject.slice(0, 80)}")`, { site_id: s.site_id, directory_id: s.directory_id });
            confirmed++;
          }
        } else if (REJECT_RE.test(body)) {
          run(`UPDATE submissions SET status='rejected', updated_at=datetime('now'), reason=? WHERE id=?`, `Rejected by email: ${subject.slice(0, 120)}`, s.id);
          log('email', `${s.name} rejected the listing: ${subject.slice(0, 100)}`, { level: 'warn', site_id: s.site_id });
        } else if (LIVE_RE.test(body)) {
          const listing = links.find((l) => domainOf(l.href) === s.domain && !/unsubscribe|login|account/i.test(l.href));
          run(`UPDATE submissions SET reason=?, listing_url=COALESCE(listing_url, ?), updated_at=datetime('now') WHERE id=?`, `Approval email: ${subject.slice(0, 120)}`, listing?.href || null, s.id);
          run(`UPDATE directories SET approvals = approvals + 1 WHERE id=?`, s.directory_id);
          log('email', `${s.name} approved the listing (“${subject.slice(0, 80)}”) — link check queued`, { site_id: s.site_id });
          live++;
        }
      }
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return { seen, confirmed, live };
}

async function openLink(href) {
  try {
    const { page, close } = await getBrowserPage();
    try {
      const r = await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(2500);
      return !r || r.status() < 400;
    } finally { await close(); }
  } catch {
    try { const r = await fetch(href, { redirect: 'follow', signal: AbortSignal.timeout(20000) }); return r.ok; } catch { return false; }
  }
}
