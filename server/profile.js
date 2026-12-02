/**
 * Site profiles (AI reads the site) and per-directory submission copy.
 */
import { chatJSON, aiConfigured } from './ai.js';
import { CATEGORY_INFO } from './directories.js';
import { getSetting } from './db.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

const decode = (s = '') => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
function meta(html, re) { const m = html.match(re); return m ? decode(m[1].trim()) : ''; }

/** Pull the facts we need from a site's homepage. */
export async function scrapeSite(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': UA } });
  const html = await res.text();
  const finalUrl = res.url || url;
  const abs = (u) => { try { return u ? new URL(u, finalUrl).href : ''; } catch { return ''; } };
  const title = meta(html, /<title[^>]*>([^<]*)<\/title>/i);
  const description = meta(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
    meta(html, /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const ogTitle = meta(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
  const ogImage = abs(meta(html, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i));
  const icon = abs(meta(html, /<link[^>]+rel=["'][^"']*(?:apple-touch-icon|icon)[^"']*["'][^>]+href=["']([^"']*)["']/i)) || abs('/favicon.ico');
  const headings = [...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)].map((m) => decode(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())).filter(Boolean).slice(0, 12);
  const text = decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 4000);
  return { finalUrl, title, ogTitle, description, ogImage, icon, headings, text };
}

/** Build a full site profile. AI when configured, otherwise from meta tags. */
export async function buildProfile(url) {
  const s = await scrapeSite(url);
  const fallbackName = (s.ogTitle || s.title || new URL(s.finalUrl).hostname).split(/[|\-–—]/)[0].trim();
  const base = {
    url: s.finalUrl.replace(/\/$/, ''),
    name: fallbackName,
    tagline: (s.description || '').split('.')[0].slice(0, 80),
    short_desc: (s.description || '').slice(0, 160),
    long_desc: s.description || '',
    tags: '',
    niche: '',
    categories: 'general,dr-tracker,linkinbio',
    logo_url: s.ogImage || s.icon,
    country: '',
  };
  if (!aiConfigured()) return { ...base, ai: false };
  const cats = Object.entries(CATEGORY_INFO).map(([k, v]) => `${k}: ${v}`).join('\n');
  const p = await chatJSON(
    'You write accurate, honest directory-listing copy for websites. No hype, no superlatives, no invented facts, no claims the site does not make. Output JSON only.',
    `Website: ${s.finalUrl}
Title: ${s.title}
Meta description: ${s.description}
Headings: ${s.headings.join(' | ')}
Page text: ${s.text}

Return JSON with keys:
name (brand name only), tagline (max 70 chars), short_desc (max 160 chars), long_desc (3-5 sentences, 80-120 words, what it is, who it is for, key features),
tags (6-10 comma-separated keywords), niche (2-4 words, e.g. "medical exam prep"), country (ISO country it mainly serves, or "global"),
categories (comma-separated keys from the list below that genuinely fit this site; always include general, dr-tracker and linkinbio; include ai/startup only if it is a software product or tool; coupon only for online stores).
Category keys:
${cats}`,
    { maxTokens: 900 }
  );
  return {
    ...base,
    name: p.name || base.name,
    tagline: (p.tagline || base.tagline).slice(0, 90),
    short_desc: (p.short_desc || base.short_desc).slice(0, 200),
    long_desc: p.long_desc || base.long_desc,
    tags: Array.isArray(p.tags) ? p.tags.join(', ') : (p.tags || ''),
    niche: p.niche || '',
    country: p.country || '',
    categories: (Array.isArray(p.categories) ? p.categories.join(',') : (p.categories || base.categories))
      .split(',').map((c) => c.trim()).filter((c) => CATEGORY_INFO[c]).join(','),
    ai: true,
  };
}

/** Per-directory copy: same facts, reworded per directory so listings are not duplicates. */
export async function buildPayload(site, dir) {
  const email = site.email || getSetting('submit_email');
  const base = {
    name: site.name, url: site.url, email, tagline: site.tagline, short_desc: site.short_desc,
    description: site.long_desc || site.short_desc, tags: site.tags, category: site.niche || dir.category,
    logo_url: site.logo_url, country: site.country,
  };
  if (!aiConfigured()) return base;
  try {
    const p = await chatJSON(
      'You rewrite a website listing for one specific directory. Keep every fact identical, change wording and sentence order so the text is unique. No hype, no new claims. Output JSON only.',
      `Directory: ${dir.name} (${dir.category}) — ${dir.submit_url}
Site: ${site.name} — ${site.url}
Niche: ${site.niche}
Tagline: ${site.tagline}
Description: ${site.long_desc}
Tags: ${site.tags}
Return JSON: tagline (max 70 chars), short_desc (max 160 chars), description (2-4 sentences), category (the single best category label a ${dir.category} directory would use for this site).`,
      { maxTokens: 500, temperature: 0.8 }
    );
    return { ...base, tagline: p.tagline || base.tagline, short_desc: p.short_desc || base.short_desc,
      description: p.description || base.description, category: p.category || base.category };
  } catch {
    return base;
  }
}
