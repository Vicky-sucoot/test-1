#!/usr/bin/env node
// 題庫驗證指令
//   node tools/validate-bank.mjs                 驗證站內題庫（三科原創題、官方題庫與歷屆試題）
//   node tools/validate-bank.mjs <匯入檔.json>   驗證準備匯入的題庫檔
// 每科原創題目標數由 docs/data/catalog.json 的 originalTarget 設定（目前 300），科目可用 subjects[].originalTarget 另設（人身保險 500）。
// 任何錯誤 → 結束碼 1；待審題列出但不計入已完成題數。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateQuestion, findNearDuplicates, normalizeImport, csvToImport, questionKey, normText } from '../docs/js/schema.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(join(root, 'docs/data/catalog.json'), 'utf8'));
const subj = Object.fromEntries(catalog.subjects.map((s) => [s.id, s]));
const TARGET = catalog.originalTarget || 100;
const PAD = (n) => String(n).padStart(3, '0');
const errors = [];
const warnings = [];
const ok = (m) => console.log(`  ✓ ${m}`);

function checkBundled() {
  const allIds = new Map();
  let completed = 0;
  for (const b of catalog.banks) {
    const data = JSON.parse(readFileSync(join(root, 'docs', b.file), 'utf8'));
    const s = subj[b.subject];
    console.log(`\n【${s.name}】${b.file}`);
    if (data.format !== 'fin-quiz-bank/v1') errors.push(`${b.file}：format 應為 fin-quiz-bank/v1`);
    const qs = data.questions;
    for (const q of qs) {
      const r = validateQuestion(q, { subject: s });
      errors.push(...r.errors); warnings.push(...r.warnings);
      if (allIds.has(q.id)) errors.push(`ID 重複：${q.id}（亦見於 ${allIds.get(q.id)}）`);
      allIds.set(q.id, b.file);
    }
    if (b.sourceType !== 'original') {
      // 官方題庫：檢查官方欄位、答案與詳解覆蓋率；不列入原創題數
      const act = qs.filter((q) => q.status !== 'pending');
      const noExp = act.filter((q) => !q.explanation);
      console.log(`  · ${data.bank.title}：${qs.length} 題（${b.sourceType === 'official_past' ? '期別' : '版本'}：${data.bank.version}${data.bank.effectiveFrom ? `，${data.bank.effectiveFrom} 起適用` : ''}）`);
      // 原題號依科目（part）分別檢查是否連續（歷屆試題兩節各自從 1 起編）
      // 有 official.subjectPart（歷屆試題的科目／試卷）時依試卷分組，否則依練習區
      const groups = qs.some((q) => q.official?.subjectPart)
        ? [...new Set(qs.map((q) => q.official.subjectPart))].map((n) => ({ name: n, qs: qs.filter((q) => q.official.subjectPart === n) }))
        : s.parts.map((p) => ({ name: p.name, qs: qs.filter((q) => q.part === p.id) }));
      for (const p of groups) {
        const nos = p.qs.map((q) => Number(q.official?.originalNo));
        if (!nos.length) continue;
        // 因重複而刪除的原題號不算缺漏（bank.dedupRemoved 記錄刪除題與保留題）
        const removedNos = (data.bank.dedupRemoved || []).filter((r) => (r.subjectPart || null) === (p.qs[0]?.official?.subjectPart || null) || !qs.some((q) => q.official?.subjectPart)).map((r) => Number(r.originalNo));
        const gaps = Array.from({ length: Math.max(...nos, ...removedNos) }, (_, i) => i + 1).filter((n) => !nos.includes(n) && !removedNos.includes(n));
        const dup = nos.filter((n, i) => nos.indexOf(n) !== i);
        if (gaps.length || dup.length) errors.push(`${b.file} ${p.name}：原題號不連續或重複（缺 ${gaps.slice(0, 20).join(',') || '無'}；重複 ${dup.join(',') || '無'}）`);
        else ok(`${p.name} 原題號 1–${Math.max(...nos)} 連續`);
      }
      if (b.sourceType === 'official_past' && !qs.every((q) => q.official?.period && q.official?.subjectPart)) errors.push(`${b.file}：歷屆試題缺少期別或科目`);
      if (noExp.length) errors.push(`${b.file}：${noExp.length} 題缺少詳解`); else ok('每題皆附編寫解析');
      if (data.bank.dedupRemoved?.length) console.log(`  · 已自動刪除重複題 ${data.bank.dedupRemoved.length} 題：${data.bank.dedupRemoved.map((r) => `${r.id}（同 ${r.keptId}）`).join('、')}`);
      const multi = qs.filter((q) => q.acceptAnswers);
      if (multi.length) console.log(`  · 官方公布多重給分 ${multi.length} 題：${multi.map((q) => q.id).join(', ')}`);
      const ruled = qs.filter((q) => q.currentRule);
      if (ruled.length) console.log(`  · 法規修訂、排除於現行模擬考 ${ruled.length} 題：${ruled.map((q) => q.id).join(', ')}`);
      const legal = qs.filter((q) => q.legalBasis && q.legalBasis.length).length;
      if (legal) console.log(`  · 附法規依據與查核日期：${legal} 題`);
      for (const p of s.parts) {
        const inPart = act.filter((q) => q.part === p.id);
        if (inPart.length) console.log(`  · ${p.name} ${inPart.length} 題：${p.chapters.map((c) => `${c} ${inPart.filter((q) => q.chapter === c).length}`).join('、')}`);
      }
      continue;
    }
    const originals = qs.filter((q) => q.sourceType === 'original');
    const pending = originals.filter((q) => q.status === 'pending');
    const active = originals.filter((q) => q.status !== 'pending');
    const nos = active.map((q) => q.no).sort();
    const tgt = s.originalTarget || TARGET; // 科目可另設目標數（人身保險 500 題）
    const expected = Array.from({ length: tgt }, (_, i) => PAD(i + 1));
    const missingAll = expected.filter((n) => !nos.includes(n));
    const missing = missingAll.length > 10 ? [...missingAll.slice(0, 10), `…等 ${missingAll.length} 題`] : missingAll;
    const extra = nos.filter((n) => !expected.includes(n));
    const dupNo = nos.filter((n, i) => nos.indexOf(n) !== i);
    if (active.length !== tgt) errors.push(`${s.name}：可使用的原創題應為 ${tgt} 題，實際 ${active.length} 題`);
    else ok(`可使用的原創題 ${tgt} 題`);
    if (missing.length || extra.length || dupNo.length) errors.push(`${s.name}：編號不連續（缺 ${missing.join(',') || '無'}；多 ${extra.join(',') || '無'}；重複 ${dupNo.join(',') || '無'}）`);
    else ok(`編號 001–${PAD(tgt)} 連續且不重複`);
    if (pending.length) console.log(`  ⚠ 待審 ${pending.length} 題（不計入完成題數、不進入正式練習與模擬考）：${pending.map((q) => q.id).join(', ')}`);
    // 章節分布
    for (const p of s.parts) {
      const inPart = active.filter((q) => q.part === p.id);
      const dist = p.chapters.map((c) => `${c} ${inPart.filter((q) => q.chapter === c).length}`).join('、');
      const empty = p.chapters.filter((c) => !inPart.some((q) => q.chapter === c));
      if (empty.length) errors.push(`${s.name}：章節沒有題目：${empty.join('、')}`);
      console.log(`  · ${p.name} ${inPart.length} 題：${dist}`);
    }
    const types = ['基礎觀念', '情境判斷', '易混淆規定'].map((t) => `${t} ${active.filter((q) => q.qtype === t).length}`).join('、');
    console.log(`  · 題型：${types}`);
    const dist = [0, 1, 2, 3].map((i) => active.filter((q) => q.answer === i).length).join('/');
    console.log(`  · 正解分布 A/B/C/D：${dist}`);
    const legal = active.filter((q) => q.legalBasis && q.legalBasis.length).length;
    console.log(`  · 附法規依據與查核日期：${legal} 題`);
    const near = findNearDuplicates(active, 0.6);
    if (near.length) {
      for (const p of near) warnings.push(`${s.name} 題幹高度相似（${p.score}）：${p.a} ↔ ${p.b}`);
    } else ok('無題幹高度相似的重複題（雙字組相似度 < 0.6）');
    const emptyField = active.filter((q) => !q.explanation || !q.trap);
    if (!emptyField.length) ok('白話詳解、易誤選說明、來源欄位齊全');
    completed += active.length;
  }
  console.log(`\n已完成可使用原創題合計：${completed} 題`);
  // 全站重複題檢查：去重後不應再有重複題
  const seen = new Map(); let dup = 0;
  for (const b of catalog.banks) for (const q of JSON.parse(readFileSync(join(root, 'docs', b.file), 'utf8')).questions) {
    const k = questionKey(q);
    if (seen.has(k)) { errors.push(`重複題：${q.id} 與 ${seen.get(k)}（請執行 npm run build 自動去重）`); dup++; } else seen.set(k, q.id);
  }
  if (!dup) ok('全站無重複題（題幹與選項相同者）');
}

