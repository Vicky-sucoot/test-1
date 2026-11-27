#!/usr/bin/env node
// 以 Playwright 將 SVG 圖示轉為 PNG：node tools/make-icons.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // 使用環境內建或本機安裝的 Playwright
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'icons');
mkdirSync(out, { recursive: true });

// 深藍底、金色翻開的書本與勾選記號；safe 參數控制留白（maskable 需要較大安全區）
const svg = (safe) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d3a66"/><stop offset="1" stop-color="#13294b"/></linearGradient>
  <linearGradient id="au" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d7bf8a"/><stop offset="1" stop-color="#a88c55"/></linearGradient></defs>
  <rect width="512" height="512" fill="url(#g)"/>
  <g transform="translate(256 262) scale(${safe}) translate(-256 -262)">
    <path d="M96 168 Q176 136 250 168 L250 382 Q176 352 96 382 Z" fill="none" stroke="url(#au)" stroke-width="22" stroke-linejoin="round"/>
    <path d="M416 168 Q336 136 262 168 L262 382 Q336 352 416 382 Z" fill="url(#au)" stroke="url(#au)" stroke-width="22" stroke-linejoin="round"/>
    <path d="M292 262 L328 298 L392 220" fill="none" stroke="#13294b" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M128 214 H218 M128 258 H218 M128 302 H200" stroke="#d7bf8a" stroke-width="14" stroke-linecap="round"/>
  </g>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
async function render(name, size, safe) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${svg(safe).replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  const buf = await page.screenshot({ clip: { x: 0, y: 0, width: size, height: size } });
  writeFileSync(join(out, name), buf);
  console.log('icon', name);
}
await render('icon-192.png', 192, 1);
await render('icon-512.png', 512, 1);
await render('icon-maskable-512.png', 512, 0.78);
await render('apple-touch-icon.png', 180, 0.92);
await browser.close();
