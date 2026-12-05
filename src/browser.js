// Browser layer: opens pages with Playwright and turns them into plain text.
// There is NO site-specific scraping here (no CSS selectors, no API interception).
// Gemini reads the text this produces and extracts the jobs (see src/extractor.js).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(ROOT, '.browsers');
const { chromium } = await import('playwright');

// Visible text that means we were blocked. Plain "captcha" is avoided on purpose:
// normal pages can show a "protected by reCAPTCHA" badge.
const BLOCK_MARKERS = ['access denied', 'verify you are human', 'are you a robot',
  'unusual traffic', 'solve the captcha', 'complete the captcha', 'request blocked',
  "you don't have permission to access"];

export class BlockedError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

/**
 * Runs inside the page: converts the DOM into compact text.
 * Links become "[text](url)" so Gemini can see job URLs. Scripts, styles, SVGs,
 * hidden elements, headers/footers/nav are dropped to keep the text small.
 */
function pageToText() {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IFRAME', 'HEADER', 'FOOTER', 'NAV', 'IMG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
  const BLOCK = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'BR', 'MAIN']);
  const out = [];
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent.replace(/\s+/g, ' ');
      if (t.trim()) out.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName)) return;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (node.tagName === 'A' && node.href && node.innerText.trim()) {
      const href = node.href.split('?')[0];
      out.push(` [${node.innerText.replace(/\s+/g, ' ').trim()}](${href}) `);
      return;
    }
    if (BLOCK.has(node.tagName)) out.push('\n');
    for (const child of node.childNodes) walk(child);
    // " | " between inline elements so "2-3 Yrs" and "Pune" don't merge into "2-3 YrsPune"
    out.push(BLOCK.has(node.tagName) ? '\n' : ' | ');
  };
  walk(document.body);
  return out.join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/( ?\| ?)+/g, ' | ')          // collapse repeated separators
    .replace(/^ ?\| ?| ?\| ?$/gm, '')      // no separators at line start/end
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export class Browser {
  constructor({ headless = true, delaySeconds = [3, 7], maxRetries = 3, log }) {
    Object.assign(this, { headless, delaySeconds, maxRetries, log });
    this.firstLoad = true;
  }

  async start() {
    // channel "chromium" = full Chromium in new-headless mode. The default
    // headless shell gets Naukri's "Access Denied" page; this one does not.
    this.browser = await chromium.launch({ headless: this.headless, channel: 'chromium' });
    const major = this.browser.version().split('.')[0];
    const context = await this.browser.newContext({
      viewport: { width: 1366, height: 900 },
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    });
    this.page = await context.newPage();
  }

  async close() {
    await this.browser?.close();
  }

  async politeWait() {
    if (this.firstLoad) { this.firstLoad = false; return; }
    await sleep(rand(...this.delaySeconds) * 1000);
  }

  async checkBlocked(status, text) {
    if (status === 403 || status === 429) throw new BlockedError(`HTTP ${status} from site`);
    if (this.page.url().toLowerCase().includes('captcha')) throw new BlockedError(`Redirected to captcha page: ${this.page.url()}`);
    const head = text.slice(0, 3000).toLowerCase();
    const marker = BLOCK_MARKERS.find((m) => head.includes(m));
    if (marker) throw new BlockedError(`Block page detected ('${marker}') at ${this.page.url()}`);
  }

  /** Load a URL and return its readable text. Retries with exponential backoff. */
  async getPageText(url) {
    let lastErr;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      await this.politeWait();
      try {
        this.log.info(`GET ${url} (attempt ${attempt})`);
        const resp = await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        // Let the page's JavaScript load its content. Ad/analytics requests may
        // never go quiet, so cap the wait instead of failing on it.
        await this.page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
        await sleep(1500);
        const text = await this.page.evaluate(pageToText);
        await this.checkBlocked(resp?.status(), text);
        return text;
      } catch (err) {
        if (err instanceof BlockedError) throw err;
        lastErr = err;
        const backoff = 2 ** attempt + Math.random();
        this.log.warn(`Attempt ${attempt} failed for ${url}: ${err.message} - backing off ${backoff.toFixed(1)}s`);
        await sleep(backoff * 1000);
      }
    }
    throw new Error(`Giving up on ${url} after ${this.maxRetries} attempts: ${lastErr?.message}`);
  }
}
