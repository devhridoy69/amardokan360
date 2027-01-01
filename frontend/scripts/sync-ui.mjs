// Copies the approved single-file UI into the frontend, injecting the
// API client layer. Source order: repo-root index.html (when pushed),
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(here, '..', '..', 'index.html'),
  ];
const src = candidates.find((p) => existsSync(p) && readFileSync(p, 'utf8').includes('AmarDokan360'));
if (!src) { console.error('index.html not found in:', candidates); process.exit(1); }
let html = readFileSync(src, 'utf8');
// Allow the configured API host in CSP (same-origin still works).
html = html.replace("connect-src 'self'", "connect-src 'self' https: http:");
const v = createHash('sha1').update(html).digest('hex').slice(0, 10);
const inject = '<script src="/config.js?v=' + v + '"></script>\n<script src="/api-client.js?v=' + v + '"></script>\n</body>';
const hasConfig=/<script[^>]+src="\/config\.js/.test(html);
const hasApi=/<script[^>]+src="\/api-client\.js/.test(html);
if (!hasConfig && !hasApi) html = html.replace('</body>', inject);
else if (!hasConfig) html = html.replace(/<script[^>]+src="\/api-client\.js[^>]*><\/script>/, '<script src="/config.js?v=' + v + '"></script>\n$&');
else if (!hasApi) html = html.replace('</body>', '<script src="/api-client.js?v=' + v + '"></script>\n</body>');
const out = join(here, '..', 'public', 'app.html');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log('Synced UI ->', out, '(' + html.length + ' bytes) from', src);
