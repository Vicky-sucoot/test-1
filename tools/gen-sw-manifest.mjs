#!/usr/bin/env node
// 掃描 docs/ 產生 Service Worker 預先快取清單與版本雜湊（檔案內容有變動即會觸發 App 更新提示）
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const SKIP = new Set(['sw.js', '.nojekyll', 'CNAME', '404.html']);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return walk(p);
    const rel = relative(root, p).split('\\').join('/');
    return SKIP.has(rel) || n.startsWith('.') ? [] : [rel];
  });
}
const files = walk(root).sort();
const h = createHash('sha256');
for (const f of files) { h.update(f); h.update(readFileSync(join(root, f))); }
const version = h.digest('hex').slice(0, 12);
const list = ['./', ...files];
const swPath = join(root, 'sw.js');
const sw = readFileSync(swPath, 'utf8');
const block = `// <precache> 由 tools/gen-sw-manifest.mjs 產生，請勿手改\nconst VERSION = '${version}';\nconst PRECACHE = ${JSON.stringify(list, null, 2)};\n// </precache>`;
const out = sw.replace(/\/\/ <precache>[\s\S]*?\/\/ <\/precache>/, block);
writeFileSync(swPath, out);
console.log(`sw.js 已更新：版本 ${version}，預先快取 ${list.length} 個項目`);
