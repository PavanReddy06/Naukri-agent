// Job schema (Zod) + the JSON Schema Gemini must follow when extracting a page.
import { z } from 'zod';

const blankToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optText = z.preprocess(blankToNull, z.string().trim().nullable().default(null));
const textList = z.preprocess((v) => v ?? [],
  z.array(z.string()).transform((a) => a.map((s) => s.trim()).filter(Boolean)));

/** One job record, as saved in output/jobs.json. Missing values are null. */
export const JobSchema = z.object({
  job_id: z.coerce.string().trim().regex(/^\d{6,}$/, 'job_id must be the numeric Naukri id'),
  title: z.string().trim().min(1),
  company: optText,
  experience: optText,
  salary: optText,
  location: textList,
  skills: textList,
  posted: optText,
  description_snippet: optText.transform((s) => (s ? s.slice(0, 300) : s)),
  job_url: z.preprocess(blankToNull, z.string().url().nullable().default(null)),
  company_rating: z.preprocess((v) => (v === '' || v === 0 || v === '0' ? null : v),
    z.coerce.number().min(0).max(5).nullable().default(null)),
  search_keyword: z.string(),
  search_location: z.string(),
  scraped_at: z.string(),
});

// What Gemini returns for one page (passed to the API as responseJsonSchema).
const nullable = (type) => ({ type: [type, 'null'] });
export const PAGE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    total_jobs: nullable('integer'),
    jobs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          title: { type: 'string' },
          company: nullable('string'),
          experience: nullable('string'),
          salary: nullable('string'),
          location: { type: 'array', items: { type: 'string' } },
          skills: { type: 'array', items: { type: 'string' } },
          posted: nullable('string'),
          description_snippet: nullable('string'),
          job_url: { type: 'string' },
          company_rating: nullable('number'),
        },
        required: ['job_id', 'title', 'company', 'experience', 'salary', 'location',
          'skills', 'posted', 'description_snippet', 'job_url', 'company_rating'],
      },
    },
  },
  required: ['total_jobs', 'jobs'],
};
