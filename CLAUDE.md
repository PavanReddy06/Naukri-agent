# Naukri job agent (Node + Gemini): instructions for Claude Code

Node.js project. Playwright only opens Naukri pages and turns them into plain text;
**Gemini extracts the jobs** from that text using `prompts/extract_jobs.md`; plain code
validates (Zod), dedupes and saves to `output/jobs.json`. Gemini also writes a daily
report (`prompts/run_summary.md` → `output/summary_<date>.md`).

## When the user says "run the agent"
1. Check `.env` has `GEMINI_API_KEY=` filled in (don't print the key).
2. Run `node run.js` from this folder (~25 min for the full config; run in background).
   Exit codes: `0` ok · `1` errors or 0 jobs · `2` blocked by Naukri.
3. Read the RUN SUMMARY at the end of `logs/run.log`, and run `node tools/validate.js`.
   Pass = jobs > 0, `job_id/title/company/job_url` ≥ 90% filled, no duplicate ids.
   Also look at 2–3 records, and check the `rejected` column (jobs Gemini returned whose
   URL isn't on the page). A non-zero value means Gemini is hallucinating; fix the prompt.
4. If it fails, diagnose by the error in the log:
   | Symptom | Likely cause | Fix |
   |---|---|---|
   | `HTTP 400/401/403 ... API key` | key invalid/expired | ask the user for a new key in `.env` |
   | `HTTP 404 ... model` | model retired | pick a current model (list: `GET /v1beta/models`) and set `gemini.model` in config.yaml |
   | `HTTP 429` repeated | free-tier quota used up | wait / raise `min_seconds_between_calls` / tell user |
   | 0 jobs, no errors | page text changed shape | dump page text (see `src/browser.js` `pageToText`), adjust `prompts/extract_jobs.md` |
   | many `invalid` / wrong fields | prompt no longer matches page | update the "What a job posting looks like" section of the prompt |
   | exit 2 / "Access Denied" | Naukri blocking | don't loop; report. Maybe try `--headful` once |
   Test fixes small first: `node run.js --keyword "python developer" --location bangalore --max-jobs 20 --no-summary`.
   At most 3 fix attempts, then report.
5. Report: jobs per search, new jobs, total, Gemini calls/tokens, errors, fixes made.

## Rules
- Prefer fixing **prompts** (`prompts/*.md`) over code; the code has no site-specific selectors.
- Never put the API key in code, logs or chat. It lives only in `.env` (git-ignored).
- Keep the polite browser delays (3–7 s) and one browser, no parallel requests.
- Ask the user before touching anything outside this folder.
- The Python version in `../naukri-agent` is a separate, working backup; don't modify it from here.
