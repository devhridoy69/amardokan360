// Copies the approved single-file demo UI into the frontend, injecting the
// API client layer. Source order: repo-root index.html (when pushed),
// then the sibling workspace demo folder.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(here, '..', '..', 'index.html'),
  join(here, '..', '..', '..', 'amardokan360', 'index.html'),
];
const src = candidates.find((p) => existsSync(p) && readFileSync(p, 'utf8').includes('AmarDokan360'));
if (!src) { console.error('Demo index.html not found in:', candidates); process.exit(1); }
let html = readFileSync(src, 'utf8');
// Allow the configured API host in CSP (same-origin still works).
html = html.replace("connect-src 'self'", "connect-src 'self' https: http:");
const v = createHash('sha1').update(html).digest('hex').slice(0, 10);
const inject = '<script src="/config.js?v=' + v + '"></script>\n<script src="/api-client.js?v=' + v + '"></script>\n</body>';
if (!html.includes('api-client.js')) html = html.replace('</body>', inject);
const out = join(here, '..', 'public', 'app.html');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log('Synced demo UI ->', out, '(' + html.length + ' bytes) from', src);
