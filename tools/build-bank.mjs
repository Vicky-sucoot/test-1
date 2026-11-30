#!/usr/bin/env node
// 將 bank-src/*.txt（人工撰寫格式）轉為 docs/data/banks/*.json。
// 用法：node tools/build-bank.mjs
//
// 原始檔格式：
//   @part <partId>                 切換練習區（科目內的 part）
//   #<編號> <章節> <題型>          新題開始，編號三位數，題型：基礎觀念/情境判斷/易混淆規定
//   KEEP                           （選用）選項有自然順序（如數字由小到大），不重新排列
//   Q 題幹
//   A/B/C/D 選項
//   ANS 正解字母
//   EXP 白話詳解（正解為何成立）
//   TRAP 最易誤選選項錯在哪裡
//   LAW 法規依據（多筆以「；」分隔，選用）
//   STATUS pending                 （選用）答案或來源待審
//   NOTE 待審說明                   （選用）
//
// 為避免正解集中在同一字母，未標 KEEP 的題目會依固定種子把正解換到分布最少的位置，
// 並同步更新詳解中提到的選項字母。結果可重現。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lawRefs } from './law-refs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKED_DATE = '2026-11-27';

const SUBJECTS = {
  ethics: { prefix: 'ETH', file: 'ethics.txt', title: '金融市場常識與職業道德 原創模擬題' },
  trust: { prefix: 'TRU', file: 'trust.txt', title: '信託業務專業測驗 原創模擬題' },
  life: { prefix: 'LIF', file: 'life.txt', title: '人身保險業務員 原創模擬題' },
};

function parse(subject, src) {
  const out = [];
  let part = null;
  let cur = null;
  const flush = () => { if (cur) out.push(cur); cur = null; };
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('# ')) continue;
    if (line.startsWith('@part ')) { flush(); part = line.slice(6).trim(); continue; }
    const head = line.match(/^#(\d{3}) (\S+) (\S+)$/);
    if (head) {
      flush();
      cur = { no: head[1], part, chapter: head[2], qtype: head[3], options: [], keep: false };
      continue;
    }
    if (!cur) throw new Error(`${subject}: 未在題目區塊內的內容：${line}`);
    if (line === 'KEEP') { cur.keep = true; continue; }
    const m = line.match(/^(Q|A|B|C|D|ANS|EXP|TRAP|LAW|STATUS|NOTE) (.*)$/);
    if (!m) throw new Error(`${subject} #${cur.no}: 無法解析：${line}`);
    const [, k, v] = m;
    if (k === 'Q') cur.stem = v;
    else if ('ABCD'.includes(k) && k.length === 1) cur.options['ABCD'.indexOf(k)] = v;
    else if (k === 'ANS') cur.answer = 'ABCD'.indexOf(v.trim());
    else if (k === 'EXP') cur.explanation = v;
    else if (k === 'TRAP') cur.trap = v;
    else if (k === 'LAW') cur.legalBasis = lawRefs(v);
    else if (k === 'STATUS') cur.status = v.trim();
    else if (k === 'NOTE') cur.reviewNote = v;
  }
  flush();
  return out;
}

// 固定種子亂數（mulberry32）
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function swapLetters(text, x, y) {
  if (!text || x === y) return text;
  const L = 'ABCD';
  return text.replace(/(?<![A-Za-z])([A-D])(?![A-Za-z])/g, (c) => {
    if (c === L[x]) return L[y];
    if (c === L[y]) return L[x];
    return c;
  });
}

function balance(questions, seed) {
  const r = rng(seed);
  const counts = [0, 0, 0, 0];
  for (const q of questions) if (q.keep) counts[q.answer]++;
  for (const q of questions) {
    if (q.keep) continue;
    const min = Math.min(...counts);
    const cands = [0, 1, 2, 3].filter((i) => counts[i] === min);
    const target = cands[Math.floor(r() * cands.length)];
    const from = q.answer;
    if (target !== from) {
      [q.options[from], q.options[target]] = [q.options[target], q.options[from]];
      q.explanation = swapLetters(q.explanation, from, target);
      q.trap = swapLetters(q.trap, from, target);
      q.answer = target;
    }
    counts[q.answer]++;
  }
  return counts;
}

mkdirSync(join(root, 'docs/data/banks'), { recursive: true });
let seed = 20261127;
for (const [subject, cfg] of Object.entries(SUBJECTS)) {
  const src = readFileSync(join(root, 'bank-src', cfg.file), 'utf8');
  const qs = parse(subject, src);
  const counts = balance(qs, seed++);
  const questions = qs.map((q) => {
    const o = {
      id: `${cfg.prefix}-O-${q.no}`,
      no: q.no,
      subject,
      part: q.part,
      chapter: q.chapter,
      qtype: q.qtype,
      sourceType: 'original',
      stem: q.stem,
      options: q.options,
      answer: q.answer,
      explanation: q.explanation,
      trap: q.trap,
      explanationLabel: '編寫解析',
      status: q.status || 'active',
    };
    if (q.legalBasis) { o.legalBasis = q.legalBasis; o.checkedDate = CHECKED_DATE; }
    if (q.reviewNote) o.reviewNote = q.reviewNote;
    return o;
  });
  const bank = {
    format: 'fin-quiz-bank/v1',
    bank: {
      id: `${subject}-original`,
      subject,
      sourceType: 'original',
      title: cfg.title,
      version: CHECKED_DATE,
      author: '金融證照刷題站編寫',
      license: '本站原創題目與解析，可於本站內自由練習使用。',
      checkedDate: CHECKED_DATE,
    },
    questions,
  };
  writeFileSync(join(root, 'docs/data/banks', `${subject}-original.json`), JSON.stringify(bank, null, 1) + '\n');
  console.log(`${subject}: ${questions.length} 題，正解分布 A/B/C/D = ${counts.join('/')}`);
}
