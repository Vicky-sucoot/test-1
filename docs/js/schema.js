// 題庫格式驗證（瀏覽器匯入與 Node 驗證指令共用，無 DOM 相依）
export const SOURCE_TYPES = {
  official_bank: '官方公開題庫',
  official_past: '官方歷屆試題',
  original: '原創模擬題',
};
export const QTYPES = ['基礎觀念', '情境判斷', '易混淆規定'];
export const LETTERS = 'ABCD';

function nonEmpty(s) { return typeof s === 'string' && s.trim().length > 0; }

/** 將匯入的答案（"B"、1、"2"）統一為 0 起算索引；無法判斷回傳 -1 */
export function normalizeAnswer(a, optionCount) {
  if (typeof a === 'number' && Number.isInteger(a)) return a >= 0 && a < optionCount ? a : -1;
  if (typeof a === 'string') {
    const t = a.trim().toUpperCase().replace(/[（）()]/g, '');
    const full = 'ＡＢＣＤ'.indexOf(t);
    if (full >= 0) return full < optionCount ? full : -1;
    if (/^[A-H]$/.test(t)) { const i = t.charCodeAt(0) - 65; return i < optionCount ? i : -1; }
    if (/^\d+$/.test(t)) { const i = Number(t) - 1; return i >= 0 && i < optionCount ? i : -1; }
  }
  return -1;
}

/**
 * 驗證單題。回傳 { errors:[], warnings:[] }
 * ctx: { subject（科目設定，可省略）, requireOfficialMeta }
 */
export function validateQuestion(q, ctx = {}) {
  const errors = [];
  const warnings = [];
  const id = q && q.id ? q.id : '(無ID)';
  const e = (m) => errors.push(`${id}：${m}`);
  const w = (m) => warnings.push(`${id}：${m}`);
  if (!q || typeof q !== 'object') return { errors: ['題目不是物件'], warnings };
  if (!nonEmpty(q.id)) e('缺少固定 ID');
  if (!nonEmpty(q.subject)) e('缺少科目');
  if (!nonEmpty(q.chapter)) e('缺少章節');
  if (!nonEmpty(q.stem)) e('缺少題幹');
  if (!Array.isArray(q.options) || q.options.length < 2) e('選項不足（至少2個）');
  else {
    q.options.forEach((o, i) => { if (!nonEmpty(o)) e(`選項 ${LETTERS[i] || i + 1} 為空`); });
    const set = new Set(q.options.map((o) => String(o).trim()));
    if (set.size !== q.options.length) e('選項內容重複');
    if (q.sourceType === 'original' && q.options.length !== 4) e('原創題應為4個選項');
  }
  if (!Number.isInteger(q.answer) || !Array.isArray(q.options) || q.answer < 0 || q.answer >= q.options.length) e('正解未對應任何選項');
  if (q.acceptAnswers !== undefined) {
    const ok = Array.isArray(q.acceptAnswers) && q.acceptAnswers.length > 1 && q.acceptAnswers.every((a) => Number.isInteger(a) && a >= 0 && a < (q.options || []).length) && q.acceptAnswers.includes(q.answer);
    if (!ok) e('acceptAnswers（多重給分）應為包含正解的選項索引陣列');
  }
  if (!SOURCE_TYPES[q.sourceType]) e(`來源類型不正確：${q.sourceType}`);
  if (ctx.subject) {
    if (q.subject !== ctx.subject.id) e(`科目不符：${q.subject}`);
    const part = ctx.subject.parts.find((p) => p.id === q.part);
    if (!part) e(`練習區（part）不正確：${q.part}`);
    else if (!part.chapters.includes(q.chapter)) {
      if (q.sourceType === 'original') e(`章節不在科目章節清單：${q.chapter}`);
      else w(`章節不在本站章節清單（仍可練習）：${q.chapter}`);
    }
  }
  if (q.sourceType === 'original') {
    if (!nonEmpty(q.explanation)) e('缺少白話詳解');
    if (!nonEmpty(q.trap)) e('缺少易誤選選項說明');
    if (q.explanationLabel !== '編寫解析') e('原創題詳解應標示「編寫解析」');
    if (!QTYPES.includes(q.qtype)) e(`題型應為 ${QTYPES.join('／')}`);
    if (!/^\d{3}$/.test(q.no || '')) e('原創題編號應為三位數');
  } else {
    const off = q.official || {};
    if (!nonEmpty(off.url)) e('官方題缺少官方網址');
    if (!nonEmpty(off.version) && !nonEmpty(off.period)) e('官方題缺少期別或版本');
    if (!nonEmpty(String(off.originalNo ?? ''))) e('官方題缺少原題號');
    if (!nonEmpty(q.explanation)) w('官方題沒有詳解（可練習，但只顯示正解）');
    else if (q.explanationLabel && q.explanationLabel !== '編寫解析' && q.explanationLabel !== '官方解答') w('詳解標示不是「編寫解析」或「官方解答」');
  }
  if (Array.isArray(q.legalBasis) && q.legalBasis.length) {
    if (!nonEmpty(q.checkedDate)) e('涉及法規的題目缺少查核日期');
    q.legalBasis.forEach((b, i) => { if (!b || !nonEmpty(b.text)) e(`法規依據第${i + 1}筆缺少文字`); });
  }
  if (q.currentRule) {
    const c = q.currentRule;
    if (!nonEmpty(c.note)) e('現行規定說明缺少內容');
    if (!nonEmpty(c.basis)) e('現行規定說明缺少官方依據');
    if (!nonEmpty(c.checkedDate)) e('現行規定說明缺少查核日期');
  }
  if (q.status && !['active', 'pending'].includes(q.status)) e(`狀態不正確：${q.status}`);
  if (q.status === 'pending' && !nonEmpty(q.reviewNote)) w('待審題目建議填寫待審原因 reviewNote');
  return { errors, warnings };
}

