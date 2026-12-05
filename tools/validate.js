// Check output/jobs.json quality. Exit 0 = pass, 1 = fail.
// Pass: at least 1 job, job_id/title/company/job_url filled in >= 90% of records, no duplicates.
// Usage: npm run validate   (or: node tools/validate.js [path-to-json])
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED = ['job_id', 'title', 'company', 'job_url'];
const OTHER = ['experience', 'salary', 'location', 'skills', 'posted', 'description_snippet', 'company_rating', 'scraped_at'];
const THRESHOLD = 0.9;

const file = process.argv[2] ?? path.join(ROOT, 'output', 'jobs.json');
if (!fs.existsSync(file)) { console.log(`FAIL: ${file} does not exist`); process.exit(1); }
const jobs = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log(`${path.basename(file)}: ${jobs.length} jobs`);
if (!jobs.length) { console.log('FAIL: 0 jobs'); process.exit(1); }

const filled = (v) => !(v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length));
let ok = true;
for (const f of [...REQUIRED, ...OTHER]) {
  const rate = jobs.filter((j) => filled(j[f])).length / jobs.length;
  let flag = '';
  if (REQUIRED.includes(f)) { flag = rate >= THRESHOLD ? 'OK' : 'FAIL'; ok &&= rate >= THRESHOLD; }
  console.log(`  ${f.padEnd(20)} ${(rate * 100).toFixed(1).padStart(5)}%  ${flag}`);
}
const dupes = jobs.length - new Set(jobs.map((j) => j.job_id)).size;
if (dupes) { console.log(`FAIL: ${dupes} duplicate job_id values`); ok = false; }
console.log('RESULT:', ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
