#!/usr/bin/env node
// 將證基會官方題庫（使用者提供之 PDF 解析結果）與本站編寫解析合併為站內題庫 JSON
//   node tools/build-official.mjs
// 來源：bank-src/official/*-questions.json（tools/parse-sfi-pdf.py 解析 PDF 所得：題號、官方答案、題幹、選項）
//       bank-src/official/*.tsv（題號、章節代碼、編寫解析）
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lawRefs } from './law-refs.mjs';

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

// ── 信託業務專業測驗官方歷屆試題（台灣金融研訓院公布之第61–63期）──
// 來源：bank-src/official/trust/p<期>-questions.json（tools/parse-tabf-pdf.py 解析官方 PDF：題號、題幹、選項、官方答案）
//       bank-src/official/trust/p<期>-<law|practice>.tsv（題號、章節代碼、法規依據、編寫解析）
const TRUST_CH = {
  信: '信託法', 業: '信託業法', 細: '信託業法施行細則', 稅: '信託相關稅制', 規: '相關行政規章與函令',
  金: '金錢信託', 不: '不動產信託', 有: '有價證券信託', 證: '金融資產證券化', 保: '保管銀行業務', 他: '其他相關信託實務',
};
const TRUST_CHECKED = '2026-11-30';
// yi：同一份信託法規試卷亦為「信託法規乙科」該期試題（台灣金融研訓院同日舉辦，試題 PDF 與答案逐題相同）
const TRUST_PERIODS = [
  { period: '第61期', key: '61', phid: 430, pdf: '644262', yi: { period: '信託法規乙科 第43期', phid: 432, pdf: '644263' } },
  { period: '第62期', key: '62', phid: 457, pdf: '666078', yi: { period: '信託法規乙科 第44期', phid: 458, pdf: '666080' } },
  { period: '第63期', key: '63', phid: 463, pdf: '695007', yi: { period: '信託法規乙科 第45期', phid: 464, pdf: '695009' } },
];
const PARTS = [{ id: 'law', code: 'L', name: '信託法規', pdfNo: 1 }, { id: 'practice', code: 'P', name: '信託實務', pdfNo: 2 }];
const TRUST_DIR = join(root, 'bank-src/official/trust');

