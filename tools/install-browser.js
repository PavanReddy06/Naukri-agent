// Installs Playwright's Chromium into ./.browsers (inside this project folder).
// Usage: npm run install-browser
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, '.browsers');
// --no-shell: skip the separate "headless shell" build; we use full Chromium (see src/browser.js)
execSync('npx playwright install chromium --no-shell', { stdio: 'inherit', cwd: root });
