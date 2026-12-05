# Naukri job agent (Node.js + Gemini)

Fetches Naukri job listings for your keywords and cities, and saves them as clean JSON.
**Gemini reads the pages and extracts the jobs**, so there are no CSS selectors or site-specific
scraping code to maintain.

```
config.yaml ──► run.js
                 │  for each keyword × location, page by page:
                 │    1. Playwright opens the normal Naukri search page        (src/browser.js)
                 │    2. the page is turned into plain text with links          (src/browser.js)
                 │    3. Gemini extracts the jobs as JSON                       (prompts/extract_jobs.md)
                 │    4. code checks each job: URL really on the page? valid?   (src/extractor.js, src/schema.js)
                 │    5. wait 3–7 s, next page
                 ▼
            dedupe + merge ──► output/jobs.json, output/jobs_<date>.json  (src/storage.js)
            Gemini report  ──► output/summary_<date>.md                   (prompts/run_summary.md)
```

## Setup (once)

1. Install **Node.js 20.12 or newer**.
2. In this folder:
   ```bash
   npm install
   npm run install-browser      # downloads Chromium into ./.browsers
   ```
3. Get a free Gemini API key at **https://aistudio.google.com**: choose "Get API key", then "Create API key".
4. Copy `.env.example` to `.env` and paste the key in:
   ```
   GEMINI_API_KEY=your-key-here
   ```
   `.env` is git-ignored. Never commit or share it.

## Run

```bash
npm start                       # everything in config.yaml (~25 min)
npm run test-run                # quick test: 1 keyword, 1 city, 20 jobs
node run.js --keyword "data analyst" --location pune --max-jobs 40
node run.js --headful           # watch the browser
node run.js --no-summary        # skip the Gemini daily report
npm run validate                # check output quality
```

**Output:**
- `output/jobs.json`: every job ever fetched, deduplicated by `job_id`. Each run merges into it: old jobs are kept, new ones added, changed ones updated.
- `output/jobs_YYYY-MM-DD.json`: the jobs fetched that day.
- `output/summary_YYYY-MM-DD.md`: Gemini's short report, with top picks and trends.
- `logs/run.log`: the full log with a summary table.

**Exit codes:** `0` OK, `1` errors or 0 jobs, `2` blocked by Naukri (partial results are saved).

## Configure

Edit `config.yaml`: keywords, locations, the experience range, jobs per search, freshness (days), browser delays, and the Gemini model and speed.
- `gemini.model`: any model your key can use. `gemini-flash-latest` always points to Google's current Flash model.
- `gemini.thinking_level`: `low` takes about 16–35 s per page; `high` is slower and more careful.
- `gemini.min_seconds_between_calls`: raise this if you see HTTP 429 rate-limit errors.

**Change what Gemini does by editing the prompts, not the code:**
- `prompts/extract_jobs.md`: how to read a results page and which fields to extract.
- `prompts/run_summary.md`: what the daily report contains.

## Cost and limits
- **Gemini calls per run:** one per results page (20 jobs) plus one for the summary. The default config uses about 40 calls and about 400k tokens. This fits in the free tier, but Google changes free-tier limits, so check AI Studio.
- **Free-tier data use:** on the free tier, Google may use your prompts to improve its products. Only public job pages are sent.
- **Fields that depend on the page:** the description is the short text shown on the results page, and salary is null when the employer hides it. The fields come from what's visible.
- **Hallucination check:** any job whose URL isn't actually on the page is rejected, and counted in the `rejected` column.

## Schedule daily

**Windows (Task Scheduler):**
```powershell
$dir = "C:\path\to\naukri-agent-node"   # change to where you cloned this repo
schtasks /Create /TN "NaukriGeminiAgent" /SC DAILY /ST 09:00 /TR "`"$((Get-Command node).Source)`" `"$dir\run.js`""
```
**Linux/Mac (cron):** `crontab -e`, then add:
```
0 9 * * * cd /path/to/naukri-agent-node && node run.js >> logs/cron.log 2>&1
```

## Files
```
config.yaml            your settings
.env                   GEMINI_API_KEY (secret, git-ignored)
run.js                 entry point and orchestration
prompts/*.md           all instructions for Gemini
src/browser.js         Playwright: open page → plain text, block detection, retries
src/gemini.js          Gemini REST client: loads .md prompts, JSON output, rate-limit retries
src/extractor.js       page text → Gemini → validated jobs, plus search URLs and experience filter
src/schema.js          Zod Job schema and the JSON schema Gemini must follow
src/storage.js         dedupe, merge, write JSON
src/logger.js          console and logs/run.log
tools/validate.js      output quality check
tools/install-browser.js  installs Chromium into .browsers/
CLAUDE.md              instructions for Claude Code ("run the agent")
```

Please scrape responsibly: keep the delays and keep volumes modest. Naukri's terms of use don't allow automated scraping.
