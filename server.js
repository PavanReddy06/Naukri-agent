// Small local web server for the "Start agent" button.
//   npm run ui   ->  open http://127.0.0.1:4321
// Clicking the button runs the agent once (run.js) with a 10-job total cap,
// streams its progress, then shows the jobs it fetched.
// Uses only Node built-ins. Listens on 127.0.0.1, so only this computer can reach it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4321);   // 3000 is often taken by other dev apps
const JOBS_PER_CLICK = 10;      // keep Gemini usage low: 10 jobs = 1 Gemini call

// State of the current / last run (only one run at a time)
const state = { running: false, exitCode: null, startedAt: null, finishedAt: null, log: [] };

function startRun() {
  Object.assign(state, { running: true, exitCode: null, startedAt: new Date().toISOString(), finishedAt: null, log: [] });
  // --no-summary: skip the extra Gemini call for the daily report
  const child = spawn(process.execPath,
    [path.join(ROOT, 'run.js'), '--max-total', String(JOBS_PER_CLICK), '--no-summary'],
    { cwd: ROOT });
  const onData = (buf) => {
    for (const line of buf.toString().split(/\r?\n/)) {
      if (line.trim()) state.log.push(line.replace(/^\S+Z /, ''));   // drop the timestamp
    }
    state.log = state.log.slice(-200);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('close', (code) => Object.assign(state, { running: false, exitCode: code, finishedAt: new Date().toISOString() }));
}

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'output', file), 'utf8')); } catch { return []; }
};

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'), 'text/html');
  }
  if (req.method === 'POST' && url.pathname === '/api/run') {
    if (state.running) return send(res, 409, { error: 'The agent is already running' });
    startRun();
    return send(res, 202, { started: true, jobs: JOBS_PER_CLICK });
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return send(res, 200, { ...state, jobsPerClick: JOBS_PER_CLICK });
  }
  if (req.method === 'GET' && url.pathname === '/api/jobs') {
    return send(res, 200, { lastRun: readJson('last_run.json'), totalSaved: readJson('jobs.json').length });
  }
  send(res, 404, { error: 'Not found' });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Naukri agent UI: http://127.0.0.1:${PORT}  (Ctrl+C to stop)`);
});
