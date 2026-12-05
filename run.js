// Entry point:  node run.js [--keyword K] [--location L] [--max-jobs N] [--headful] [--no-summary]
//
// For every keyword x location in config.yaml:
//   Playwright opens the Naukri search page -> page text -> Gemini extracts jobs
//   -> code validates -> next page ... -> merge into output/jobs.json
// Exit codes: 0 ok, 1 errors / no jobs, 2 blocked by captcha / access denied.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import YAML from 'yaml';

import { Browser, BlockedError } from './src/browser.js';
import { Gemini, GeminiError } from './src/gemini.js';
import { buildSearchUrl, experienceMatches, extractJobs, nowIST, RESULTS_PER_PAGE } from './src/extractor.js';
import { createLogger } from './src/logger.js';
import { save } from './src/storage.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.join(ROOT, 'output');
const log = createLogger(path.join(ROOT, 'logs', 'run.log'));

if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

const { values: args } = parseArgs({
  options: {
    keyword: { type: 'string' },
    location: { type: 'string' },
    'max-jobs': { type: 'string' },
    'max-total': { type: 'string' },   // cap across ALL searches (the UI button uses 10)
    headful: { type: 'boolean', default: false },
    'no-summary': { type: 'boolean', default: false },
    config: { type: 'string', default: path.join(ROOT, 'config.yaml') },
  },
});
const cfg = YAML.parse(fs.readFileSync(args.config, 'utf8'));
const keywords = args.keyword ? [args.keyword] : cfg.keywords;
const locations = args.location ? [args.location] : cfg.locations;
const maxJobs = Number(args['max-jobs'] ?? cfg.max_jobs_per_search ?? 200);
const maxTotal = Number(args['max-total'] ?? Infinity);
const { min: expMin, max: expMax } = cfg.experience;
const jobAge = cfg.posted_within_days ?? 7;
const g = cfg.gemini ?? {};

/** Page through one keyword + location search. Pushes valid jobs into `all`. */
async function runSearch(browser, gemini, keyword, location, all, c) {
  const seenIds = new Set();
  let total = null;
  for (let pageNo = 1; c.raw < maxJobs && all.length < maxTotal; pageNo++) {
    const url = buildSearchUrl(keyword, location, pageNo, expMin, jobAge);
    const text = await browser.getPageText(url);
    const page = await extractJobs(gemini, text, { keyword, location, url, log });
    c.invalid += page.invalid;
    c.rejected += page.rejected;
    total = page.total ?? total;

    if (!page.jobs.length) { log.info(`No jobs on page ${pageNo} - done`); break; }
    // A page full of jobs we already saw = past the last real page
    if (page.jobs.every((j) => seenIds.has(j.job_id))) { log.info(`Page ${pageNo} only repeats earlier jobs - done`); break; }

    for (const job of page.jobs.slice(0, maxJobs - c.raw)) {
      if (all.length >= maxTotal) break;
      seenIds.add(job.job_id);
      c.raw++;
      if (experienceMatches(job, expMin, expMax)) { c.valid++; all.push(job); } else c.expSkip++;
    }
    log.info(`Page ${pageNo}: ${page.jobs.length} jobs extracted by Gemini (total on site: ${total ?? '?'})`);
    if (total !== null && pageNo * RESULTS_PER_PAGE >= total) break;
  }
}