function checkImportFile(path) {
  const text = readFileSync(path, 'utf8');
  let obj;
  if (path.endsWith('.csv')) obj = csvToImport(text, { id: 'csv', subject: process.argv[3] || 'ethics', sourceType: process.argv[4] || 'official_bank', title: path });
  else obj = JSON.parse(text);
  const n = normalizeImport(obj, catalog);
  errors.push(...n.errors);
  if (!n.bank) return;
  console.log(`匯入檔：${n.bank.title}（${n.bank.subject}，${n.bank.sourceType}），共 ${n.questions.length} 題`);
  const ids = new Set();
  for (const q of n.questions) {
    const r = validateQuestion(q, { subject: subj[q.subject] });
    errors.push(...r.errors); warnings.push(...r.warnings);
    if (ids.has(q.id)) errors.push(`ID 重複：${q.id}`);
    ids.add(q.id);
  }
  const pending = n.questions.filter((q) => q.status === 'pending').length;
  const excluded = n.questions.filter((q) => q.excludeFromMock).length;
  console.log(`  待審 ${pending} 題、排除於現行模擬考 ${excluded} 題`);
}

// 速記表：每列的搜尋關鍵字至少要找到一題相關題目（與 App 搜尋相同的比對方式）
function checkCheatsheets() {
  if (!catalog.cheatsheets) return;
  const cs = JSON.parse(readFileSync(join(root, 'docs', catalog.cheatsheets), 'utf8'));
  const texts = {};
  for (const b of catalog.banks) {
    for (const q of JSON.parse(readFileSync(join(root, 'docs', b.file), 'utf8')).questions) {
      if (q.status === 'pending') continue;
      const parts = [q.stem, ...(q.options || []), q.explanation, q.trap, q.chapter, q.official?.period, q.official?.subjectPart, ...(q.legalBasis || []).map((x) => x.text), q.currentRule?.note];
      (texts[q.subject] ||= []).push(normText(parts.filter(Boolean).join(' ')));
    }
  }
  console.log('\n【速記表】');
  const ids = new Set();
  for (const [sid, sheet] of Object.entries(cs.subjects)) {
    let n = 0;
    for (const row of sheet.groups.flatMap((g) => g.rows)) {
      n++;
      if (ids.has(row.id)) errors.push(`速記表 ID 重複：${row.id}`); ids.add(row.id);
      for (const k of ['front', 'value', 'q']) if (!row[k]) errors.push(`速記表 ${row.id} 缺少 ${k}`);
      const terms = String(row.q).split(/[\s　]+/).map(normText).filter(Boolean);
      const hit = (texts[sid] || []).filter((t) => terms.every((x) => t.includes(x))).length;
      if (!hit) errors.push(`速記表 ${row.id}「${row.q}」在 ${sid} 找不到相關題目`);
    }
    ok(`${sheet.title}：${n} 列，皆有相關題目`);
  }
}

const file = process.argv[2];
if (file) checkImportFile(file); else { checkBundled(); checkCheatsheets(); }
if (warnings.length) { console.log(`\n提醒 ${warnings.length} 項：`); warnings.forEach((m) => console.log(`  ⚠ ${m}`)); }
if (errors.length) {
  console.log(`\n✗ 驗證失敗，錯誤 ${errors.length} 項：`);
  errors.forEach((m) => console.log(`  ✗ ${m}`));
  process.exit(1);
}
console.log('\n✓ 題庫驗證通過');