function bigrams(s) {
  const t = String(s).replace(/[\s，。、「」？！：；（）()]/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}
export function similarity(a, b) {
  const A = bigrams(a); const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** 找出題幹高度相似的題目對（避免只換人名數字的重複題） */
export function findNearDuplicates(questions, threshold = 0.6) {
  const pairs = [];
  for (let i = 0; i < questions.length; i++) {
    for (let j = i + 1; j < questions.length; j++) {
      const s = similarity(questions[i].stem, questions[j].stem);
      if (s >= threshold) pairs.push({ a: questions[i].id, b: questions[j].id, score: Math.round(s * 100) / 100 });
    }
  }
  return pairs;
}

/**
 * 把匯入資料（JSON 物件）正規化為站內題目格式。
 * 支援：{ bank:{...}, questions:[...] }，答案可為字母或 1 起算數字。
 */
// ---------- 重複題判定（建置去重與匯入去重共用） ----------
/** 正規化：全半形統一、去除空白與標點、英文小寫 */
export function normText(t) {
  return String(t ?? '').normalize('NFKC').replace(/[\s　，。、；：「」『』（）()［］\[\]？?！!．.,;:"'“”‘’\-－_—~～…]/g, '').toLowerCase();
}
/** 完全重複的比對鍵：同科目＋正規化題幹＋選項集合（不論順序） */
export function questionKey(q) {
  return `${q.subject}|${normText(q.stem)}|${(q.options || []).map(normText).sort().join('|')}`;
}
function diceBigrams(a, b) {
  const grams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = grams(a); const B = grams(b);
  let inter = 0; let na = 0; let nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [k, v] of A) inter += Math.min(v, B.get(k) || 0);
  return na + nb ? (2 * inter) / (na + nb) : 0;
}
/** 重複題：比對鍵相同；或題幹、選項相似度皆達 0.9 且正解內容相同（只差幾個字的同一題） */
export function isDuplicateQuestion(a, b) {
  if (a.subject !== b.subject) return false;
  if (questionKey(a) === questionKey(b)) return true;
  const ansA = normText(a.options?.[a.answer]); const ansB = normText(b.options?.[b.answer]);
  if (!ansA || ansA !== ansB) return false;
  const stemSim = diceBigrams(normText(a.stem), normText(b.stem));
  if (stemSim < 0.9) return false;
  return diceBigrams((a.options || []).map(normText).sort().join(''), (b.options || []).map(normText).sort().join('')) >= 0.9;
}

export function normalizeImport(obj, catalog) {
  const errors = [];
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.questions)) {
    return { errors: ['檔案格式不正確：需要 { "bank": {...}, "questions": [...] }'], bank: null, questions: [] };
  }
  const b = obj.bank || {};
  const subject = catalog.subjects.find((s) => s.id === b.subject);
  if (!subject) errors.push(`bank.subject 必須是 ${catalog.subjects.map((s) => s.id).join(' / ')}`);
  if (!b.id || !/^[\w.-]{2,64}$/.test(b.id)) errors.push('bank.id 必須為 2–64 個英數字、底線、點或連字號');
  if (!SOURCE_TYPES[b.sourceType]) errors.push('bank.sourceType 必須為 official_bank、official_past 或 original');
  if (errors.length) return { errors, bank: null, questions: [] };
  const bank = {
    id: `import-${b.id}`,
    subject: b.subject,
    sourceType: b.sourceType,
    title: b.title || b.id,
    version: b.version || '',
    effectiveFrom: b.effectiveFrom || null,
    effectiveTo: b.effectiveTo || null,
    period: b.period || '',
    sourceUrl: b.sourceUrl || '',
    note: b.note || '',
    imported: true,
  };
  const questions = obj.questions.map((raw, i) => {
    const options = Array.isArray(raw.options) ? raw.options.map((o) => String(o ?? '').trim()) : [];
    const q = {
      id: `${bank.id}:${raw.id || raw.originalNo || i + 1}`,
      subject: bank.subject,
      part: raw.part || subject.parts[0].id,
      chapter: raw.chapter || (subject.parts.find((p) => p.id === raw.part) || subject.parts[0]).name,
      qtype: raw.qtype || '',
      sourceType: raw.sourceType || bank.sourceType,
      stem: String(raw.stem || '').trim(),
      options,
      answer: normalizeAnswer(raw.answer, options.length),
      explanation: raw.explanation || '',
      trap: raw.trap || '',
      explanationLabel: raw.explanationLabel || (raw.explanation ? '編寫解析' : ''),
      status: raw.status || 'active',
      bankId: bank.id,
      imported: true,
    };
    if (q.sourceType !== 'original') {
      q.official = {
        url: raw.officialUrl || bank.sourceUrl,
        version: raw.version || bank.version,
        period: raw.period || bank.period,
        originalNo: raw.originalNo ?? raw.id ?? '',
        subjectPart: raw.subjectPart || '',
      };
      if (raw.officialAnswer !== undefined) q.official.officialAnswer = normalizeAnswer(raw.officialAnswer, options.length);
    } else {
      q.no = String(raw.no || '').padStart(3, '0');
    }
    if (raw.legalBasis) q.legalBasis = (Array.isArray(raw.legalBasis) ? raw.legalBasis : String(raw.legalBasis).split('；')).map((t) => (typeof t === 'string' ? { text: t } : t));
    if (Array.isArray(raw.acceptAnswers) && raw.acceptAnswers.length > 1) q.acceptAnswers = raw.acceptAnswers.map((a) => normalizeAnswer(a, options.length));
    if (raw.checkedDate) q.checkedDate = raw.checkedDate;
    if (raw.currentRule) q.currentRule = raw.currentRule;
    if (raw.excludeFromMock || raw.currentRule) q.excludeFromMock = true;
    if (raw.reviewNote) q.reviewNote = raw.reviewNote;
    return q;
  });
  return { errors, bank, questions };
}

/** 解析簡易 CSV（支援雙引號欄位與欄位內換行） */
export function parseCSV(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** CSV（第一列為欄名）轉為匯入物件 */
export function csvToImport(text, bankMeta) {
  const rows = parseCSV(text);
  const head = rows.shift().map((h) => h.trim());
  const idx = (n) => head.indexOf(n);
  const questions = rows.map((r) => {
    const get = (n) => (idx(n) >= 0 ? (r[idx(n)] || '').trim() : '');
    const options = ['A', 'B', 'C', 'D'].map((l) => get(`option${l}`)).filter((x) => x !== '');
    const o = {
      id: get('id'), part: get('part'), chapter: get('chapter'), stem: get('stem'), options,
      answer: get('answer'), explanation: get('explanation'), trap: get('trap'),
      originalNo: get('originalNo'), period: get('period'), version: get('version'),
      officialUrl: get('officialUrl'), legalBasis: get('legalBasis') || undefined, checkedDate: get('checkedDate') || undefined,
      status: get('status') || undefined, reviewNote: get('reviewNote') || undefined,
    };
    const note = get('currentRuleNote');
    if (note) o.currentRule = { note, basis: get('currentRuleBasis'), checkedDate: get('currentRuleCheckedDate'), currentAnswer: get('currentAnswer') || undefined };
    if (get('officialAnswer')) o.officialAnswer = get('officialAnswer');
    return o;
  });
  return { bank: bankMeta, questions };
}
