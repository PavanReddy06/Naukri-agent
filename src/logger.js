// Tiny logger: writes to the console and appends to logs/run.log.
import fs from 'node:fs';
import path from 'node:path';

export function createLogger(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (level, msg) => {
    const line = `${new Date().toISOString()} ${level.padEnd(5)} ${msg}`;
    (level === 'ERROR' ? console.error : console.log)(line);
    fs.appendFileSync(file, line + '\n', 'utf8');
  };
  return {
    info: (m) => write('INFO', m),
    warn: (m) => write('WARN', m),
    error: (m) => write('ERROR', m),
  };
}
