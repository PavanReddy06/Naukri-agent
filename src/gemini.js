// Gemini client: loads a prompt from prompts/*.md, fills in {{placeholders}},
// calls the Gemini REST API and returns the reply (parsed JSON or text).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GeminiError extends Error {}

/** Read prompts/<name>.md and replace every {{key}} with vars[key]. */
export function renderPrompt(name, vars) {
  const tpl = fs.readFileSync(path.join(ROOT, 'prompts', `${name}.md`), 'utf8');
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`Prompt ${name}.md uses {{${k}}} but no value was given`);
    return String(vars[k]);
  });
}

function apiKey() {
  // .env is loaded by run.js; strip quotes in case the key was pasted with them
  const key = (process.env.GEMINI_API_KEY ?? '').trim().replace(/^['"]|['"]$/g, '');
  if (!key) throw new GeminiError('GEMINI_API_KEY is missing. Put it in the .env file.');
  return key;
}

/** How long Google asks us to wait after a 429 (RetryInfo "37s"), in ms. */
function retryDelayMs(errBody, attempt) {
  const info = errBody?.error?.details?.find((d) => d['@type']?.includes('RetryInfo'));
  const secs = parseFloat(info?.retryDelay ?? '');
  return (Number.isFinite(secs) ? secs + 1 : 10 * 2 ** attempt) * 1000;
}

export class Gemini {
  constructor({ model, temperature = 0, thinkingLevel = null, minSecondsBetweenCalls = 4, maxRetries = 3, log }) {
    Object.assign(this, { model, temperature, thinkingLevel, minSecondsBetweenCalls, maxRetries, log });
    this.lastCall = 0;
    this.calls = 0;
    this.tokens = 0;
  }

  /**
   * Run prompt `name` with `vars`. If `schema` (JSON Schema) is given, Gemini must
   * answer with JSON matching it and the parsed object is returned; else plain text.
   */
  async run(name, vars, schema = null) {
    const body = {
      contents: [{ role: 'user', parts: [{ text: renderPrompt(name, vars) }] }],
      generationConfig: {
        temperature: this.temperature,
        ...(this.thinkingLevel && { thinkingConfig: { thinkingLevel: this.thinkingLevel } }),
        ...(schema && { responseMimeType: 'application/json', responseJsonSchema: schema }),
      },
    };

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      // Stay under the free tier's requests-per-minute limit
      const wait = this.lastCall + this.minSecondsBetweenCalls * 1000 - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();

      let res, json;
      try {
        res = await fetch(`${API}/${this.model}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(120000),
        });
        json = await res.json();
      } catch (err) {
        if (err instanceof GeminiError) throw err;
        this.log.warn(`Gemini ${name}: network error (${err.message}), attempt ${attempt}`);
        await sleep(2 ** attempt * 1000);
        continue;
      }
      this.calls++;

      // 429 = rate limit, 5xx = Google overloaded ("high demand"): wait and retry
      if (res.status === 429 || res.status >= 500) {
        const ms = retryDelayMs(json, attempt);
        this.log.warn(`Gemini ${name}: HTTP ${res.status} (${json?.error?.status ?? ''}), waiting ${(ms / 1000).toFixed(0)}s, attempt ${attempt}`);
        await sleep(ms);
        continue;
      }
      if (!res.ok) {
        // 400/401/403/404: bad key, unknown model, bad request: retrying won't help
        throw new GeminiError(`Gemini ${name}: HTTP ${res.status} ${json?.error?.message ?? ''}`);
      }

      this.tokens += json.usageMetadata?.totalTokenCount ?? 0;
      const cand = json.candidates?.[0];
      const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      if (!text) {
        this.log.warn(`Gemini ${name}: empty reply (finishReason=${cand?.finishReason}), attempt ${attempt}`);
        continue;
      }
      if (!schema) return text;
      try {
        return JSON.parse(text);
      } catch {
        this.log.warn(`Gemini ${name}: reply was not valid JSON, attempt ${attempt}`);
      }
    }
    throw new GeminiError(`Gemini ${name}: failed after ${this.maxRetries} attempts`);
  }
}
