// Gemini-based extraction: page text -> validated Job records.
// Gemini does the reading; plain code double-checks everything it returns.
import { JobSchema, PAGE_RESPONSE_SCHEMA } from './schema.js';

export const BASE_URL = 'https://www.naukri.com';
export const RESULTS_PER_PAGE = 20;

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Naukri's normal search URL. Page 1: /python-developer-jobs-in-bangalore, page N: ...-N */
export function buildSearchUrl(keyword, location, pageNo, experience, jobAge) {
  let p = `/${slugify(keyword)}-jobs-in-${slugify(location)}`;
  if (pageNo > 1) p += `-${pageNo}`;
  return `${BASE_URL}${p}?experience=${experience}&jobAge=${jobAge}`;
}

/** Current time as ISO string in Asia/Kolkata, e.g. 2026-12-05T14:38:07+05:30 */
export function nowIST() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 19) + '+05:30';
}

/** "2-5 Yrs" -> [2, 5]; unparseable -> null */
function expRange(text) {
  const n = (text ?? '').match(/\d+/g)?.map(Number);
  if (!n?.length) return null;
  return [n[0], n[1] ?? n[0]];
}

/** True if the job's experience range overlaps [min, max]. Unknown experience is kept. */
export function experienceMatches(job, min, max) {
  const r = expRange(job.experience);
  return !r || (r[0] <= max && r[1] >= min);
}

/**
 * Ask Gemini to extract the jobs from one page's text, then validate.
 * Returns { total, jobs: [Job], invalid: n, rejected: n }.
 */
export async function extractJobs(gemini, pageText, { keyword, location, url, log }) {
  const result = await gemini.run('extract_jobs',
    { keyword, location, page_url: url, page_text: pageText }, PAGE_RESPONSE_SCHEMA);

  const jobs = [];
  let invalid = 0;
  let rejected = 0;
  for (const raw of result.jobs ?? []) {
    // Anti-hallucination check: the job URL must really be on the page.
    if (!raw.job_url || !pageText.includes(raw.job_url)) {
      rejected++;
      log.warn(`Rejected job not found on page (Gemini may have invented it): ${raw.title} ${raw.job_url}`);
      continue;
    }
    // The job id is the number at the end of the URL; trust the URL over the model.
    const idFromUrl = raw.job_url.match(/-(\d{6,})$/)?.[1];
    const parsed = JobSchema.safeParse({
      ...raw,
      job_id: idFromUrl ?? raw.job_id,
      search_keyword: keyword,
      search_location: location,
      scraped_at: nowIST(),
    });
    if (parsed.success) jobs.push(parsed.data);
    else {
      invalid++;
      log.warn(`Skipping invalid record (job_id=${raw.job_id}): ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
  }
  return { total: result.total_jobs ?? null, jobs, invalid, rejected };
}
