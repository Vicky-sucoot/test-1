#!/usr/bin/env node
// 將證基會官方題庫（使用者提供之 PDF 解析結果）與本站編寫解析合併為站內題庫 JSON
//   node tools/build-official.mjs
// 來源：bank-src/official/*-questions.json（tools/parse-sfi-pdf.py 解析 PDF 所得：題號、官方答案、題幹、選項）
//       bank-src/official/*.tsv（題號、章節代碼、編寫解析）
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SFI_URL = 'https://webline.sfi.org.tw/T/ethics/download.asp';
const CHECKED = '2026-11-27';
const CH = {
  體: '金融體系', 證: '證券期貨市場', 銀: '銀行實務', 信: '信託實務', 貨: '貨幣市場實務', 保: '保險實務', 科: '金融科技', 普: '普惠金融', 詐: '金融詐騙', E: 'ESG',
  招: '業務推廣與招攬', 受: '受託執行業務', 告: '告知義務與通知', 誠: '誠實信用原則', 利: '有關利益衝突', 密: '保密原則', 法: '遵守法律規範與自律',
};
const BANKS = [
  {
    id: 'ethics-sfi116-market', file: 'sfi116-market', prefix: 'SFI116-M', part: 'market',
    title: '證基會題庫 Part I 金融市場常識（116年1月1日起適用更新版）',
    version: '116年1月1日起適用更新版', effectiveFrom: '2027-01-01', effectiveTo: null,
  },
  {
    id: 'ethics-sfi113-ethics', file: 'sfi113-ethics', prefix: 'SFI113-E', part: 'ethics',
    title: '證基會題庫 Part II 職業道德（113年版檔案）',
    version: '113年版題庫檔案（職業道德）', effectiveFrom: null, effectiveTo: null,
  },
];

for (const b of BANKS) {
  const qs = JSON.parse(readFileSync(join(root, 'bank-src/official', `${b.file}-questions.json`), 'utf8'));
  const exp = new Map();
  for (const line of readFileSync(join(root, 'bank-src/official', `${b.file}.tsv`), 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [no, code, text] = line.split('\t');
    if (!CH[code]) throw new Error(`${b.file} 第${no}題章節代碼不正確：${code}`);
    exp.set(Number(no), { chapter: CH[code], text });
  }
  const missing = qs.filter((q) => !exp.has(q.no)).map((q) => q.no);
  if (missing.length) throw new Error(`${b.file} 缺少解析：${missing.join(',')}`);
  const questions = qs.map((q) => ({
    id: `${b.prefix}-${String(q.no).padStart(3, '0')}`,
    subject: 'ethics',
    part: b.part,
    chapter: exp.get(q.no).chapter,
    sourceType: 'official_bank',
    stem: q.stem,
    options: q.options,
    answer: q.ans - 1,
    explanation: exp.get(q.no).text,
    explanationLabel: '編寫解析',
    official: { url: SFI_URL, version: b.version, originalNo: String(q.no), officialAnswer: q.ans - 1 },
    status: 'active',
  }));
  const bank = {
    format: 'fin-quiz-bank/v1',
    bank: {
      id: b.id, subject: 'ethics', sourceType: 'official_bank', title: b.title, version: b.version,
      effectiveFrom: b.effectiveFrom, effectiveTo: b.effectiveTo, sourceUrl: SFI_URL, checkedDate: CHECKED,
      note: '題目、選項與答案依使用者提供之證基會題庫 PDF 收錄；詳解為本站編寫解析，正解以官方答案為準。',
    },
    questions,
  };
  writeFileSync(join(root, 'docs/data/banks', `${b.id}.json`), JSON.stringify(bank) + '\n');
  console.log(`${b.id}: ${questions.length} 題`);
}