async function main() {
  log.info(`=== Run started: keywords=${JSON.stringify(keywords)} locations=${JSON.stringify(locations)} max=${maxJobs} exp=${expMin}-${expMax} age=${jobAge}d model=${g.model} ===`);
  const gemini = new Gemini({
    model: g.model ?? 'gemini-flash-latest',
    thinkingLevel: g.thinking_level,
    minSecondsBetweenCalls: g.min_seconds_between_calls ?? 4,
    maxRetries: cfg.max_retries ?? 3,
    log,
  });
  const browser = new Browser({
    headless: (cfg.headless ?? true) && !args.headful,
    delaySeconds: cfg.delay_seconds ?? [3, 7],
    maxRetries: cfg.max_retries ?? 3,
    log,
  });

  const all = [];
  const summary = [];
  const errors = [];
  let blocked = null;
  const started = Date.now();

  try {
    await browser.start();
    outer: for (const keyword of keywords) {
      for (const location of locations) {
        if (all.length >= maxTotal) break outer;   // overall cap reached: no more searches
        const c = { keyword, location, raw: 0, valid: 0, invalid: 0, rejected: 0, expSkip: 0 };
        summary.push(c);
        try {
          await runSearch(browser, gemini, keyword, location, all, c);
        } catch (err) {
          if (err instanceof BlockedError) throw err;
          errors.push(`${keyword} / ${location}: ${err.message}`);
          log.error(`Search failed: ${keyword} / ${location}: ${err.message}`);
          // Bad key / unknown model will fail every search: stop now
          if (err instanceof GeminiError && /HTTP 4(00|01|03|04)/.test(err.message)) break outer;
        }
      }
    }
  } catch (err) {
    if (err instanceof BlockedError) {
      blocked = err.message;
      log.error(`BLOCKED: ${blocked} - stopping and saving what we have`);
    } else {
      errors.push(`fatal: ${err.message}`);
      log.error(`Fatal error: ${err.stack}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const day = nowIST().slice(0, 10);
  const stats = save(OUTPUT_DIR, all, day, log);
  // Jobs from this run only (the web UI shows these after the button is clicked)
  fs.writeFileSync(path.join(OUTPUT_DIR, 'last_run.json'), JSON.stringify(all, null, 2), 'utf8');

  // ----------------------------------------------------------------- summary
  const pad = (s, n) => String(s).padStart(n);
  const lines = ['', '='.repeat(76), 'RUN SUMMARY', '='.repeat(76),
    `${'keyword / location'.padEnd(34)}${pad('raw', 6)}${pad('valid', 7)}${pad('invalid', 8)}${pad('rejected', 9)}${pad('exp-skip', 9)}`];
  for (const c of summary) {
    lines.push(`${`${c.keyword} / ${c.location}`.slice(0, 33).padEnd(34)}${pad(c.raw, 6)}${pad(c.valid, 7)}${pad(c.invalid, 8)}${pad(c.rejected, 9)}${pad(c.expSkip, 9)}`);
  }
  lines.push('-'.repeat(76),
    `Unique jobs this run : ${stats.thisRun}`,
    `New jobs             : ${stats.new}`,
    `Already known        : ${stats.updated + stats.unchanged} (updated ${stats.updated}, unchanged ${stats.unchanged})`,
    `Total in jobs.json   : ${stats.total}`,
    `Gemini               : ${gemini.calls} calls, ${gemini.tokens.toLocaleString()} tokens`,
    `Duration             : ${((Date.now() - started) / 60000).toFixed(1)} min`,
    `Errors               : ${errors.length}`,
    ...errors.map((e) => `  - ${e}`));
  if (blocked) lines.push(`!! Blocked by Naukri (captcha/access denied): ${blocked}`, '!! Partial results saved. Try again later or with --headful.');
  lines.push('='.repeat(76));
  log.info(lines.join('\n'));

  // ------------------------------------------------- Gemini daily summary (.md)
  if (g.daily_summary !== false && !args['no-summary'] && stats.thisRun > 0) {
    try {
      const report = await gemini.run('run_summary', {
        settings: YAML.stringify({ keywords, locations, experience: cfg.experience, posted_within_days: jobAge }),
        stats: lines.join('\n'),
        new_jobs: JSON.stringify(stats.newJobs.slice(0, 150).map(({ description_snippet, scraped_at, ...j }) => j)),
      });
      const file = path.join(OUTPUT_DIR, `summary_${day}.md`);
      fs.writeFileSync(file, report, 'utf8');
      log.info(`Gemini summary written to ${file}\n\n${report}`);
    } catch (err) {
      log.warn(`Could not create the Gemini summary: ${err.message}`);
    }
  }

  if (blocked) return 2;
  return errors.length || stats.thisRun === 0 ? 1 : 0;
}

process.exitCode = await main();
