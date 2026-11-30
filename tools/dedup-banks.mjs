#!/usr/bin/env node
// 站內題庫去重：在 build-bank、build-official 產生題庫後執行。
// 同一科目內，題目與先前出現的題目重複（schema.js 的 isDuplicateQuestion）即自動刪除，
// 保留先出現者並在其 duplicates 欄位記錄被刪除題的出處；被刪除題列在 bank.dedupRemoved。
// 保留順序：官方歷屆試題 → 官方公開題庫 → 原創模擬題（catalog.banks 內依登錄順序），
// 原創題若與官方題重複不自動刪除，改為驗證錯誤，請改寫原創題以維持題數。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDuplicateQuestion, questionKey, normText } from '../docs/js/schema.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(join(root, 'docs/data/catalog.json'), 'utf8'));
const RANK = { official_past: 0, official_bank: 1, original: 2 };
const banks = catalog.banks
  .map((b, i) => ({ ...b, i, data: JSON.parse(readFileSync(join(root, 'docs', b.file), 'utf8')) }))
  .sort((a, b) => (RANK[a.sourceType] - RANK[b.sourceType]) || (a.i - b.i));

const label = (bank, q) => (q.official ? `${bank.data.bank.period || bank.data.bank.version || bank.data.bank.title} ${q.official.subjectPart ? q.official.subjectPart + ' ' : ''}第${q.official.originalNo}題` : `原創 ${q.no}`);
const kept = []; // { q, bank }
const byKey = new Map();
const byAns = new Map(); // 近似重複須正解相同：依「科目＋正解內容」分桶加速比對
const ansKey = (q) => `${q.subject}|${normText(q.options?.[q.answer])}`;
let removed = 0;
const removedLog = [];
const originalDup = [];
for (const bank of banks) {
  const out = [];
  // 保留建置時已併入他卷的記錄（如考選部類科間共用題），本步驟只追加新刪除的題目
  const prior = (bank.data.bank.dedupRemoved || []).filter((r) => !bank.data.questions.some((q) => q.id === r.id));
  bank.data.bank.dedupRemoved = prior;
  for (const q of bank.data.questions) {
    let hit = byKey.get(questionKey(q));
    if (!hit) hit = (byAns.get(ansKey(q)) || []).find((k) => isDuplicateQuestion(k.q, q));
    if (hit) {
      if (q.sourceType === 'original') { originalDup.push(`${q.id} ↔ ${hit.q.id}`); out.push(q); continue; }
      hit.q.duplicates = [...(hit.q.duplicates || []), { id: q.id, source: label(bank, q) }];
      bank.data.bank.dedupRemoved.push({ id: q.id, originalNo: q.official?.originalNo, subjectPart: q.official?.subjectPart || null, keptId: hit.q.id, keptSource: label(hit.bank, hit.q) });
      removed++; removedLog.push(`${q.id}（同 ${hit.q.id}）`);
      continue;
    }
    const entry = { q, bank };
    kept.push(entry); byKey.set(questionKey(q), entry);
    (byAns.get(ansKey(q)) || byAns.set(ansKey(q), []).get(ansKey(q))).push(entry);
    out.push(q);
  }
  bank.data.questions = out;
  if (!bank.data.bank.dedupRemoved.length) delete bank.data.bank.dedupRemoved;
}
for (const bank of banks) writeFileSync(join(root, 'docs', bank.file), JSON.stringify(bank.data) + '\n');
console.log(`去重：刪除 ${removed} 題重複題${removed ? '：' + removedLog.join('、') : ''}`);
if (originalDup.length) { console.error(`✗ 原創題與既有題目重複，請改寫：${originalDup.join('、')}`); process.exit(1); }
