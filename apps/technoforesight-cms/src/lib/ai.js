// AI writing assistant on the free Gemini tier.
// Each site brings its own free Gemini API key (free limits are per Google Cloud project),
// stored encrypted. Without a key a site gets a small daily trial on the platform key.
// Writing and publishing never depend on this module.
import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { getStore } from './db/index.js';
import { decrypt, HttpError, stripHtml } from './util.js';
import { cleanHtml } from './sanitize.js';

const BUSY = 'AI is busy right now (the free daily limit is used up). Please try again after 1:30 PM, when the limit resets.';

let clientFactory = (apiKey) => new GoogleGenAI({ apiKey });
export function setClientFactory(f) { clientFactory = f; }

function pacificDay() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

export function resolveKey(site) {
  const ai = site.settings.ai || {};
  if (ai.keyEnc) return { key: decrypt(ai.keyEnc), source: 'site' };
  if (config.platformGeminiKey) return { key: config.platformGeminiKey, source: 'trial' };
  return { key: null, source: 'none' };
}

export async function usage(siteId) {
  const db = await getStore();
  return (await db.get(`sites/${siteId}/aiUsage/${pacificDay()}`)) || { count: 0, byAction: {} };
}

async function recordUsage(siteId, action, model) {
  const db = await getStore();
  const p = `sites/${siteId}/aiUsage/${pacificDay()}`;
  await db.transact(async (t) => {
    const u = (await t.get(p)) || { count: 0, byAction: {}, byModel: {} };
    u.count += 1;
    u.byAction = { ...u.byAction, [action]: (u.byAction?.[action] || 0) + 1 };
    u.byModel = { ...(u.byModel || {}), [model]: (u.byModel?.[model] || 0) + 1 };
    await t.set(p, u);
  });
}

const TONES = {
  breaking: 'breaking news: short, urgent sentences, most important fact first',
  formal: 'a formal, neutral news report',
  feature: 'a feature story: warm, descriptive, with a human angle',
  social: 'a short social media post (under 60 words) with a strong first line, no hashtags spam',
  simple: 'simple everyday Telugu that anyone can read easily',
  editorial: 'an opinion/editorial voice that is measured and clear',
};

function systemPrompt(site) {
  const s = site.settings;
  const guide = (s.ai?.styleGuide || '').trim();
  return [
    `You are the copy desk assistant of ${s.title || site.name}, a ${s.language === 'te' ? 'Telugu' : ''} newspaper.`,
    'Write in natural, correct, newsroom-quality Telugu (Unicode) unless asked otherwise. Keep names, numbers, dates, places and quotes exactly as given; never invent facts, quotes or figures.',
    'Use standard Telugu spelling and sandhi, correct punctuation, and short paragraphs.',
    guide ? `House style guide (always follow):\n${guide}` : '',
  ].filter(Boolean).join('\n\n');
}

