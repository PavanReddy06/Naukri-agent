// Dedupe, merge with the existing jobs.json, and write output files.
import fs from 'node:fs';
import path from 'node:path';

// Fields that change on every scrape and should not count as "updated"
const VOLATILE = new Set(['scraped_at', 'posted', 'search_keyword', 'search_location']);

export function loadExisting(file, log) {
  if (!fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    // Never silently destroy history: keep the bad file as a backup
    const backup = file.replace(/\.json$/, '.corrupt.json');
    fs.renameSync(file, backup);
    log.error(`${file} is not valid JSON (${err.message}); moved to ${backup}`);
    return [];
  }
}

/** Keep the first occurrence of each job_id. */
export function dedupe(jobs) {
  const seen = new Map();
  for (const j of jobs) if (!seen.has(j.job_id)) seen.set(j.job_id, j);
  return [...seen.values()];
}

const stable = (job) => JSON.stringify(Object.keys(job).sort().filter((k) => !VOLATILE.has(k)).map((k) => [k, job[k]]));

/** Merge new jobs into existing ones by job_id: keep old, add new, replace changed. */
export function merge(existing, fresh) {
  const byId = new Map(existing.filter((j) => j.job_id).map((j) => [String(j.job_id), j]));
  const stats = { new: 0, updated: 0, unchanged: 0 };
  const newJobs = [];
  for (const job of fresh) {
    const old = byId.get(job.job_id);
    if (!old) { stats.new++; newJobs.push(job); }
    else if (stable(old) !== stable(job)) stats.updated++;
    else stats.unchanged++;
    byId.set(job.job_id, job); // newest version wins
  }
  const merged = [...byId.values()].sort((a, b) => (b.scraped_at ?? '').localeCompare(a.scraped_at ?? ''));
  return { merged, stats, newJobs };
}

export function writeJson(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmp, file); // replace in one step so a crash never leaves half a file
}

/** Merge into output/jobs.json and output/jobs_<date>.json. */
export function save(outputDir, freshJobs, day, log) {
  const mainFile = path.join(outputDir, 'jobs.json');
  const fresh = dedupe(freshJobs);
  const { merged, stats, newJobs } = merge(loadExisting(mainFile, log), fresh);
  writeJson(mainFile, merged);
  // Daily file: everything fetched that day (merged, so several runs a day add up)
  const dailyFile = path.join(outputDir, `jobs_${day}.json`);
  writeJson(dailyFile, merge(loadExisting(dailyFile, log), fresh).merged);
  return { ...stats, total: merged.length, thisRun: fresh.length, newJobs };
}
