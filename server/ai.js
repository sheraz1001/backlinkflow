/**
 * OpenAI-compatible chat client driven by dashboard settings.
 * Works with OpenAI, OpenRouter, Groq, DeepSeek, Ollama, etc. (any /v1/chat/completions).
 */
import { getSetting } from './db.js';

export function aiConfigured() {
  return Boolean(getSetting('ai_base_url') && getSetting('ai_api_key'));
}

export async function chat(messages, { maxTokens = 800, temperature = 0.4, json = false } = {}) {
  const base = getSetting('ai_base_url').replace(/\/+$/, '');
  const key = getSetting('ai_api_key');
  if (!base || !key) throw new Error('AI endpoint not configured (Settings → AI)');
  const body = { model: getSetting('ai_model'), messages, max_tokens: maxTokens, temperature, stream: false };
  if (json) body.response_format = { type: 'json_object' };
  let res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  // Some providers reject response_format — retry once without it.
  if (!res.ok && json && res.status === 400) {
    delete body.response_format;
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
  }
  if (!res.ok) throw new Error(`AI HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const text = (await res.text()).trim();
  let data;
  if (text.startsWith('{')) data = JSON.parse(text);
  else {
    // SSE-tolerant: join streamed deltas
    let content = '';
    for (const line of text.split('\n')) {
      const p = line.replace(/^data:\s*/, '').trim();
      if (!p || p === '[DONE]') continue;
      try { const c = JSON.parse(p); content += c.choices?.[0]?.delta?.content || c.choices?.[0]?.message?.content || ''; } catch { /* skip */ }
    }
    return content;
  }
  return data.choices?.[0]?.message?.content || '';
}

/** Ask for a JSON object; tolerant of code fences and chatter around it. */
export async function chatJSON(system, user, opts = {}) {
  const out = await chat([{ role: 'system', content: system }, { role: 'user', content: user }], { ...opts, json: true });
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI returned no JSON');
  return JSON.parse(m[0]);
}