// Each action: build(input) -> { prompt, json, schema }, and parse(result) -> output
export const ACTIONS = {
  draft: {
    label: 'Draft article',
    build: ({ text, tone }) => ({
      prompt: `Turn the following notes / press release / transcript into a complete Telugu news article.\nTone: ${TONES[tone] || TONES.formal}.\nReturn JSON with: title (Telugu headline, max 12 words), subtitle (one line), html (article body as simple HTML using <p> and, where useful, <h3> sub-heads; no <h1>).\n\nSOURCE:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { title: { type: 'string' }, subtitle: { type: 'string' }, html: { type: 'string' } }, required: ['title', 'html'] },
    }),
    parse: (o) => ({ title: o.title || '', subtitle: o.subtitle || '', html: cleanHtml(o.html || '') }),
  },
  correct: {
    label: 'Correct spelling and grammar',
    build: ({ text }) => ({
      prompt: `Correct the spelling, grammar, sandhi and punctuation of this Telugu news text. Do NOT rewrite, reorder, shorten or change meaning, names or numbers; change only what is wrong. Keep line breaks. Return JSON: corrected (the full corrected text), notes (array of short notes on the main fixes, in English).\n\nTEXT:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { corrected: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } } }, required: ['corrected'] },
    }),
    parse: (o) => ({ corrected: o.corrected || '', notes: o.notes || [] }),
  },
  rephrase: {
    label: 'Rephrase',
    build: ({ text }) => ({
      prompt: `Rephrase this Telugu passage in 3 different ways. Keep the meaning, facts, names and numbers identical; vary sentence structure and word choice. Return JSON: options (array of 3 strings).\n\nTEXT:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { options: { type: 'array', items: { type: 'string' } } }, required: ['options'] },
    }),
    parse: (o) => ({ options: (o.options || []).slice(0, 3) }),
  },
  restyle: {
    label: 'Restyle',
    build: ({ text, tone }) => ({
      prompt: `Rewrite this Telugu news text as ${TONES[tone] || TONES.formal}. Keep every fact, name, number and quote. Return JSON: html (simple HTML with <p> tags).\n\nTEXT:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { html: { type: 'string' } }, required: ['html'] },
    }),
    parse: (o) => ({ html: cleanHtml(o.html || '') }),
  },
  headlines: {
    label: 'Headline options',
    build: ({ text }) => ({
      prompt: `Suggest 5 Telugu headlines for this news article: accurate, specific, at most 10 words each, no clickbait. Return JSON: options (array of strings).\n\nARTICLE:\n${text}`,
      json: true, schema: { type: 'object', properties: { options: { type: 'array', items: { type: 'string' } } }, required: ['options'] },
    }),
    parse: (o) => ({ options: (o.options || []).slice(0, 5) }),
  },
  extras: {
    label: 'Sub-title, summary, SEO and tags',
    build: ({ text, title }) => ({
      prompt: `For this Telugu news article${title ? ` titled "${title}"` : ''}, return JSON with:\n- subtitle: one Telugu line that adds to the headline\n- summary: 2 sentence Telugu summary for push notifications and WhatsApp\n- meta: Telugu meta description, max 155 characters\n- tags: 3 to 6 short Telugu or English topic tags (people, places, topics)\n- slug: short English URL slug (lowercase words joined by hyphens, max 8 words) translating the headline\n\nARTICLE:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { subtitle: { type: 'string' }, summary: { type: 'string' }, meta: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, slug: { type: 'string' } }, required: ['subtitle', 'summary', 'meta', 'tags', 'slug'] },
    }),
    parse: (o) => ({ ...o, slug: String(o.slug || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) }),
  },
  translate: {
    label: 'Translate English to Telugu',
    build: ({ text }) => ({
      prompt: `Translate this English news text into natural newsroom Telugu. Keep names and numbers. Return JSON: html (simple HTML with <p> tags).\n\nTEXT:\n${text}`,
      json: true, schema: { type: 'object', properties: { html: { type: 'string' } }, required: ['html'] },
    }),
    parse: (o) => ({ html: cleanHtml(o.html || '') }),
  },
  tidy: {
    label: 'Tidy imported document into house style',
    build: ({ text }) => ({
      prompt: `This is a news article imported from a document. Tidy it into house style: fix obvious typos, remove stray formatting, keep all facts and wording otherwise. Return JSON: title, subtitle, html (simple HTML with <p> and <h3> only).\n\nDOCUMENT:\n${text}`,
      json: true,
      schema: { type: 'object', properties: { title: { type: 'string' }, subtitle: { type: 'string' }, html: { type: 'string' } }, required: ['html'] },
    }),
    parse: (o) => ({ title: o.title || '', subtitle: o.subtitle || '', html: cleanHtml(o.html || '') }),
  },
};

function isQuota(e) {
  const s = e?.status || e?.code || e?.error?.code;
  return s === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(String(e?.message || ''));
}

export async function runAction(site, action, input) {
  const def = ACTIONS[action];
  if (!def) throw new HttpError(400, 'Unknown AI action');
  if (site.settings.ai?.enabled === false) throw new HttpError(403, 'AI is switched off for this site');
  const text = String(input.text || '').slice(0, 30000);
  if (stripHtml(text).length < 3) throw new HttpError(400, 'Write or select some text first');
  const { key, source } = resolveKey(site);
  if (!key) throw new HttpError(400, 'No Gemini key yet. An admin can add a free key under Settings › AI.');
  if (source === 'trial') {
    const u = await usage(site.id);
    if (u.count >= config.platformTrialPerDay) throw new HttpError(429, `The free trial allows ${config.platformTrialPerDay} AI requests a day. Add your own free Gemini key under Settings › AI for more.`);
  }
  const { prompt, json, schema } = def.build({ ...input, text });
  const client = clientFactory(key);
  const models = [site.settings.ai?.model || 'gemini-flash-latest', site.settings.ai?.fallbackModel || 'gemini-flash-lite-latest'];
  let lastErr;
  for (const model of [...new Set(models)]) {
    try {
      const r = await client.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: systemPrompt(site),
          temperature: action === 'correct' ? 0.1 : 0.7,
          ...(json ? { responseMimeType: 'application/json', responseSchema: schema } : {}),
        },
      });
      const raw = typeof r.text === 'function' ? r.text() : r.text;
      let out;
      try { out = json ? JSON.parse(raw) : { text: raw }; } catch { throw new HttpError(502, 'The AI returned an unreadable answer. Please try again.'); }
      await recordUsage(site.id, action, model);
      return { ...def.parse(out), model, source };
    } catch (e) {
      lastErr = e;
      if (isQuota(e)) continue; // fall back to the lighter model
      if (e instanceof HttpError) throw e;
      const msg = String(e?.message || e);
      if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) throw new HttpError(400, 'The Gemini key was rejected. An admin can check it under Settings › AI.');
      if (/not found|is not supported/i.test(msg)) continue; // model name not available: try fallback
      console.error('Gemini error', msg);
      throw new HttpError(502, 'The AI could not answer just now. Please try again in a minute.');
    }
  }
  if (isQuota(lastErr)) throw new HttpError(429, BUSY);
  throw new HttpError(502, 'No configured Gemini model is available. Check the model names under Settings › AI.');
}

// Validates a key and lists the text models it can use (for the settings screen).
export async function testKey(apiKey) {
  const client = clientFactory(apiKey);
  const names = [];
  const pager = await client.models.list({ config: { pageSize: 100 } });
  for await (const m of pager) {
    const n = String(m.name || '').replace(/^models\//, '');
    if (/gemini/i.test(n) && (m.supportedActions || ['generateContent']).includes('generateContent')) names.push(n);
    if (names.length > 80) break;
  }
  return names.sort();
}
