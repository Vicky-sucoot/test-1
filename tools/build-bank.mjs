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

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKED_DATE = '2026-11-27';

// 法規名稱 → 全國法規資料庫 pcode（查核日 2026-11-27 下載條文核對）
const LAW_PCODE = {
  '信託法': 'I0020024',
  '信託業法施行細則': 'G0310028',
  '信託業法': 'G0310027',
  '保險法': 'G0390002',
  '保險業務員管理規則': 'G0390016',
  '金融消費者保護法': 'G0380226',
  '個人資料保護法': 'I0050021',
  '證券交易法': 'G0400001',
  '證券商負責人與業務人員管理規則': 'G0400020',
  '洗錢防制法': 'G0380131',
  '存款保險條例': 'G0380039',
  '銀行法': 'G0380001',
  '金融科技發展與創新實驗條例': 'G0380254',
  '所得稅法': 'G0340003',
  '遺產及贈與稅法': 'G0340072',
  '土地稅法': 'G0340096',
  '房屋稅條例': 'G0340102',
  '不動產證券化條例': 'G0380169',
  '金融資產證券化條例': 'G0380122',
  '所得基本稅額條例': 'G0340115',
  '納稅者權利保護法': 'G0340142',
  '信託業營運範圍受益權轉讓限制風險揭露及行銷訂約管理辦法': 'G0380204',
  '信託資金集合管理運用管理辦法': 'G0310034',
  '證券投資信託及顧問法': 'G0400121',
  '電子支付機構管理條例': 'G0380237',
  '保險業招攬及核保理賠辦法': 'G0390042',
  '投資型保險投資管理辦法': 'G0390048',
  '金融服務業確保金融商品或服務適合金融消費者辦法': 'G0380229',
  '銀行業辦理外匯業務管理辦法': 'G0450011',
};
const OTHER_SOURCES = {
  '人壽保險單示範條款': 'https://www.lia-roc.org.tw/',
};

const SUBJECTS = {
  ethics: { prefix: 'ETH', file: 'ethics.txt', title: '金融市場常識與職業道德 原創模擬題' },
  trust: { prefix: 'TRU', file: 'trust.txt', title: '信託業務專業測驗 原創模擬題' },
  life: { prefix: 'LIF', file: 'life.txt', title: '人身保險業務員 原創模擬題' },
};

function lawRefs(text) {
  return text.split('；').map((s) => s.trim()).filter(Boolean).map((t) => {
    const names = Object.keys(LAW_PCODE).sort((a, b) => b.length - a.length);
    const name = names.find((n) => t.startsWith(n));
    if (name) {
      const m = t.slice(name.length).match(/^第([\d-]+)條/);
      const url = `https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=${LAW_PCODE[name]}`;
      return { text: t, law: name, article: m ? m[1] : null, url };
    }
    const other = Object.keys(OTHER_SOURCES).find((n) => t.startsWith(n));
    return { text: t, law: other || t, article: null, url: other ? OTHER_SOURCES[other] : null };
  });
}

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