for (const p of TRUST_PERIODS) {
  const src = JSON.parse(readFileSync(join(TRUST_DIR, `p${p.key}-questions.json`), 'utf8'));
  const pageUrl = `https://www.tabf.org.tw/LicenseHistoryExam.aspx?PHID=${p.phid}`;
  const questions = [];
  for (const part of PARTS) {
    const exp = new Map();
    for (const line of readFileSync(join(TRUST_DIR, `p${p.key}-${part.id}.tsv`), 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [no, code, basis, text] = line.split('\t');
      if (!TRUST_CH[code]) throw new Error(`${p.period}${part.name} 第${no}題章節代碼不正確：${code}`);
      if (!text) throw new Error(`${p.period}${part.name} 第${no}題缺少解析`);
      exp.set(Number(no), { chapter: TRUST_CH[code], basis: basis === '-' ? '' : basis, text });
    }
    for (const q of src[part.id]) {
      const e = exp.get(q.no);
      if (!e) throw new Error(`${p.period}${part.name} 第${q.no}題缺少解析`);
      const accepted = q.answer.split('、').map((x) => Number(x) - 1);
      const item = {
        id: `TRU-P${p.key}-${part.code}-${String(q.no).padStart(2, '0')}`,
        subject: 'trust',
        part: part.id,
        chapter: e.chapter,
        sourceType: 'official_past',
        stem: q.stem,
        options: q.options,
        answer: accepted[0],
        explanation: e.text,
        explanationLabel: '編寫解析',
        official: {
          url: pageUrl,
          pdf: `https://service.tabf.org.tw/BEExam/Doc/ExamHistoryEdit/${p.pdf}-${part.pdfNo}.pdf`,
          answerPdf: `https://service.tabf.org.tw/BEExam/Doc/ExamHistoryEdit/${p.pdf}-3.pdf`,
          version: p.period,
          period: p.period,
          subjectPart: part.name,
          originalNo: String(q.no),
          officialAnswer: accepted[0],
        },
        status: 'active',
      };
      if (part.id === 'law' && p.yi) {
        item.official.alsoIn = [{
          period: p.yi.period, originalNo: String(q.no),
          url: `https://www.tabf.org.tw/LicenseHistoryExam.aspx?PHID=${p.yi.phid}`,
          pdf: `https://service.tabf.org.tw/BEExam/Doc/ExamHistoryEdit/${p.yi.pdf}-1.pdf`,
          answerPdf: `https://service.tabf.org.tw/BEExam/Doc/ExamHistoryEdit/${p.yi.pdf}-2.pdf`,
        }];
      }
      if (accepted.length > 1) {
        // 官方答案公布兩個選項皆給分（試題疑義更正）：兩者皆判為答對
        item.acceptAnswers = accepted;
        item.official.officialAnswerText = accepted.map((i) => `(${'ABCD'[i]})`).join('或');
      }
      if (e.basis) { item.legalBasis = lawRefs(e.basis); item.checkedDate = TRUST_CHECKED; }
      questions.push(item);
    }
  }
  const id = `trust-tabf${p.key}`;
  const bank = {
    format: 'fin-quiz-bank/v1',
    bank: {
      id, subject: 'trust', sourceType: 'official_past', title: `信託業務專業測驗 ${p.period} 歷屆試題`,
      version: p.period, period: p.period, sourceUrl: pageUrl, checkedDate: TRUST_CHECKED,
      note: '題目、選項與答案依台灣金融研訓院歷屆試題 PDF 收錄；詳解為本站編寫解析，正解以官方公布答案為準。',
    },
    questions,
  };
  writeFileSync(join(root, 'docs/data/banks', `${id}.json`), JSON.stringify(bank) + '\n');
  console.log(`${id}: ${questions.length} 題（多重給分 ${questions.filter((q) => q.acceptAnswers).length} 題）`);
}

// ── 考選部國家考試試題（人身保險科）：113年普通考試 人身保險代理人 四科測驗題 ──
// 來源：bank-src/official/life/moex113-<科目>-questions.json（tools/parse-moex-pdf.py 解析考選部試題、標準答案與更正答案 PDF）
//       bank-src/official/life/moex113-<科目>.tsv（題號、章節代碼、法規依據、編寫解析）；overrides.json（法規修訂或答案疑義）
const LIFE_CH = {
  風: ['practice', '風險管理與保險'], 意: ['practice', '人身保險的意義與功能'], 業: ['practice', '我國人身保險事業的基本認識'],
  構: ['practice', '人身保險的構造'], 種: ['practice', '人身保險的種類'], 投: ['practice', '投保實務與契約的選擇'], 行: ['practice', '壽險行銷活動'],
  契: ['law', '人身保險契約'], 條: ['law', '人身保險契約條款'], 稅: ['law', '人身保險與稅法'], 權: ['law', '保戶權益相關重要法律介紹'], 員: ['law', '保險業務員管理規則的認識'],
};
const MOEX_CHECKED = '2026-11-30';
const MOEX_YEARS = [
  { y: '113', code: '113050', ad: 2024 },
  { y: '114', code: '114050', ad: 2025 },
  { y: '115', code: '115050', ad: 2026 },
];
const MOEX_PAPERS = [
  { s: '0706', code: '1302', name: '保險法規概要' },
  { s: '0714', code: '2302', name: '保險學概要' },
  { s: '0718', code: '3302', name: '人身保險經營概要' },
  { s: '0724', code: '4302', name: '人身保險實務概要' },
];
const LIFE_DIR = join(root, 'bank-src/official/life');
const moexPage = (yr) => `https://wwwq.moex.gov.tw/exam/wFrmExamQandASearch.aspx?y=${yr.ad}&e=${yr.code}`;
const moexFile = (yr, t, s) => `https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=${t}&code=${yr.code}&c=302&s=${s}&q=1`;
const overrides = JSON.parse(readFileSync(join(LIFE_DIR, 'overrides.json'), 'utf8'));
for (const yr of MOEX_YEARS) {
  const period = `${yr.y}年 人身保險代理人普考`;
  const questions = [];
  for (const paper of MOEX_PAPERS) {
    const src = JSON.parse(readFileSync(join(LIFE_DIR, `moex${yr.y}-${paper.s}-questions.json`), 'utf8'));
    const exp = new Map();
    for (const line of readFileSync(join(LIFE_DIR, `moex${yr.y}-${paper.s}.tsv`), 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [no, code, basis, text] = line.split('\t');
      if (!LIFE_CH[code]) throw new Error(`${yr.y} ${paper.name} 第${no}題章節代碼不正確：${code}`);
      if (!text) throw new Error(`${yr.y} ${paper.name} 第${no}題缺少解析`);
      exp.set(Number(no), { part: LIFE_CH[code][0], chapter: LIFE_CH[code][1], basis: basis === '-' ? '' : basis, text });
    }
    for (const q of src.questions) {
      const e = exp.get(q.no);
      if (!e) throw new Error(`${yr.y} ${paper.name} 第${q.no}題缺少解析`);
      const accepted = q.answer.split('、').map((x) => 'ABCD'.indexOf(x));
      const item = {
        id: `LIF-M${yr.y}-${paper.code}-${String(q.no).padStart(2, '0')}`,
        subject: 'life', part: e.part, chapter: e.chapter, sourceType: 'official_past',
        stem: q.stem, options: q.options, answer: accepted[0],
        explanation: e.text, explanationLabel: '編寫解析',
        official: {
          url: moexPage(yr), pdf: moexFile(yr, 'Q', paper.s), answerPdf: moexFile(yr, src.correctionNote ? 'M' : 'S', paper.s),
          version: period, period, subjectPart: `${paper.name}（試題代號${paper.code}）`,
          originalNo: String(q.no), officialAnswer: accepted[0],
        },
        status: 'active',
      };
      if (accepted.length > 1) { item.acceptAnswers = accepted; item.official.officialAnswerText = accepted.map((i) => `(${'ABCD'[i]})`).join('或'); }
      if (e.basis) { item.legalBasis = lawRefs(e.basis); item.checkedDate = MOEX_CHECKED; }
      const ov = overrides[`${yr.y}-${paper.s}-${q.no}`];
      if (ov) {
        if (ov.currentRule) { item.currentRule = ov.currentRule; item.excludeFromMock = true; }
        if (ov.excludeFromMock) item.excludeFromMock = true;
        if (ov.reviewNote) item.reviewNote = ov.reviewNote;
      }
      questions.push(item);
    }
  }
  const id = `life-moex${yr.y}`;
  const bank = {
    format: 'fin-quiz-bank/v1',
    bank: {
      id, subject: 'life', sourceType: 'official_past', title: `考選部 ${yr.y}年普通考試 人身保險代理人 測驗題`,
      version: period, period, sourceUrl: moexPage(yr), checkedDate: MOEX_CHECKED,
      note: '考選部國家考試試題，題目、選項與答案依考選部公布之試題、標準答案及更正答案收錄（僅收測驗題，申論題見申論題頁）；詳解為本站編寫解析。此為人身保險代理人國家考試，題型與壽險公會業務員資格測驗不同，供延伸練習。',
    },
    questions,
  };
  writeFileSync(join(root, 'docs/data/banks', `${id}.json`), JSON.stringify(bank) + '\n');
  console.log(`${id}: ${questions.length} 題（多重給分 ${questions.filter((q) => q.acceptAnswers).length} 題、法規修訂 ${questions.filter((q) => q.currentRule).length} 題、排除模擬考 ${questions.filter((q) => q.excludeFromMock).length} 題）`);
}

// ── 申論題分析與解答：bank-src/essays/*.json → docs/data/essays.json（法規依據轉為全國法規資料庫連結）──
{
  const dir = join(root, 'bank-src/essays');
  const essays = [];
  const notes = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const src = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const e of src.essays) {
      if (src.note && !(notes[e.subject] || '').includes(src.note)) notes[e.subject] = [notes[e.subject], src.note].filter(Boolean).join(' ');
      for (const k of ['id', 'subject', 'period', 'paper', 'no', 'prompt', 'answer']) if (!e[k]) throw new Error(`${f} ${e.id || '?'} 缺少 ${k}`);
      if (!Array.isArray(e.analysis) || !e.analysis.length) throw new Error(`${f} ${e.id} 缺少出題分析`);
      essays.push({ sourceType: 'official_past', ...e, legalBasis: (e.legalBasis || []).length ? lawRefs(e.legalBasis.join('；')) : [], checkedDate: src.checkedDate, label: '編寫解答' });
    }
  }
  if (new Set(essays.map((e) => e.id)).size !== essays.length) throw new Error('申論題 ID 重複');
  writeFileSync(join(root, 'docs/data/essays.json'), JSON.stringify({ format: 'fin-quiz-essays/v1', notes, essays }) + '\n');
  console.log(`essays: ${essays.length} 題申論題`);
}
