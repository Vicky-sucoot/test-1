// 金融證照刷題站 主程式（無框架、無建置步驟）
import * as db from './db.js';
import { SOURCE_TYPES, LETTERS, normalizeImport, csvToImport, validateQuestion, questionKey, isDuplicateQuestion, normText } from './schema.js';

const APP_NAME = '金融證照刷題站';
const view = () => document.getElementById('view');
const S = {
  catalog: null,
  subjects: {},
  banks: [], // {id, meta, questions}
  q: new Map(), // qid -> question（含 bankId）
  stats: new Map(), // qid -> qstat
  favs: new Map(),
  settings: { examDate: {} },
  timer: null,
  offline: { ready: false, detail: '檢查中…' },
  swWaiting: null,
};

// ---------- 工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const now = () => Date.now();
function shuffle(a) { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }
function fmtDur(sec) { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60; return h ? `${h}時${m}分${s}秒` : m ? `${m}分${s}秒` : `${s}秒`; }
function fmtClock(sec) { sec = Math.max(0, Math.ceil(sec)); const m = Math.floor(sec / 60); const s = sec % 60; return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; }
function fmtDate(ts) { const d = new Date(ts); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const round2 = (x) => Math.round(x * 100) / 100;
function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.classList.remove('show'); t.hidden = true; }, ms);
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
function sourceBadge(t) { const cls = { original: 'b-orig', official_bank: 'b-bank', official_past: 'b-past' }[t] || ''; return `<span class="badge ${cls}">${esc(SOURCE_TYPES[t] || t)}</span>`; }
function subjectOf(id) { return S.subjects[id]; }
function partName(subj, partId) { const p = subj.parts.find((x) => x.id === partId); return p ? p.name : partId; }

// ---------- 資料載入 ----------
async function loadCatalog() {
  try {
    const r = await fetch('data/catalog.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const c = await r.json();
    await db.kvSet('catalog', c);
    return c;
  } catch (e) {
    const c = await db.kvGet('catalog');
    if (c) return c;
    throw new Error('無法載入題庫目錄，請連線後重新開啟。');
  }
}

async function installBundled(catalog) {
  const installed = await db.kvGet('dataVersion');
  const existing = new Set((await db.getAll('banks')).map((b) => b.id));
  const needAll = installed !== catalog.dataVersion;
  let updated = false;
  for (const b of catalog.banks) {
    if (!needAll && existing.has(b.id)) continue;
    const r = await fetch(b.file, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`題庫下載失敗：${b.file}`);
    const data = await r.json();
    await db.put('banks', { id: b.id, meta: { ...data.bank, title: b.title, bundled: true }, questions: data.questions });
    updated = true;
  }
  if (needAll) await db.kvSet('dataVersion', catalog.dataVersion);
  return installed && needAll && updated;
}

async function loadState() {
  S.banks = await db.getAll('banks');
  S.q.clear();
  S.dupHidden = {};
  // 內建題庫先載入；匯入題庫若有題目與已載入題目重複（題幹與選項相同，或只差幾個字且正解相同），自動略過不顯示
  const ordered = [...S.banks].sort((a, b) => (a.meta?.imported ? 1 : 0) - (b.meta?.imported ? 1 : 0));
  const byKey = new Map(); const byAns = new Map();
  const ansKey = (q) => `${q.subject}|${normText(q.options?.[q.answer])}`;
  for (const b of ordered) {
    for (const q of b.questions) {
      if (b.meta?.imported) {
        const hit = byKey.get(questionKey(q)) || (byAns.get(ansKey(q)) || []).find((k) => isDuplicateQuestion(k, q));
        if (hit) { (S.dupHidden[b.id] ||= []).push({ id: q.id, dupOf: hit.id }); continue; }
      }
      const item = { ...q, bankId: b.id };
      S.q.set(q.id, item);
      byKey.set(questionKey(item), item);
      (byAns.get(ansKey(item)) || byAns.set(ansKey(item), []).get(ansKey(item))).push(item);
    }
  }
  S.stats = new Map((await db.getAll('qstats')).map((x) => [x.qid, x]));
  S.favs = new Map((await db.getAll('favs')).map((x) => [x.qid, x]));
  S.settings = (await db.kvGet('settings')) || { examDate: {} };
  S.flash = (await db.kvGet('flash')) || {};
  S.daily = new Map();
  for (const a of await db.getAll('attempts')) if (a.chosen !== null && a.chosen !== undefined) addDaily(a.subject, 1, a.ts);
  S.lastBackup = await db.kvGet('lastBackup');
}

function bankOf(q) { return S.banks.find((b) => b.id === q.bankId); }

/** 依應考日期判斷官方題庫版本是否適用 */
function versionApplies(q) {
  const b = bankOf(q);
  if (!b || !b.meta || b.meta.sourceType !== 'official_bank') return true;
  const date = S.settings.examDate?.[q.subject];
  if (!date) return true;
  const { effectiveFrom: f, effectiveTo: t } = b.meta;
  if (f && date < f) return false;
  if (t && date > t) return false;
  return true;
}

/** 題目池：一律排除待審題；forMock 另排除法規已修訂題與不適用版本 */
function pool(subjectId, f = {}) {
  const out = [];
  for (const q of S.q.values()) {
    if (q.subject !== subjectId || q.status === 'pending') continue;
    if (f.part && q.part !== f.part) continue;
    if (f.chapter && q.chapter !== f.chapter) continue;
    if (f.source && q.sourceType !== f.source) continue;
    if (f.period && (q.official?.period || '') !== f.period && !(q.official?.alsoIn || []).some((a) => a.period === f.period)) continue;
    if (!versionApplies(q)) continue;
    if (f.forMock && q.excludeFromMock) continue;
    if (f.unseen && (S.stats.get(q.id)?.attempts || 0) > 0) continue;
    out.push(q);
  }
  return out.sort((a, b) => (a.sourceType + a.id).localeCompare(b.sourceType + b.id, 'zh-Hant', { numeric: true }));
}
function counts(subjectId) {
  const all = [...S.q.values()].filter((q) => q.subject === subjectId);
  const active = all.filter((q) => q.status !== 'pending');
  const done = active.filter((q) => (S.stats.get(q.id)?.attempts || 0) > 0);
  let att = 0; let cor = 0;
  for (const q of active) { const s = S.stats.get(q.id); if (s) { att += s.attempts; cor += s.correct; } }
  const wrong = active.filter((q) => S.stats.get(q.id)?.inWrong).length;
  const fav = active.filter((q) => S.favs.has(q.id)).length;
  return { total: active.length, pending: all.length - active.length, done: done.length, acc: pct(cor, att), att, wrong, fav,
    bySource: Object.fromEntries(Object.keys(SOURCE_TYPES).map((t) => [t, active.filter((q) => q.sourceType === t).length])) };
}
// 間隔複習：錯題重練答對後移出錯題本，再於 1、3、7 天後各複習一次；複習答錯則回到錯題本
const REVIEW_DAYS = [1, 3, 7];
function scheduleReview(st, stage) {
  if (stage >= REVIEW_DAYS.length) { delete st.review; st.masteredTs = now(); return; }
  st.review = { stage, due: now() + REVIEW_DAYS[stage] * 864e5 };
}
function reviewList(subjectId) {
  const t = now();
  return [...S.q.values()].filter((q) => { const st = S.stats.get(q.id); return q.status !== 'pending' && st?.review && !st.inWrong && st.review.due <= t && (!subjectId || q.subject === subjectId); });
}
function upcomingReviews(subjectId) {
  return [...S.stats.values()].filter((st) => st.review && !st.inWrong && (!subjectId || st.subject === subjectId) && S.q.has(st.qid));
}
function wrongList(subjectId, chapter) {
  return [...S.q.values()].filter((q) => q.status !== 'pending' && S.stats.get(q.id)?.inWrong && (!subjectId || q.subject === subjectId) && (!chapter || q.chapter === chapter));
}

// ---------- 作答記錄 ----------
/** 記錄一次作答並更新錯題狀態。回傳 { removed, added } */
async function recordAnswer(q, chosen, mode, sessionId) {
  const correct = isRight(q, chosen);
  const st = S.stats.get(q.id) || { qid: q.id, subject: q.subject, part: q.part, chapter: q.chapter, attempts: 0, correct: 0, wrongCount: 0, inWrong: false };
  st.attempts++; st.lastTs = now(); st.lastCorrect = correct;
  let removed = false; let added = false;
  if (correct) {
    st.correct++;
    if (mode === 'wrong' && st.inWrong) { st.inWrong = false; st.removedTs = now(); removed = true; scheduleReview(st, 0); }
    else if (mode === 'review' && st.review && !st.inWrong) { scheduleReview(st, st.review.stage + 1); }
    else if (mode === 'sprint' && st.inWrong) { st.inWrong = false; st.removedTs = now(); removed = true; scheduleReview(st, 0); }
    else if (mode === 'sprint' && st.review && !st.inWrong && st.review.due <= now()) { scheduleReview(st, st.review.stage + 1); }
  } else {
    st.wrongCount++;
    delete st.review;
    if (!st.inWrong) { st.inWrong = true; st.wrongAddedTs = now(); added = true; }
  }
  S.stats.set(q.id, st);
  await db.putMany([['qstats', st], ['attempts', { qid: q.id, subject: q.subject, ts: now(), chosen, correct, mode, sessionId }]]);
  addDaily(q.subject, 1);
  return { correct, removed, added };
}

async function toggleFav(qid) {
  const q = S.q.get(qid);
  if (S.favs.has(qid)) { S.favs.delete(qid); await db.del('favs', qid); toast('已取消收藏'); }
  else { const f = { qid, subject: q.subject, ts: now() }; S.favs.set(qid, f); await db.put('favs', f); toast('已加入收藏'); }
}

// ---------- 路由 ----------
const routes = [
  [/^#?\/?$/, renderHome],
  [/^#\/subject\/(\w+)$/, (m) => renderSubject(m[1])],
  [/^#\/practice\/([\w-]+)$/, (m) => renderPractice(m[1])],
  [/^#\/exam-intro\/(\w+)$/, (m) => renderExamIntro(m[1])],
  [/^#\/exam\/([\w-]+)$/, (m) => renderExam(m[1])],
  [/^#\/result\/([\w-]+)$/, (m) => renderResult(m[1])],
  [/^#\/wrong$/, () => renderWrong()],
  [/^#\/wrong\/(\w+)$/, (m) => renderWrong(m[1])],
  [/^#\/fav\/(\w+)$/, (m) => renderFav(m[1])],
  [/^#\/records$/, renderRecords],
  [/^#\/weak\/(\w+)(?:\/(.+))?$/, (m) => startWeakPractice(m[1], m[2] ? decodeURIComponent(m[2]) : '')],
  [/^#\/essays\/(\w+)$/, (m) => renderEssays(m[1])],
  [/^#\/essay\/([\w-]+)$/, (m) => renderEssay(m[1])],
  [/^#\/search(?:\?(.*))?$/, (m) => renderSearch(m[1] || '')],
  [/^#\/guide(?:\/(\w+))?$/, (m) => renderGuide(m[1])],
  [/^#\/sprint\/(\w+)$/, (m) => startSprint(m[1])],
  [/^#\/cheat\/(\w+)$/, (m) => renderCheat(m[1])],
  [/^#\/cram\/(\w+)$/, (m) => renderCram(m[1])],
  [/^#\/flash\/(\w+)$/, (m) => renderFlash(m[1])],
  [/^#\/bank$/, renderBank],
  [/^#\/install$/, renderInstall],
];
async function route() {
  clearInterval(S.timer); S.timer = null;
  if (S.onLeave) { const f = S.onLeave; S.onLeave = null; try { await f(); } catch (e) { console.warn(e); } }
  const h = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      try { await fn(m); } catch (e) { console.error(e); view().innerHTML = `<section class="card"><h2>發生錯誤</h2><p>${esc(e.message)}</p><a class="btn" href="#/">回首頁</a></section>`; }
      setNav(h); window.scrollTo(0, 0); return;
    }
  }
  go('#/');
}
function setNav(h) {
  const key = h.startsWith('#/search') ? 'search' : h.startsWith('#/wrong') ? 'wrong' : h.startsWith('#/records') || h.startsWith('#/result') ? 'records' : h.startsWith('#/bank') || h.startsWith('#/install') ? 'bank' : 'home';
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.nav === key));
  const inExam = h.startsWith('#/exam/');
  document.body.classList.toggle('in-exam', inExam);
}
function setTitle(sub) { document.title = sub ? `${sub}｜${APP_NAME}` : APP_NAME; }

// ---------- 首頁 ----------
async function lastActiveSession() {
  const all = (await db.getAll('sessions')).filter((s) => s.status !== 'done');
  if (!all.length) return null;
  const lastId = await db.kvGet('lastSessionId');
  const t = (s) => Math.max(s.lastActive || 0, s.createdAt, ...(s.sections || []).map((x) => x.startedAt || 0));
  return all.find((s) => s.id === lastId) || all.sort((a, b) => t(b) - t(a))[0];
}
function sessionLink(s) { return s.kind === 'practice' ? `#/practice/${s.id}` : `#/exam/${s.id}`; }
function sessionProgress(s) {
  if (s.kind === 'practice') return `第 ${Math.min(s.index + 1, s.qids.length)} / ${s.qids.length} 題`;
  const sec = s.sections[s.cur];
  const answered = sec.qids.filter((q) => s.answers[q] !== undefined).length;
  return `${sec.name}：已作答 ${answered} / ${sec.qids.length} 題`;
}

async function renderHome() {
  setTitle();
  const last = await lastActiveSession();
  const totalWrong = wrongList().length;
  const dueReview = reviewList().length;
  const needBackup = S.stats.size >= 20 && (!S.lastBackup || now() - S.lastBackup > 14 * 864e5);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const cards = S.catalog.subjects.map((s) => {
    const c = counts(s.id);
    return `<a class="subject-card" href="#/subject/${s.id}" data-subject="${s.id}">
      <div class="sc-head"><span class="sc-icon" aria-hidden="true">${s.icon}</span><div><h3>${esc(s.name)}</h3>
      <p class="muted small">${s.parts.map((p) => esc(p.name)).join('／')}</p></div></div>
      <div class="progress" role="progressbar" aria-valuenow="${pct(c.done, c.total)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct(c.done, c.total)}%"></span></div>
      <p class="sc-meta"><span>已練 <b>${c.done}</b> / ${c.total} 題（${pct(c.done, c.total)}%）</span><span>正確率 ${c.att ? c.acc + '%' : '—'}</span><span>錯題 ${c.wrong}</span></p>
    </a>`;
  }).join('');
  view().innerHTML = `
    ${offlineBadge()}
    <nav class="home-chips" aria-label="常用功能">
      <a class="chip" href="#/guide" data-testid="guide-entry"><span aria-hidden="true">📋</span>考試要點・報名注意</a>
      ${needBackup ? `<a class="chip warn" href="#/bank" data-testid="backup-tip" title="${S.lastBackup ? `上次備份 ${esc(fmtDate(S.lastBackup))}` : '尚未備份過'}"><span aria-hidden="true">💾</span>建議備份紀錄</a>` : ''}
      ${(() => { const due = S.catalog.subjects.map((x) => ({ x, n: flashDue(x.id).filter((r) => S.flash[r.id]).length })).filter((d) => d.n); return due.length ? `<a class="chip" href="#/flash/${due[0].x.id}" data-testid="flash-chip"><span aria-hidden="true">🃏</span>閃卡複習 ${due.reduce((a, d) => a + d.n, 0)} 張</a>` : ''; })()}
      ${standalone ? '' : `<a class="chip" href="#/install" data-testid="install-chip"><span aria-hidden="true">📱</span>加入主畫面</a>`}
    </nav>
    <div class="quick">
      ${last ? `<a class="quick-btn primary" href="${sessionLink(last)}" data-testid="continue"><span class="qb-icon" aria-hidden="true">▶</span><span><b>繼續上次進度</b><small>${esc(last.title)}・${esc(sessionProgress(last))}</small></span></a>`
    : `<div class="quick-btn disabled"><span class="qb-icon" aria-hidden="true">▶</span><span><b>繼續上次進度</b><small>目前沒有進行中的練習或測驗</small></span></div>`}
      <a class="quick-btn" href="#/wrong" data-testid="wrong-shortcut"><span class="qb-icon" aria-hidden="true">↻</span><span><b>重練錯題</b><small>待重練 <b data-testid="wrong-total">${totalWrong}</b> 題${dueReview ? `<br>今日複習 <b data-testid="home-review">${dueReview}</b> 題` : ''}</small></span></a>
    </div>
    ${dailyCardHtml()}
    ${(() => {
      const recs = S.catalog.subjects.map((x) => ({ s: x, w: weakChapters(x.id, 1)[0] })).filter((r) => r.w);
      if (!recs.length) return '';
      return `<section class="card rec-card" data-testid="weak-rec"><h2>推薦練習</h2>${recs.map((r) => `<a class="row-link" href="#/weak/${r.s.id}/${encodeURIComponent(r.w.chapter)}"><span>${r.s.icon} ${esc(r.s.short)}・<b>${esc(r.w.chapter)}</b><small class="muted">　正確率 ${r.w.acc}%</small></span><b>練 20 題 ›</b></a>`).join('')}</section>`;
    })()}
    <h2 class="section-title">選擇科目</h2>
    <div class="subjects">${cards}</div>
    <p class="muted small center">原創題與解析為本站編寫，法規查核日期 ${esc(S.catalog.checkedDate)}；官方題庫收錄狀況請見「題庫」頁。</p>`;
}

function offlineBadge() {
  const o = S.offline;
  return `<div class="offline ${o.ready ? 'ok' : 'wait'}" data-testid="offline-status" role="status">${o.ready ? '✓ 離線使用已準備完成' : '⏳ ' + esc(o.detail)}</div>`;
}

// ---------- 弱點分析 ----------
const WEAK_MIN = 5; // 章節至少作答幾次才納入分析
/** 依累計作答統計，回傳各章節表現（正確率由低到高） */
function chapterPerformance(subjectId) {
  const subj = subjectOf(subjectId);
  const agg = new Map();
  for (const p of subj.parts) for (const ch of p.chapters) agg.set(ch, { chapter: ch, part: p.id, partName: p.name, att: 0, cor: 0, wrong: 0 });
  for (const st of S.stats.values()) {
    const q = S.q.get(st.qid);
    if (!q || q.subject !== subjectId) continue;
    const a = agg.get(q.chapter); if (!a) continue;
    a.att += st.attempts || 0; a.cor += st.correct || 0; if (st.inWrong) a.wrong++;
  }
  return [...agg.values()].map((a) => ({ ...a, acc: a.att ? Math.round((a.cor / a.att) * 100) : null }));
}
function weakChapters(subjectId, n = 3) {
  return chapterPerformance(subjectId).filter((a) => a.att >= WEAK_MIN).sort((a, b) => (a.acc - b.acc) || (b.wrong - a.wrong)).slice(0, n);
}
/** 弱點練習題目：最弱章節中，錯題本 → 未做過 → 正確率低者優先 */
function weakPracticeQids(subjectId, chapter, n = 20) {
  const qs = pool(subjectId, { chapter });
  const score = (q) => { const st = S.stats.get(q.id); if (st?.inWrong) return 0; if (!st?.attempts) return 1; return 2 + st.correct / st.attempts; };
  return shuffle(qs).sort((a, b) => score(a) - score(b)).slice(0, n).map((q) => q.id);
}
async function startWeakPractice(subjectId, chapter) {
  const subj = subjectOf(subjectId);
  const ch = chapter || weakChapters(subjectId, 1)[0]?.chapter;
  if (!ch) return go(`#/subject/${subjectId}`);
  const qids = weakPracticeQids(subjectId, ch);
  if (!qids.length) { toast('這個章節目前沒有可練習的題目'); return go(`#/subject/${subjectId}`); }
  const s = await startPractice(subjectId, 'weak', qids, `${subj.short}｜弱點練習（${ch}）`);
  location.replace(`#/practice/${s.id}`);
}
function weakCardHtml(subjectId) {
  const weak = weakChapters(subjectId);
  if (!weak.length) return `<section class="card" data-testid="weak-card"><h2>弱點分析</h2><p class="muted small">任一章節累計作答 ${WEAK_MIN} 次以上後，這裡會列出正確率最低的章節，並推薦練習題目。</p></section>`;
  return `<section class="card" data-testid="weak-card"><h2>弱點分析</h2>
    <p class="muted small">依累計作答紀錄，正確率最低的章節（至少作答 ${WEAK_MIN} 次）：</p>
    <ul class="weak-list">${weak.map((w, i) => `<li><div class="weak-row"><span>${i + 1}. ${esc(w.chapter)} <small class="muted">${esc(w.partName)}</small></span><b class="${w.acc >= 70 ? 'ok' : 'ng'}">${w.acc}%</b></div>
      <div class="progress thin"><span style="width:${w.acc}%"></span></div>
      <small class="muted">作答 ${w.att} 次・錯題本 ${w.wrong} 題</small>
      <a class="btn small" href="#/weak/${subjectId}/${encodeURIComponent(w.chapter)}" data-testid="weak-practice-${i}">練習這章 20 題</a></li>`).join('')}</ul>
    ${(() => { const r = reasonStats(subjectId); return r.tagged ? `<p class="small" data-testid="weak-reason">主要錯因：<b>${WRONG_REASONS[r.top]}</b>（${r.c[r.top]} 題）。${esc(reasonAdvice(r.top))} <a href="#/wrong/${subjectId}">看錯題原因 ›</a></p>` : ''; })()}</section>`;
}

// ---------- 科目頁 ----------
function chapterOptions(subj, part) {
  const parts = part ? subj.parts.filter((p) => p.id === part) : subj.parts;
  return `<option value="">全部章節</option>` + parts.map((p) => `<optgroup label="${esc(p.name)}">${p.chapters.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</optgroup>`).join('');
}
function periodsOf(subjectId) {
  const set = new Set();
  for (const q of S.q.values()) if (q.subject === subjectId && q.official?.period) { set.add(q.official.period); for (const a of q.official.alsoIn || []) set.add(a.period); }
  return [...set].sort();
}

async function renderSubject(id) {
  const subj = subjectOf(id);
  if (!subj) return go('#/');
  if (!S.essays || !S.essays.length) await loadEssays();
  await loadCheats();
  setTitle(subj.name);
  const c = counts(id);
  const periods = periodsOf(id);
  const chStats = subj.parts.map((p) => `<h4>${esc(p.name)}</h4><ul class="chap-list">${p.chapters.map((ch) => {
    const qs = pool(id, { chapter: ch });
    let a = 0; let r = 0; let done = 0;
    for (const q of qs) { const s = S.stats.get(q.id); if (s) { a += s.attempts; r += s.correct; if (s.attempts) done++; } }
    return `<li><span>${esc(ch)}</span><span class="muted">${done}/${qs.length} 題・${a ? pct(r, a) + '%' : '—'}</span></li>`;
  }).join('')}</ul>`).join('');
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › ${esc(subj.short)}</div>
    <h1 class="page-title">${subj.icon} ${esc(subj.name)}</h1>
    <div class="stat-row">
      <div><b>${c.done}/${c.total}</b><small>已練題數</small></div>
      <div><b>${c.att ? c.acc + '%' : '—'}</b><small>正確率</small></div>
      <a href="#/wrong/${id}"><b>${c.wrong}</b><small>錯題本</small></a>
      <a href="#/fav/${id}"><b>${c.fav}</b><small>收藏</small></a>
    </div>
    ${weakCardHtml(id)}
    ${sprintCardHtml(id)}
    ${cheatCardHtml(id)}
    <a class="card guide-entry" href="#/cram/${id}" data-testid="cram-entry"><span class="qb-icon" aria-hidden="true">📄</span><span><b>考前一頁總複習</b><small>最常錯的 20 題、還沒記牢的數字、主要錯因，考前看一遍</small></span><span class="chev" aria-hidden="true">›</span></a>

    <section class="card">
      <h2>分類練習</h2>
      <p class="muted small">送出答案後留在原題看詳解，按「下一題」才換題。</p>
      <form id="practice-form" class="form">
        <fieldset class="seg" role="radiogroup" aria-label="練習區">
          <label><input type="radio" name="part" value="" checked><span>全部</span></label>
          ${subj.parts.map((p) => `<label><input type="radio" name="part" value="${p.id}"><span>${esc(p.name)}</span></label>`).join('')}
        </fieldset>
        <label class="field">章節<select name="chapter">${chapterOptions(subj)}</select></label>
        <label class="field">題目來源<select name="source"><option value="">全部來源</option>${Object.entries(SOURCE_TYPES).map(([k, v]) => `<option value="${k}">${v}（${c.bySource[k]} 題）</option>`).join('')}</select></label>
        ${periods.length ? `<label class="field">歷屆期別<select name="period"><option value="">全部期別</option>${periods.map((p) => `<option>${esc(p)}</option>`).join('')}</select></label>` : ''}
        <label class="field">題數<select name="count"><option value="0">全部符合條件的題目</option><option>10</option><option selected>20</option><option>50</option></select></label>
        <label class="field">順序<select name="order"><option value="random">隨機</option><option value="seq">依編號</option></select></label>
        <label class="check"><input type="checkbox" name="unseen"> 只練未做過的題目</label>
        <p class="muted small" data-testid="practice-available">符合條件：<b id="avail">${c.total}</b> 題</p>
        <button class="btn primary big" type="submit" data-testid="start-practice">開始練習</button>
      </form>
    </section>

    ${subj.guide ? `<a class="card guide-entry" href="#/guide/${id}" data-testid="subject-guide"><span class="qb-icon" aria-hidden="true">📋</span><span><b>考試要點與報名注意事項</b><small>題型、合格標準、試場規則、報名方式</small></span><span class="chev" aria-hidden="true">›</span></a>` : ''}
    ${essayCount(id) ? `<section class="card">
      <h2>申論題分析與解答</h2>
      <p class="muted small">國家考試申論題 ${essayCount(id)} 題：出題分析、作答架構與參考解答，可先自己擬答再對照。</p>
      <a class="btn big" href="#/essays/${id}" data-testid="essay-entry">查看申論題</a>
    </section>` : ''}

    <section class="card">
      <h2>正式模擬考</h2>
      <p class="muted small">${esc(subj.exam.ruleText[0])}</p>
      <a class="btn gold big" href="#/exam-intro/${id}" data-testid="exam-intro">查看規則並開始</a>
    </section>

    <section class="card">
      <h2>短測驗</h2>
      <form id="short-form" class="form">
        <label class="field">範圍<select name="part"><option value="">本科全部</option>${subj.parts.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <label class="field">章節<select name="chapter">${chapterOptions(subj)}</select></label>
        <label class="field">題數<input name="count" type="number" inputmode="numeric" min="1" max="${c.total}" value="20" data-testid="short-count"></label>
        <label class="field">時間限制（分鐘，0 為不限時）<input name="minutes" type="number" inputmode="numeric" min="0" max="300" value="0"></label>
        <button class="btn big" type="submit" data-testid="start-short">開始短測驗</button>
      </form>
    </section>

    <section class="card"><h2>各章節表現</h2>${chStats}</section>`;

  const pf = document.getElementById('practice-form');
  const upd = () => {
    const fd = new FormData(pf);
    const f = { part: fd.get('part') || '', chapter: fd.get('chapter') || '', source: fd.get('source') || '', period: fd.get('period') || '', unseen: !!fd.get('unseen') };
    document.getElementById('avail').textContent = pool(id, f).length;
  };
  pf.addEventListener('change', (e) => {
    if (e.target.name === 'part') { pf.chapter.innerHTML = chapterOptions(subj, e.target.value); }
    upd();
  });
  pf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(pf);
    const f = { part: fd.get('part') || '', chapter: fd.get('chapter') || '', source: fd.get('source') || '', period: fd.get('period') || '', unseen: !!fd.get('unseen') };
    let qs = pool(id, f);
    if (!qs.length) return toast(f.unseen ? '這個範圍的題目都做過了，可取消「只練未做過」' : '沒有符合條件的題目');
    if (fd.get('order') === 'random') qs = shuffle(qs);
    const n = Number(fd.get('count'));
    if (n > 0) qs = qs.slice(0, n);
    const label = [f.part ? partName(subj, f.part) : '', f.chapter, f.source ? SOURCE_TYPES[f.source] : '', f.period].filter(Boolean).join('・') || '全部範圍';
    const s = await startPractice(id, 'normal', qs.map((q) => q.id), `${subj.short}｜分類練習（${label}）`);
    go(`#/practice/${s.id}`);
  });
  const sf = document.getElementById('short-form');
  sf.addEventListener('change', (e) => { if (e.target.name === 'part') sf.chapter.innerHTML = chapterOptions(subj, e.target.value); });
  sf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(sf);
    const qs = pool(id, { part: fd.get('part') || '', chapter: fd.get('chapter') || '', forMock: true });
    const n = Math.max(1, Math.min(Number(fd.get('count')) || 20, qs.length));
    if (!qs.length) return toast('沒有可抽題的題目');
    const picked = shuffle(qs).slice(0, n); // 不重複抽題
    const minutes = Math.max(0, Number(fd.get('minutes')) || 0);
    const s = await createExam(id, 'short', [{ id: 'short', name: '短測驗', qids: picked.map((q) => q.id), durationSec: minutes ? minutes * 60 : null, fullScore: 100, pointsPer: round2(100 / picked.length) }], `${subj.short}｜短測驗 ${picked.length} 題`);
    go(`#/exam/${s.id}`);
  });
}

// ---------- 練習 ----------
async function startPractice(subject, mode, qids, title) {
  const s = { id: uid(), kind: 'practice', mode, subject, title, qids, index: 0, answers: {}, createdAt: now(), lastActive: now(), elapsedMs: 0, status: 'active' };
  await db.put('sessions', s);
  await db.kvSet('lastSessionId', s.id);
  return s;
}

function legalHtml(q) {
  if (!q.legalBasis || !q.legalBasis.length) return '';
  return `<div class="legal"><b>法規依據</b><ul>${q.legalBasis.map((b) => `<li>${b.url ? `<a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.text)}</a>` : esc(b.text)}</li>`).join('')}</ul>${q.checkedDate ? `<small>查核日期：${esc(q.checkedDate)}（全國法規資料庫）</small>` : ''}</div>`;
}
function officialMetaHtml(q) {
  if (!q.official) return '';
  const o = q.official;
  return `<div class="legal"><b>官方出處</b><ul>
    ${o.period ? `<li>期別：${esc(o.period)}${o.subjectPart ? `・${esc(o.subjectPart)}` : ''}</li>` : ''}
    ${o.version ? `<li>版本：${esc(o.version)}</li>` : ''}
    <li>原題號：${esc(o.originalNo)}</li>
    ${o.officialAnswerText ? `<li>官方公布答案：${esc(o.officialAnswerText)}（皆給分）</li>` : ''}
    ${o.alsoIn?.length ? o.alsoIn.map((a) => `<li>${a.samePaper ? '同一試卷亦為' : '亦見於'} ${esc(a.period)}${a.subjectPart && !a.samePaper ? ' ' + esc(a.subjectPart) : ''} 第${esc(a.originalNo)}題（<a href="${esc(a.pdf)}" target="_blank" rel="noopener">試題</a>・<a href="${esc(a.answerPdf)}" target="_blank" rel="noopener">答案</a>）</li>`).join('') : ''}
    ${q.duplicates?.length ? `<li>重複題：亦見於 ${q.duplicates.map((d) => esc(d.source)).join('、')}（已合併為本題）</li>` : ''}
    ${o.url ? `<li><a href="${esc(o.url)}" target="_blank" rel="noopener">官方網址</a>${o.pdf ? `・<a href="${esc(o.pdf)}" target="_blank" rel="noopener">試題 PDF</a>` : ''}${o.answerPdf ? `・<a href="${esc(o.answerPdf)}" target="_blank" rel="noopener">答案 PDF</a>` : ''}</li>` : ''}</ul></div>`;
}
function currentRuleHtml(q) {
  if (!q.currentRule) return '';
  const c = q.currentRule;
  const off = q.official?.officialAnswer ?? q.answer;
  return `<div class="rule-change" role="note"><b>⚠ 法規已修訂</b>
    <p>當期官方答案：<b>(${LETTERS[off]})</b></p>
    ${c.currentAnswer ? `<p>依現行規定應為：<b>(${esc(c.currentAnswer)})</b></p>` : ''}
    <p>現行規定說明：${esc(c.note)}</p>
    <small>官方依據：${esc(c.basis)}・查核日期：${esc(c.checkedDate)}</small>
    <small>此題僅供歷屆期別查閱，已排除於現行模擬考抽題範圍。</small></div>`;
}
// 正解判定：官方公布多個選項皆給分（acceptAnswers）時，選任一個都算答對
function isRight(q, chosen) { return chosen !== undefined && chosen !== null && (Array.isArray(q.acceptAnswers) ? q.acceptAnswers.includes(chosen) : chosen === q.answer); }
function answerText(q) { return (Array.isArray(q.acceptAnswers) ? q.acceptAnswers : [q.answer]).map((i) => `(${LETTERS[i]})`).join(' 或 '); }
function explainHtml(q, chosen) {
  const label = q.explanationLabel || (q.sourceType === 'original' ? '編寫解析' : '');
  const correct = isRight(q, chosen);
  return `<div class="explain" data-testid="explain">
    <p class="verdict ${chosen === undefined || chosen === null ? 'skip' : correct ? 'ok' : 'ng'}">${chosen === undefined || chosen === null ? '○ 未作答' : correct ? '✓ 答對了' : '✗ 答錯了'}　正解：<b>${answerText(q)}</b>${q.acceptAnswers ? '<small class="muted">（官方公布皆給分）</small>' : ''}</p>
    ${chosen !== undefined && chosen !== null && !correct ? reasonChipsHtml(q) : ''}
    ${q.explanation ? `<h4>詳解 ${label ? `<span class="label">${esc(label)}</span>` : ''}</h4><p>${esc(q.explanation)}</p>` : '<p class="muted">此題未提供詳解。</p>'}
    ${q.trap ? `<h4>最容易誤選</h4><p>${esc(q.trap)}</p>` : ''}
    ${currentRuleHtml(q)}${legalHtml(q)}${officialMetaHtml(q)}
    ${chosen !== undefined && chosen !== null && !correct && location.hash.startsWith('#/practice') ? similarHtml(q) : ''}
  </div>`;
}
function optionsHtml(q, { chosen, revealed, name }) {
  return `<div class="options" role="radiogroup" aria-label="選項">${q.options.map((o, i) => {
    let cls = ''; let mark = '';
    if (revealed) {
      if (q.acceptAnswers ? q.acceptAnswers.includes(i) : i === q.answer) { cls = 'correct'; mark = '<span class="mark">✓ 正解</span>'; }
      else if (i === chosen) { cls = 'wrong'; mark = '<span class="mark">✗ 你的答案</span>'; }
    } else if (i === chosen) cls = 'selected';
    return `<button type="button" class="opt ${cls}" data-act="${name}" data-i="${i}" role="radio" aria-checked="${i === chosen}" ${revealed ? 'disabled' : ''}><span class="opt-l">${LETTERS[i]}</span><span class="opt-t">${esc(o)}</span>${mark}</button>`;
  }).join('')}</div>`;
}
function qHeader(q) {
  const subj = subjectOf(q.subject);
  const no = q.sourceType === 'original' ? `原創 ${q.no}` : q.official ? `${q.official.period || q.official.version || ''} 第${q.official.originalNo}題` : '';
  return `<div class="q-tags">${sourceBadge(q.sourceType)}<span class="tag">${esc(partName(subj, q.part))}</span><span class="tag">${esc(q.chapter)}</span>${q.qtype ? `<span class="tag">${esc(q.qtype)}</span>` : ''}<span class="tag muted">${esc(no)}</span></div>`;
}

async function renderPractice(sid) {
  const s = await db.get('sessions', sid);
  if (!s) return go('#/');
  if (s.status === 'done') return go(`#/result/${sid}`);
  setTitle('練習中');
  s.lastActive = now();
  const q = S.q.get(s.qids[s.index]);
  if (!q) { s.qids.splice(s.index, 1); await db.put('sessions', s); if (!s.qids.length) return go('#/'); return renderPractice(sid); }
  const ans = s.answers[q.id];
  const revealed = !!ans;
  let pick = revealed ? ans.chosen : undefined;
  const isLast = s.index >= s.qids.length - 1;
  const fav = S.favs.has(q.id);
  const draw = () => {
    view().innerHTML = `
      <div class="practice-top"><a href="#/subject/${s.subject}" class="link">‹ ${esc(subjectOf(s.subject).short)}</a><span>${s.mode === 'wrong' ? '錯題重練・' : s.mode === 'review' ? '間隔複習・' : s.mode === 'sprint' ? '考前衝刺・' : s.mode === 'similar' ? '相似題・' : s.mode === 'fav' ? '收藏練習・' : ''}第 <b data-testid="q-index">${s.index + 1}</b> / ${s.qids.length} 題 <button type="button" class="fs-btn" data-fs-cycle title="切換字體大小" aria-label="切換字體大小（目前${FONT_SIZES[getFontSize()]}）" data-testid="fs-cycle">Aa</button></span></div>
      <div class="progress thin"><span style="width:${pct(s.index + (revealed ? 1 : 0), s.qids.length)}%"></span></div>
      <article class="question card" data-qid="${q.id}">
        ${qHeader(q)}
        <p class="stem">${esc(q.stem)}</p>
        ${optionsHtml(q, { chosen: pick, revealed, name: 'pick' })}
        ${revealed && ans.removed ? '<p class="notice ok" data-testid="removed-notice">✓ 已從錯題本移出（作答紀錄與累計答錯次數仍保留）</p>' : ''}
        ${revealed && ans.added ? '<p class="notice ng">已加入錯題本</p>' : ''}
        ${revealed ? explainHtml(q, ans.chosen) : ''}
      </article>
      <div class="action-bar">
        <button class="btn icon" data-act="fav" aria-pressed="${fav}" aria-label="收藏">${fav ? '★ 已收藏' : '☆ 收藏'}</button>
        ${revealed
    ? `<button class="btn primary big" data-act="next" data-testid="next">${isLast ? '查看練習結果' : '下一題'}</button>`
    : `<button class="btn primary big" data-act="submit" data-testid="submit" ${pick === undefined ? 'disabled' : ''}>送出答案</button>`}
      </div>`;
  };
  draw();
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'pick' && !revealed) { pick = Number(b.dataset.i); draw(); }
    else if (act === 'submit' && pick !== undefined && !s.answers[q.id]) {
      const r = await recordAnswer(q, pick, s.mode, s.id);
      const t = now();
      s.elapsedMs += Math.min(t - (s.lastActive || t), 10 * 60 * 1000); s.lastActive = t;
      s.answers[q.id] = { chosen: pick, correct: r.correct, removed: r.removed, added: r.added, ts: t };
      await db.put('sessions', s);
      renderPractice(sid);
    } else if (act === 'next') {
      if (isLast) { s.status = 'done'; s.finishedAt = now(); await db.put('sessions', s); go(`#/result/${sid}`); }
      else { s.index++; await db.put('sessions', s); renderPractice(sid); window.scrollTo(0, 0); }
    } else if (act === 'fav') { await toggleFav(q.id); draw(); }
  };
}

// ---------- 模擬考／短測驗 ----------
function buildMock(subjectId, sectionIds) {
  const subj = subjectOf(subjectId);
  const out = []; const lack = [];
  for (const sec of subj.exam.sections) {
    if (sectionIds && !sectionIds.includes(sec.id)) continue;
    let qids = [];
    if (sec.composition) {
      for (const [part, n] of Object.entries(sec.composition)) {
        const p = pool(subjectId, { part, forMock: true });
        if (p.length < n) lack.push(`${partName(subj, part)} 需 ${n} 題、可用 ${p.length} 題`);
        qids.push(...shuffle(p).slice(0, n).map((q) => q.id));
      }
      qids = shuffle(qids);
    } else {
      const p = pool(subjectId, { part: sec.part, forMock: true });
      if (p.length < sec.count) lack.push(`${sec.name} 需 ${sec.count} 題、可用 ${p.length} 題`);
      qids = shuffle(p).slice(0, sec.count).map((q) => q.id);
    }
    out.push({ id: sec.id, name: sec.name, qids, durationSec: sec.minutes * 60, fullScore: sec.fullScore, pointsPer: sec.pointsPer });
  }
  return { sections: out, lack };
}

async function createExam(subject, kind, sections, title, extra = {}) {
  const s = { id: uid(), kind, subject, title, sections: sections.map((x) => ({ ...x, startedAt: null, deadline: null, submittedAt: null, auto: false })), cur: 0, pos: {}, answers: {}, flags: {}, createdAt: now(), status: 'active', ...extra };
  startSection(s, 0);
  await db.put('sessions', s);
  await db.kvSet('lastSessionId', s.id);
  return s;
}
function startSection(s, i) {
  s.cur = i; const sec = s.sections[i];
  sec.startedAt = now();
  sec.deadline = sec.durationSec ? sec.startedAt + sec.durationSec * 1000 : null;
  s.status = 'active';
}

async function renderExamIntro(id) {
  const subj = subjectOf(id);
  setTitle(`${subj.short} 模擬考`);
  const ex = subj.exam;
  const avail = ex.sections.map((sec) => {
    if (sec.composition) return Object.entries(sec.composition).map(([p, n]) => ({ name: partName(subj, p), need: n, have: pool(id, { part: p, forMock: true }).length }));
    return [{ name: sec.name, need: sec.count, have: pool(id, { part: sec.part, forMock: true }).length, sec }];
  });
  const flat = avail.flat();
  const full = flat.every((a) => a.have >= a.need);
  const singleOk = ex.sections.length > 1 ? ex.sections.filter((sec) => pool(id, { part: sec.part, forMock: true }).length >= sec.count) : [];
  const excluded = [...S.q.values()].filter((q) => q.subject === id && (q.status === 'pending' || q.excludeFromMock || !versionApplies(q))).length;
  const versions = (subj.officialBanks || []).map((v) => `<li>${esc(v.version)}：${esc(v.effectiveFrom)} 起${v.effectiveTo ? `至 ${esc(v.effectiveTo)}` : ''}</li>`).join('');
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › <a href="#/subject/${id}">${esc(subj.short)}</a> › 正式模擬考</div>
    <h1 class="page-title">${esc(ex.title)}</h1>
    <section class="card">
      <h2>適用規則</h2>
      <ul class="rules">${ex.ruleText.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      <p class="muted small">${esc(ex.scoringNote)}</p>
      <p class="small">官方來源：<a href="${esc(ex.source.url)}" target="_blank" rel="noopener">${esc(ex.source.title)}</a>（查核日期 ${esc(ex.source.checkedDate)}）</p>
      ${versions ? `<p class="small"><b>官方題庫版本</b></p><ul class="small">${versions}</ul>` : ''}
      <p class="small">題庫版本：本站原創題 ${esc(S.catalog.dataVersion)}${S.settings.examDate?.[id] ? `；應考日期 ${esc(S.settings.examDate[id])}` : ''}</p>
    </section>
    <section class="card">
      <h2>可用題數</h2>
      <table class="tbl"><thead><tr><th>範圍</th><th>規則所需</th><th>目前可用</th></tr></thead><tbody>
      ${flat.map((a) => `<tr><td>${esc(a.name)}</td><td>${a.need}</td><td class="${a.have >= a.need ? 'ok' : 'ng'}">${a.have >= a.need ? '✓' : '✗'} ${a.have}</td></tr>`).join('')}
      </tbody></table>
      <p class="muted small">已排除待審題、法規已修訂題及不適用應考日期版本的官方題，共 ${excluded} 題。</p>
      ${full ? `<p>倒數計時開始後可跳題、標記，關閉 App 也會保留進度；時間到會自動交卷。</p>
        <button class="btn gold big" data-act="start-full" data-testid="start-mock">開始正式模擬考</button>`
    : `<p class="notice ng" data-testid="mock-insufficient">目前可用題量不足以組成符合官方規則的完整模擬考。</p>
        ${singleOk.length ? `<p class="small">可先依官方題數與時間進行單節模擬：</p>${singleOk.map((sec) => `<button class="btn gold big" data-act="start-single" data-sec="${sec.id}" data-testid="start-single-${sec.id}">單節模擬：${esc(sec.name)}（${sec.count}題／${sec.minutes}分鐘）</button>`).join('')}` : ''}
        <p class="small">匯入官方題庫後即可組成完整模擬考，或改做短測驗：</p>
        <a class="btn big" href="#/subject/${id}" data-testid="goto-short">前往短測驗</a>`}
    </section>`;
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'start-full') {
      const m = buildMock(id);
      if (m.lack.length) return toast('題量不足：' + m.lack.join('；'));
      const s = await createExam(id, 'exam', m.sections, `${subj.short}｜正式模擬考`);
      go(`#/exam/${s.id}`);
    } else if (b.dataset.act === 'start-single') {
      const m = buildMock(id, [b.dataset.sec]);
      const s = await createExam(id, 'exam', m.sections, `${subj.short}｜單節模擬（${m.sections[0].name}）`, { partial: true });
      go(`#/exam/${s.id}`);
    }
  };
}

/** 交出目前這一節；若是最後一節則結算 */
async function submitSection(s, auto) {
  const sec = s.sections[s.cur];
  if (sec.submittedAt) return;
  sec.submittedAt = auto && sec.deadline ? Math.min(now(), sec.deadline) : now();
  sec.auto = !!auto;
  if (s.cur < s.sections.length - 1) { s.status = 'between'; await db.put('sessions', s); }
  else await finalizeExam(s);
}

/** 未合格時顯示距離合格的差距（分數與約需多答對幾題） */
function passGapHtml(s) {
  const r = s.result; const subj = subjectOf(s.subject); const rule = subj.exam.pass;
  if (!r || r.passed !== false || s.kind === 'short') return '';
  const items = [];
  if (rule.type === 'single') {
    const sec = r.sections[0]; const gap = round2(rule.min - sec.score); const per = sec.pointsPer || (sec.fullScore / sec.total);
    items.push(`距合格還差 <b>${gap}</b> 分，約再答對 <b>${Math.ceil(gap / per)}</b> 題`);
  } else {
    const total = round2(r.sections.reduce((a, x) => a + x.score, 0));
    if (total < rule.total) items.push(`二科合計距 ${rule.total} 分還差 <b>${round2(rule.total - total)}</b> 分`);
    for (const x of r.sections) if (x.score < rule.eachMin) { const per = x.pointsPer || (x.fullScore / x.total); items.push(`${esc(x.name)}距 ${rule.eachMin} 分還差 <b>${round2(rule.eachMin - x.score)}</b> 分，約再答對 <b>${Math.ceil((rule.eachMin - x.score) / per)}</b> 題`); }
  }
  return items.length ? `<p class="notice gap" data-testid="pass-gap">${items.join('；')}。</p>` : '';
}

function passVerdict(s, secResults) {
  const subj = subjectOf(s.subject);
  if (s.kind === 'short') return { passed: null, text: '短測驗不判定合格，僅供練習參考。' };
  const rule = subj.exam.pass;
  if (rule.type === 'single') {
    const sc = secResults[0].score;
    return { passed: sc >= rule.min, text: `合格標準：${rule.min} 分以上。本次 ${sc} 分。` };
  }
  if (s.partial) {
    const sc = secResults[0].score;
    return { passed: null, text: `單節模擬：本節 ${sc} 分（${sc >= rule.eachMin ? '已達' : '未達'}單科最低 ${rule.eachMin} 分）。正式合格須二科合計 ${rule.total} 分以上且任一科不低於 ${rule.eachMin} 分，本次僅完成一節，無法判定整體合格。` };
  }
  const total = round2(secResults.reduce((a, r) => a + r.score, 0));
  const each = secResults.every((r) => r.score >= rule.eachMin);
  return { passed: total >= rule.total && each, total, text: `合格標準：二科合計 ${rule.total} 分以上，且任一科不低於 ${rule.eachMin} 分。本次合計 ${total} 分${each ? '' : '，有科目低於 ' + rule.eachMin + ' 分'}。` };
}

async function finalizeExam(s) {
  if (s.status === 'done') return;
  const secResults = [];
  const ops = [];
  for (const sec of s.sections) {
    let correct = 0;
    for (const qid of sec.qids) {
      const q = S.q.get(qid); if (!q) continue;
      const chosen = s.answers[qid];
      const ok = isRight(q, chosen);
      if (ok) correct++;
      const st = S.stats.get(qid) || { qid, subject: q.subject, part: q.part, chapter: q.chapter, attempts: 0, correct: 0, wrongCount: 0, inWrong: false };
      st.attempts++; st.lastTs = now(); st.lastCorrect = ok;
      if (ok) st.correct++; else { st.wrongCount++; delete st.review; if (!st.inWrong) { st.inWrong = true; st.wrongAddedTs = now(); } }
      S.stats.set(qid, st);
      ops.push(['qstats', st], ['attempts', { qid, subject: q.subject, ts: now(), chosen: chosen ?? null, correct: ok, mode: s.kind, sessionId: s.id }]);
      if (chosen !== null && chosen !== undefined) addDaily(q.subject, 1);
    }
    const used = ((sec.submittedAt || now()) - sec.startedAt) / 1000;
    secResults.push({ id: sec.id, name: sec.name, correct, total: sec.qids.length, score: round2(Math.min(sec.fullScore, correct * sec.pointsPer)), fullScore: sec.fullScore, usedSec: used, auto: sec.auto });
  }
  const v = passVerdict(s, secResults);
  const correct = secResults.reduce((a, r) => a + r.correct, 0);
  const total = secResults.reduce((a, r) => a + r.total, 0);
  s.result = { sections: secResults, passed: v.passed, passText: v.text, correct, total, accuracy: pct(correct, total), usedSec: secResults.reduce((a, r) => a + r.usedSec, 0) };
  s.status = 'done'; s.finishedAt = now();
  ops.push(['sessions', s]);
  await db.putMany(ops);
}

/** 開啟 App 時檢查進行中的測驗是否已到期 → 自動交卷 */
async function sweepExpired() {
  const all = await db.getAll('sessions');
  const notes = [];
  for (const s of all) {
    if (s.kind === 'practice' || s.status !== 'active') continue;
    const sec = s.sections[s.cur];
    if (sec.deadline && now() >= sec.deadline && !sec.submittedAt) {
      await submitSection(s, true);
      notes.push(s.status === 'done' ? `「${s.title}」時間已到，已自動交卷` : `「${s.title}」${sec.name} 時間已到，已自動交卷`);
    }
  }
  if (notes.length) toast(notes.join('；'), 4000);
}

async function renderExam(sid) {
  let s = await db.get('sessions', sid);
  if (!s) return go('#/');
  if (s.status === 'done') return go(`#/result/${sid}`);
  const subj = subjectOf(s.subject);
  setTitle(s.kind === 'short' ? '短測驗' : '模擬考');
  if (s.status === 'between') {
    const prev = s.sections[s.cur]; const next = s.sections[s.cur + 1];
    view().innerHTML = `<section class="card center">
      <h1 class="page-title">${esc(prev.name)} 已交卷</h1>
      ${prev.auto ? '<p class="notice ng">時間到，系統已自動交卷。</p>' : ''}
      <p>下一節：<b>${esc(next.name)}</b>（${next.qids.length} 題／${Math.round(next.durationSec / 60)} 分鐘）</p>
      <p class="muted small">按下開始後才起算本節時間。全部節次結束後顯示成績、正解與詳解。</p>
      <button class="btn gold big" data-act="next-section" data-testid="next-section">開始${esc(next.name)}</button></section>`;
    view().onclick = async (e) => {
      if (!e.target.closest('[data-act="next-section"]')) return;
      startSection(s, s.cur + 1); await db.put('sessions', s); renderExam(sid);
    };
    return;
  }
  const sec = s.sections[s.cur];
  if (sec.deadline && now() >= sec.deadline) { await submitSection(s, true); toast('時間到，已自動交卷'); return renderExam(sid); }
  let idx = s.pos[s.cur] || 0;
  let gridOpen = false;
  // 每題作答時間：題目顯示期間累計到 s.qTime（毫秒）；單次最多計 15 分鐘，避免裝置休眠時誤計
  s.qTime = s.qTime || {};
  let shownAt = now();
  const spend = () => {
    const qid = sec.qids[idx]; const d = Math.min(now() - shownAt, 15 * 60e3);
    if (qid && d > 0 && !document.hidden) s.qTime[qid] = (s.qTime[qid] || 0) + d;
    shownAt = now();
  };
  const onVis = () => { if (document.hidden) { spend(); s.pos[s.cur] = idx; db.put('sessions', s); } else shownAt = now(); };
  document.addEventListener('visibilitychange', onVis);
  S.onLeave = async () => { document.removeEventListener('visibilitychange', onVis); spend(); s.pos[s.cur] = idx; await db.put('sessions', s); };
  const draw = () => {
    const q = S.q.get(sec.qids[idx]);
    const chosen = s.answers[q.id];
    const answered = sec.qids.filter((x) => s.answers[x] !== undefined).length;
    view().innerHTML = `
      <div class="exam-bar">
        <div><b>${esc(subj.short)}</b><small>${esc(sec.name)}</small></div>
        <div class="clock ${sec.deadline ? '' : 'up'}" data-testid="countdown" aria-live="off">${sec.deadline ? '剩餘 ' : '已用 '}<b data-countdown>--:--</b></div>
        <button class="btn small gold" data-act="submit-exam" data-testid="submit-exam">交卷</button>
      </div>
      <div class="exam-sub"><button class="link" data-act="grid" data-testid="grid-toggle">題號 ${idx + 1} / ${sec.qids.length} ▾</button><span>已答 ${answered}・標記 ${sec.qids.filter((x) => s.flags[x]).length}</span></div>
      ${sec.deadline && S.settings.pacing !== false ? '<p class="pace-line" data-testid="pace" aria-live="off"></p>' : ''}
      ${gridOpen ? `<div class="grid" data-testid="grid"><p class="legend small"><span class="g ans">✓ 已作答</span><span class="g flag">⚑ 標記</span><span class="g">○ 未作答</span></p>
        <div class="grid-nums">${sec.qids.map((x, i) => `<button class="g ${s.answers[x] !== undefined ? 'ans' : ''} ${s.flags[x] ? 'flag' : ''} ${i === idx ? 'cur' : ''}" data-act="jump" data-i="${i}" aria-label="第${i + 1}題 ${s.answers[x] !== undefined ? '已作答' : '未作答'}${s.flags[x] ? ' 已標記' : ''}">${s.flags[x] ? '⚑' : s.answers[x] !== undefined ? '✓' : '○'}${i + 1}</button>`).join('')}</div></div>` : ''}
      <article class="question card" data-qid="${q.id}">
        <div class="q-tags"><span class="tag">第 ${idx + 1} 題</span>${sourceBadge(q.sourceType)}<span class="tag">${esc(q.chapter)}</span>${s.flags[q.id] ? '<span class="tag flag">⚑ 已標記</span>' : ''}</div>
        <p class="stem">${esc(q.stem)}</p>
        ${optionsHtml(q, { chosen, revealed: false, name: 'ans' })}
      </article>
      <div class="action-bar three">
        <button class="btn" data-act="prev" ${idx === 0 ? 'disabled' : ''}>‹ 上一題</button>
        <button class="btn" data-act="flag" aria-pressed="${!!s.flags[q.id]}" data-testid="flag">${s.flags[q.id] ? '⚑ 取消標記' : '⚐ 標記'}</button>
        <button class="btn primary" data-act="next" data-testid="exam-next" ${idx >= sec.qids.length - 1 ? 'disabled' : ''}>下一題 ›</button>
      </div>`;
    tick();
  };
  const tick = () => {
    const el = document.querySelector('[data-countdown]');
    if (!el) return;
    if (sec.deadline) {
      const left = (sec.deadline - now()) / 1000;
      el.textContent = fmtClock(left);
      const pe = document.querySelector('[data-pace]') || document.querySelector('[data-testid="pace"]');
      if (pe) { const p = paceInfo(s, sec); pe.textContent = p.text; pe.className = `pace-line ${p.cls}`; }
      el.parentElement.classList.toggle('urgent', left <= 300);
      if (left <= 0) { clearInterval(S.timer); S.timer = null; spend(); S.onLeave = null; document.removeEventListener('visibilitychange', onVis); submitSection(s, true).then(() => { toast('時間到，已自動交卷', 3500); renderExam(sid); }); }
    } else el.textContent = fmtClock((now() - sec.startedAt) / 1000);
  };
  const save = () => { s.pos[s.cur] = idx; return db.put('sessions', s); };
  draw();
  S.timer = setInterval(tick, 1000);
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    const qid = sec.qids[idx];
    if (act === 'ans') { spend(); s.answers[qid] = Number(b.dataset.i); await save(); draw(); }
    else if (act === 'next' && idx < sec.qids.length - 1) { spend(); idx++; await save(); draw(); window.scrollTo(0, 0); }
    else if (act === 'prev' && idx > 0) { spend(); idx--; await save(); draw(); window.scrollTo(0, 0); }
    else if (act === 'flag') { if (s.flags[qid]) delete s.flags[qid]; else s.flags[qid] = true; await save(); draw(); }
    else if (act === 'grid') { gridOpen = !gridOpen; draw(); }
    else if (act === 'jump') { spend(); idx = Number(b.dataset.i); gridOpen = false; await save(); draw(); window.scrollTo(0, 0); }
    else if (act === 'submit-exam') {
      const un = sec.qids.filter((x) => s.answers[x] === undefined).length;
      const fl = sec.qids.filter((x) => s.flags[x]).length;
      const last = s.cur >= s.sections.length - 1;
      if (!confirm(`確定要交卷嗎？\n${un ? `尚有 ${un} 題未作答。` : '已全部作答。'}${fl ? `\n有 ${fl} 題標記。` : ''}${last ? '' : '\n交卷後將進入下一節。'}`)) return;
      clearInterval(S.timer); S.timer = null;
      spend(); S.onLeave = null; document.removeEventListener('visibilitychange', onVis);
      await submitSection(s, false);
      renderExam(sid);
    }
  };
}

// ---------- 成績 ----------
async function renderResult(sid) {
  const s = await db.get('sessions', sid);
  if (!s) return go('#/records');
  if (s.status !== 'done') return go(s.kind === 'practice' ? `#/practice/${sid}` : `#/exam/${sid}`);
  const subj = subjectOf(s.subject);
  setTitle('成績');
  let rows; let head; let qids;
  if (s.kind === 'practice') {
    qids = s.qids.filter((x) => s.answers[x]);
    const correct = qids.filter((x) => s.answers[x].correct).length;
    head = `<div class="score-big"><b data-testid="accuracy">${pct(correct, qids.length)}%</b><small>正確率</small></div>
      <div class="stat-row"><div><b>${correct}/${qids.length}</b><small>答對題數</small></div><div><b>${fmtDur(s.elapsedMs / 1000)}</b><small>作答用時</small></div><div><b>${s.mode === 'wrong' ? '錯題重練' : s.mode === 'review' ? '間隔複習' : s.mode === 'sprint' ? '考前衝刺' : s.mode === 'similar' ? '相似題' : s.mode === 'fav' ? '收藏' : s.mode === 'weak' ? '弱點練習' : s.mode === 'search' ? '搜尋結果' : '分類練習'}</b><small>模式</small></div></div>
      ${s.mode === 'wrong' ? `<p class="notice ok">本次移出錯題本 ${qids.filter((x) => s.answers[x].removed).length} 題（已排入 1 天後複習），仍待重練 ${wrongList(s.subject).length} 題。</p>` : ''}
      ${s.mode === 'review' ? `<p class="notice ok" data-testid="review-result">複習答對 ${correct} 題，已排入下一次複習或完成記憶；答錯的題目已加回錯題本。</p>` : ''}`;
    rows = qids.map((x) => ({ q: S.q.get(x), chosen: s.answers[x].chosen }));
  } else {
    const r = s.result;
    qids = s.sections.flatMap((x) => x.qids);
    head = `<div class="score-big ${r.passed === true ? 'pass' : r.passed === false ? 'fail' : ''}">
        ${r.sections.length === 1 ? `<b data-testid="score">${r.sections[0].score}</b><small>分（滿分 ${r.sections[0].fullScore}）</small>` : `<b data-testid="score">${round2(r.sections.reduce((a, x) => a + x.score, 0))}</b><small>二科合計</small>`}
        ${r.passed === true ? '<span class="pass-tag" data-testid="verdict">✓ 合格</span>' : r.passed === false ? '<span class="pass-tag fail" data-testid="verdict">✗ 未合格</span>' : ''}
      </div>
      <p class="small center">${esc(r.passText)}</p>
      ${passGapHtml(s)}
      <table class="tbl"><thead><tr><th>節次</th><th>答對</th><th>得分</th><th>用時</th></tr></thead><tbody>
      ${r.sections.map((x) => `<tr><td>${esc(x.name)}${x.auto ? '<br><small class="ng">時間到自動交卷</small>' : ''}</td><td>${x.correct}/${x.total}</td><td>${x.score}</td><td>${fmtDur(x.usedSec)}</td></tr>`).join('')}
      </tbody></table>
      <div class="stat-row"><div><b>${r.accuracy}%</b><small>正確率</small></div><div><b>${fmtDur(r.usedSec)}</b><small>總用時</small></div><div><b>${qids.length - qids.filter((x) => s.answers[x] !== undefined).length}</b><small>未作答</small></div></div>
      <p class="muted small">答錯與未作答題目已於交卷後加入「${esc(subj.short)}」錯題本。</p>`;
    rows = qids.map((x) => ({ q: S.q.get(x), chosen: s.answers[x] }));
  }
  rows = rows.filter((r) => r.q);
  const chap = {};
  for (const r of rows) { const k = r.q.chapter; chap[k] = chap[k] || { c: 0, t: 0 }; chap[k].t++; if (isRight(r.q, r.chosen)) chap[k].c++; }
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › <a href="#/records">紀錄</a> › 成績</div>
    <h1 class="page-title">${esc(s.title)}</h1>
    <p class="muted small">${fmtDate(s.createdAt)} 開始・${fmtDate(s.finishedAt)} 完成</p>
    <section class="card result-head">${head}</section>
    ${s.kind !== 'practice' ? timeAnalysisHtml(s) : ''}
    <section class="card"><h2>各章節表現</h2><table class="tbl"><thead><tr><th>章節</th><th>答對</th><th>正確率</th></tr></thead><tbody>
      ${Object.entries(chap).sort((a, b) => pct(a[1].c, a[1].t) - pct(b[1].c, b[1].t)).map(([k, v]) => `<tr><td>${esc(k)}${pct(v.c, v.t) < 70 ? `<br><a class="small" href="#/weak/${s.subject}/${encodeURIComponent(k)}" data-testid="result-weak">練習這章 ›</a>` : ''}</td><td>${v.c}/${v.t}</td><td class="${pct(v.c, v.t) >= 70 ? 'ok' : 'ng'}">${pct(v.c, v.t)}%</td></tr>`).join('')}</tbody></table></section>
    <section class="card"><h2>作答紀錄與詳解</h2>
      <p class="legend small"><span class="ok">✓ 答對</span>　<span class="ng">✗ 答錯</span>　<span class="muted">○ 未作答</span></p>
      <div class="review">${rows.map((r, i) => {
    const st = r.chosen === undefined || r.chosen === null ? 'skip' : isRight(r.q, r.chosen) ? 'ok' : 'ng';
    return `<details class="rv ${st}" data-testid="review-item"><summary><span class="rv-mark">${st === 'ok' ? '✓ 答對' : st === 'ng' ? '✗ 答錯' : '○ 未作答'}</span><span class="rv-t">${i + 1}. ${esc(r.q.stem)}</span></summary>
      ${qHeader(r.q)}${optionsHtml(r.q, { chosen: r.chosen, revealed: true, name: 'none' })}${explainHtml(r.q, r.chosen)}</details>`;
  }).join('')}</div></section>
    <div class="action-bar"><a class="btn" href="#/subject/${s.subject}">回科目</a>${wrongList(s.subject).length ? `<a class="btn primary" href="#/wrong/${s.subject}">重練錯題</a>` : ''}</div>`;
}

// ---------- 申論題分析與解答 ----------
function essayCount(subjectId) { return (S.essays || []).filter((e) => e.subject === subjectId).length; }
async function loadEssays() {
  if (!S.catalog.essays) { S.essays = []; return; }
  try {
    const r = await fetch(S.catalog.essays);
    if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    S.essays = d.essays || []; S.essayNotes = d.notes || {};
    await db.kvSet('essays', { essays: S.essays, notes: S.essayNotes });
  } catch (e) { console.warn('申論題載入失敗，改用本機副本', e); const d = (await db.kvGet('essays')) || {}; S.essays = d.essays || []; S.essayNotes = d.notes || {}; }
}
/** 極簡 Markdown：### 標題、- 項目、1. 編號、| 表格 |、**粗體**；內容一律先跳脫 */
function mdHtml(text) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const out = []; let list = null; let table = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } if (table) { out.push(`${table[0].length > 2 ? '<p class="muted small tbl-hint">↔ 表格可左右滑動查看</p>' : ''}<div class="tbl-wrap"><table class="tbl essay-tbl"><thead><tr>${table[0].map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${table.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); table = null; } };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) { close(); continue; }
    if (line.startsWith('|')) {
      const cells = line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
      if (list) { out.push(`</${list}>`); list = null; }
      (table = table || []).push(cells); continue;
    }
    let m;
    if ((m = line.match(/^#{2,4}\s+(.*)$/))) { close(); out.push(`<h3>${inline(m[1])}</h3>`); continue; }
    if ((m = line.match(/^-\s+(.*)$/)) || (m = line.match(/^\d+\.\s+(.*)$/))) {
      const tag = /^\d+\./.test(line) ? 'ol' : 'ul';
      if (table) close();
      if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline(m[1])}</li>`); continue;
    }
    close(); out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join('');
}
function essayLegalHtml(e) {
  if (!e.legalBasis || !e.legalBasis.length) return '';
  return `<div class="legal"><b>法規依據</b><ul>${e.legalBasis.map((b) => `<li>${b.url ? `<a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.text)}</a>` : esc(b.text)}</li>`).join('')}</ul><small>查核日期：${esc(e.checkedDate || '')}（全國法規資料庫）</small></div>`;
}
async function renderEssays(subjectId) {
  const subj = subjectOf(subjectId);
  if (!subj) return go('#/');
  if (!S.essays || !S.essays.length) await loadEssays();
  setTitle('申論題');
  const list = S.essays.filter((e) => e.subject === subjectId);
  const drafts = await Promise.all(list.map((e) => db.kvGet('essayDraft:' + e.id)));
  const papers = [...new Set(list.map((e) => `${e.period}｜${e.paper}`))];
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › <a href="#/subject/${subjectId}">${esc(subj.short)}</a> › 申論題</div>
    <h1 class="page-title">申論題分析與解答</h1>
    <p class="muted small">${esc((S.essayNotes || {})[subjectId] || '')}</p>
    ${list.length ? '' : '<section class="card center"><p class="empty">本科目前沒有申論題。</p></section>'}
    ${papers.map((pk) => {
      const items = list.filter((e) => `${e.period}｜${e.paper}` === pk);
      return `<section class="card"><h2>${esc(items[0].paper)}</h2><p class="muted small">${esc(items[0].period)}${items[0].code ? `・試題代號 ${esc(items[0].code)}` : ''}</p>
        ${items.map((e) => { const d = drafts[list.indexOf(e)]; return `<a class="row-link essay-row" href="#/essay/${esc(e.id)}" data-testid="essay-item"><span><b>${esc(e.no)}、</b>${esc(e.prompt.slice(0, 46))}…</span><span class="muted small">${e.points ? `${e.points} 分` : ''}${d ? '・✎ 已擬答' : ''} ›</span></a>`; }).join('')}
      </section>`;
    }).join('')}`;
}
async function renderEssay(id) {
  if (!S.essays || !S.essays.length) await loadEssays();
  const e = S.essays.find((x) => x.id === id);
  if (!e) return go('#/');
  const subj = subjectOf(e.subject);
  setTitle('申論題');
  const list = S.essays.filter((x) => x.subject === e.subject);
  const i = list.indexOf(e);
  const draft = (await db.kvGet('essayDraft:' + id)) || '';
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › <a href="#/subject/${e.subject}">${esc(subj.short)}</a> › <a href="#/essays/${e.subject}">申論題</a></div>
    <article class="card essay" data-testid="essay">
      <div class="q-tags">${sourceBadge(e.sourceType || 'official_past')}<span class="tag">${esc(e.paper)}</span><span class="tag muted">${esc(e.period)} 申論題${esc(e.no)}</span>${e.points ? `<span class="tag">${e.points} 分</span>` : ''}</div>
      <p class="essay-prompt">${esc(e.prompt)}</p>
      ${e.url ? `<p class="small"><a href="${esc(e.pdf || e.url)}" target="_blank" rel="noopener">考選部試題 PDF</a>・<a href="${esc(e.url)}" target="_blank" rel="noopener">考選部考畢試題查詢</a></p>` : '<p class="muted small">本題為本站依測驗範圍編寫的原創申論題，非官方試題。</p>'}
      <h3>我的擬答</h3>
      <textarea class="essay-draft" rows="7" placeholder="先寫下作答大綱或完整擬答，只會存在這台裝置。" data-testid="essay-draft">${esc(draft)}</textarea>
      <p class="muted small" id="draft-state">${draft ? '已存在本機' : '輸入後自動儲存在本機'}</p>
      <details class="essay-sec" data-testid="essay-analysis"><summary>出題分析與作答架構</summary><ul>${e.analysis.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>
      <details class="essay-sec" data-testid="essay-answer"><summary>參考解答 <span class="label">${esc(e.label || '編寫解答')}</span></summary><div class="essay-answer">${mdHtml(e.answer)}</div>
        ${essayLegalHtml(e)}<p class="muted small">${e.sourceType === 'original' ? '題目與參考解答皆為本站編寫' : '參考解答為本站編寫，考選部不公布申論題標準答案'}；涉及時事或法規的內容以查核日期當時為準。</p></details>
    </article>
    <div class="action-bar">${i > 0 ? `<a class="btn" href="#/essay/${esc(list[i - 1].id)}">上一題</a>` : `<a class="btn" href="#/essays/${e.subject}">回列表</a>`}${i < list.length - 1 ? `<a class="btn primary" href="#/essay/${esc(list[i + 1].id)}" data-testid="essay-next">下一題</a>` : `<a class="btn primary" href="#/essays/${e.subject}">回列表</a>`}</div>`;
  let t = null;
  view().querySelector('.essay-draft').addEventListener('input', (ev) => {
    clearTimeout(t);
    const v = ev.target.value;
    t = setTimeout(async () => { await db.kvSet('essayDraft:' + id, v); const st = document.getElementById('draft-state'); if (st) st.textContent = '已儲存在本機'; }, 400);
  });
}

// ---------- 題目搜尋 ----------
function searchText(q) {
  if (!q._search) {
    const parts = [q.stem, ...(q.options || []), q.explanation, q.trap, q.chapter, q.official?.period, q.official?.subjectPart,
      q.official?.originalNo ? `第${q.official.originalNo}題` : '', ...(q.official?.alsoIn || []).map((a) => a.period),
      ...(q.legalBasis || []).map((b) => b.text), q.currentRule?.note];
    q._search = normText(parts.filter(Boolean).join(' '));
  }
  return q._search;
}
/** 關鍵字（空白分隔，需全部符合）＋科目篩選 */
function searchQuestions(query, subjectId) {
  const terms = String(query).split(/[\s　]+/).map(normText).filter(Boolean);
  if (!terms.length) return [];
  const out = [];
  for (const q of S.q.values()) {
    if (q.status === 'pending' || (subjectId && q.subject !== subjectId)) continue;
    const t = searchText(q);
    if (terms.every((x) => t.includes(x))) out.push(q);
  }
  // 題幹符合者優先
  const inStem = (q) => terms.every((x) => normText(q.stem).includes(x)) ? 0 : 1;
  return out.sort((a, b) => inStem(a) - inStem(b) || (a.sourceType + a.id).localeCompare(b.sourceType + b.id, 'zh-Hant', { numeric: true }));
}
function highlight(text, query) {
  let html = esc(text);
  for (const t of String(query).split(/[\s　]+/).filter(Boolean).sort((a, b) => b.length - a.length)) {
    const e = esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (e) html = html.replace(new RegExp(e, 'gi'), (m) => `<mark>${m}</mark>`);
  }
  return html;
}
async function renderSearch(qs) {
  setTitle('搜尋題目');
  const params = new URLSearchParams(qs);
  const query = params.get('q') || ''; const subj = params.get('s') || '';
  const results = query ? searchQuestions(query, subj) : [];
  const shown = results.slice(0, 100);
  // 練習場次以單一科目為單位：未指定科目時，練習第一筆結果所屬科目的符合題目
  const practiceSubj = subj || results[0]?.subject;
  const practiceIds = results.filter((q) => q.subject === practiceSubj).slice(0, 200).map((q) => q.id);
  view().innerHTML = `<h1 class="page-title">搜尋題目</h1>
    <form id="search-form" class="form card" role="search">
      <label class="field">關鍵字（可輸入多個，以空白分隔）<input type="search" name="q" value="${esc(query)}" placeholder="例：信託監察人、第64條、復效" data-testid="search-input" enterkeyhint="search"></label>
      <label class="field">科目<select name="s"><option value="">全部科目</option>${S.catalog.subjects.map((x) => `<option value="${x.id}" ${x.id === subj ? 'selected' : ''}>${esc(x.short)}</option>`).join('')}</select></label>
      <button class="btn primary" type="submit" data-testid="search-submit">搜尋</button>
      <p class="muted small">搜尋範圍：題幹、選項、詳解、法規依據、章節、期別與原題號。</p>
    </form>
    ${query ? `<p class="small" data-testid="search-count">找到 <b>${results.length}</b> 題${results.length > 100 ? '（顯示前 100 題）' : ''}</p>
      ${results.length ? `<button class="btn" data-act="practice-all" data-testid="search-practice">練習${!subj && practiceIds.length < results.length ? `「${esc(subjectOf(practiceSubj).short)}」的` : '這'} ${practiceIds.length} 題</button>` : ''}
      <div class="search-results">${shown.map((q) => `<article class="card search-hit" data-testid="search-hit">
        ${qHeader(q)}
        <p>${highlight(q.stem, query)}</p>
        <p class="small muted">${subjectOf(q.subject)?.icon || ''} ${esc(subjectOf(q.subject)?.short || '')}</p>
        <button class="btn small" data-act="practice-one" data-id="${esc(q.id)}">練習這題</button>
      </article>`).join('')}</div>` : ''}`;
  document.getElementById('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const p = new URLSearchParams(); if (fd.get('q')) p.set('q', fd.get('q')); if (fd.get('s')) p.set('s', fd.get('s'));
    go(`#/search?${p.toString()}`);
  });
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'practice-all') {
      const s = await startPractice(practiceSubj, 'search', practiceIds, `${subjectOf(practiceSubj).short}｜搜尋「${query}」`);
      go(`#/practice/${s.id}`);
    } else if (b.dataset.act === 'practice-one') {
      const q = S.q.get(b.dataset.id);
      const s = await startPractice(q.subject, 'search', [q.id], `${subjectOf(q.subject).short}｜搜尋「${query}」`);
      go(`#/practice/${s.id}`);
    }
  };
  if (!query) document.querySelector('[data-testid="search-input"]').focus();
}

// ---------- 錯題本與收藏 ----------
async function renderWrong(subjectId) {
  setTitle('錯題本');
  if (!subjectId) {
    const total = wrongList().length;
    const due = reviewList();
    const upcoming = upcomingReviews();
    view().innerHTML = `<h1 class="page-title">重練錯題</h1>
      ${due.length ? `<section class="card review-card" data-testid="review-card"><h2>🔁 今日間隔複習 <b data-testid="review-total">${due.length}</b> 題</h2>
        <p class="muted small">曾經答錯、重練已答對的題目，在第 1、3、7 天各再出一次，三次都答對就算真正記住。</p>
        ${S.catalog.subjects.map((x) => { const n = reviewList(x.id).length; return n ? `<button class="row-link btn-row" data-review="${x.id}" data-testid="review-${x.id}"><span>${x.icon} ${esc(x.short)}</span><b>複習 ${n} 題 ›</b></button>` : ''; }).join('')}</section>` : ''}
      ${total === 0 ? '<section class="card center"><p class="empty" data-testid="no-wrong">目前沒有待重練的錯題</p><a class="btn" href="#/">去練習</a></section>' : ''}
      <p class="muted small">待重練共 <b data-testid="wrong-page-total">${total}</b> 題。重練答對即移出錯題本，並排入 1、3、7 天後的間隔複習；複習或之後練習再答錯，會自動加回錯題本。${upcoming.length ? `目前排程中的複習共 ${upcoming.length} 題。` : ''}</p>
      ${S.catalog.subjects.map((s) => { const n = wrongList(s.id).length; return `<a class="card row-link" href="#/wrong/${s.id}" data-testid="wrong-subject-${s.id}"><span>${s.icon} ${esc(s.name)}</span><b>${n} 題 ›</b></a>`; }).join('')}`;
    view().onclick = async (e) => {
      const b = e.target.closest('[data-review]'); if (!b) return;
      const sid = b.dataset.review; const list = reviewList(sid);
      if (!list.length) return;
      const ss = await startPractice(sid, 'review', shuffle(list).map((q) => q.id), `${subjectOf(sid).short}｜間隔複習`);
      go(`#/practice/${ss.id}`);
    };
    return;
  }
  const subj = subjectOf(subjectId);
  const list = wrongList(subjectId);
  const chapters = subj.parts.flatMap((p) => p.chapters.map((c) => ({ p, c, n: list.filter((q) => q.part === p.id && q.chapter === c).length }))).filter((x) => x.n);
  const extra = [...new Set(list.map((q) => q.chapter))].filter((c) => !chapters.some((x) => x.c === c)).map((c) => ({ p: null, c, n: list.filter((q) => q.chapter === c).length }));
  view().innerHTML = `<div class="crumb"><a href="#/wrong">錯題本</a> › ${esc(subj.short)}</div>
    <h1 class="page-title">${subj.icon} ${esc(subj.short)} 錯題本</h1>
    ${reviewList(subjectId).length ? `<button class="btn big" data-act="review" data-testid="review-subject">🔁 今日間隔複習 ${reviewList(subjectId).length} 題</button>` : ''}
    ${list.length ? `<p>待重練 <b data-testid="wrong-subject-count">${list.length}</b> 題</p>
      <button class="btn primary big" data-act="all" data-testid="retrain-all">重練本科全部錯題</button>
      ${(() => { const r = reasonStats(subjectId); return `<section class="card" data-testid="reason-card"><h2>錯題原因</h2>
        ${r.tagged ? `<p class="small">已標記 ${r.tagged} / ${r.total} 題，最多的是 <b data-testid="reason-top">${WRONG_REASONS[r.top]}</b>：${esc(reasonAdvice(r.top))}</p>
        ${Object.entries(WRONG_REASONS).filter(([k]) => r.c[k]).map(([k, v]) => `<button class="row-link btn-row" data-act="reason" data-r="${k}" data-testid="reason-filter-${k}"><span>${v}</span><b>${r.c[k]} 題 ›</b></button>`).join('')}`
        : '<p class="small muted">答錯時在詳解上方點選原因（觀念不懂、記錯數字、看錯題目、粗心），這裡會統計並可依原因重練。</p>'}</section>`; })()}
      <section class="card"><h2>依章節重練</h2>${[...chapters, ...extra].map((x) => `<button class="row-link btn-row" data-act="chap" data-c="${esc(x.c)}"><span>${x.p ? esc(x.p.name) + '・' : ''}${esc(x.c)}</span><b>${x.n} 題 ›</b></button>`).join('')}</section>
      <section class="card"><h2>錯題清單</h2><ul class="wrong-list">${list.map((q) => `<li><span class="tag">${esc(q.chapter)}</span>${S.stats.get(q.id).wrongReason ? ` <span class="tag flag">${WRONG_REASONS[S.stats.get(q.id).wrongReason]}</span>` : ''} ${esc(q.stem)}<small class="muted">累計答錯 ${S.stats.get(q.id).wrongCount} 次</small></li>`).join('')}</ul></section>`
    : '<section class="card center"><p class="empty" data-testid="no-wrong">目前沒有待重練的錯題</p></section>'}`;
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'review') {
      const rs = await startPractice(subjectId, 'review', shuffle(reviewList(subjectId)).map((q) => q.id), `${subj.short}｜間隔複習`);
      go(`#/practice/${rs.id}`); return;
    }
    const qs = b.dataset.act === 'chap' ? list.filter((q) => q.chapter === b.dataset.c) : b.dataset.act === 'reason' ? list.filter((q) => S.stats.get(q.id)?.wrongReason === b.dataset.r) : list;
    const s = await startPractice(subjectId, 'wrong', shuffle(qs).map((q) => q.id), `${subj.short}｜錯題重練${b.dataset.act === 'chap' ? `（${b.dataset.c}）` : b.dataset.act === 'reason' ? `（${WRONG_REASONS[b.dataset.r]}）` : ''}`);
    go(`#/practice/${s.id}`);
  };
}

async function renderFav(subjectId) {
  const subj = subjectOf(subjectId);
  setTitle('收藏');
  const list = [...S.q.values()].filter((q) => q.subject === subjectId && q.status !== 'pending' && S.favs.has(q.id));
  view().innerHTML = `<div class="crumb"><a href="#/subject/${subjectId}">${esc(subj.short)}</a> › 收藏</div>
    <h1 class="page-title">☆ ${esc(subj.short)} 收藏</h1>
    ${list.length ? `<button class="btn primary big" data-act="go">練習收藏題目（${list.length} 題）</button>
      <ul class="wrong-list">${list.map((q) => `<li><span class="tag">${esc(q.chapter)}</span> ${esc(q.stem)}</li>`).join('')}</ul>`
    : '<section class="card center"><p class="empty">尚未收藏題目。練習時按「☆ 收藏」即可加入。</p></section>'}`;
  view().onclick = async (e) => {
    if (!e.target.closest('[data-act="go"]')) return;
    const s = await startPractice(subjectId, 'fav', list.map((q) => q.id), `${subj.short}｜收藏練習`);
    go(`#/practice/${s.id}`);
  };
}

// ---------- 紀錄 ----------
async function renderRecords() {
  setTitle('紀錄');
  const all = (await db.getAll('sessions')).sort((a, b) => b.createdAt - a.createdAt);
  const kindName = (s) => (s.kind === 'practice' ? (s.mode === 'wrong' ? '錯題重練' : s.mode === 'review' ? '間隔複習' : s.mode === 'sprint' ? '考前衝刺' : s.mode === 'similar' ? '相似題練習' : s.mode === 'fav' ? '收藏練習' : '分類練習') : s.kind === 'short' ? '短測驗' : s.partial ? '單節模擬' : '正式模擬考');
  const summary = (s) => {
    if (s.status !== 'done') return `<span class="tag">進行中</span> ${esc(sessionProgress(s))}`;
    if (s.kind === 'practice') { const a = Object.values(s.answers); return `正確率 ${pct(a.filter((x) => x.correct).length, a.length)}%（${a.filter((x) => x.correct).length}/${a.length}）`; }
    const r = s.result;
    return `${r.sections.map((x) => `${esc(x.name)} ${x.score} 分`).join('、')}${r.passed === true ? ' <b class="ok">✓ 合格</b>' : r.passed === false ? ' <b class="ng">✗ 未合格</b>' : ''}`;
  };
  const statRows = S.catalog.subjects.map((s) => { const c = counts(s.id); return `<tr><td>${esc(s.short)}</td><td>${c.done}/${c.total}</td><td>${c.att ? c.acc + '%' : '—'}</td><td>${c.wrong}</td></tr>`; }).join('');
  view().innerHTML = `<h1 class="page-title">作答紀錄</h1>
    <section class="card"><h2>各科統計</h2><table class="tbl"><thead><tr><th>科目</th><th>已練</th><th>正確率</th><th>錯題</th></tr></thead><tbody>${statRows}</tbody></table></section>
    ${trendHtml(all)}
    <section class="card"><h2>練習與測驗</h2>
    ${all.length ? `<ul class="records">${all.map((s) => `<li><a href="${s.status === 'done' ? `#/result/${s.id}` : sessionLink(s)}" data-testid="record-item"><b>${esc(s.title)}</b><small>${kindName(s)}・${fmtDate(s.createdAt)}</small><span>${summary(s)}</span></a></li>`).join('')}</ul>` : '<p class="empty">尚無紀錄</p>'}
    </section>`;
}

// ---------- 題庫頁 ----------
// ---------- 考試要點與報名注意事項 ----------
function renderGuide(subjectId) {
  const subs = S.catalog.subjects.filter((x) => x.guide);
  if (!subs.length) { go('#/'); return; }
  let sid = subjectId && subs.some((x) => x.id === subjectId) ? subjectId : null;
  if (!sid) { try { sid = localStorage.getItem('guideTab'); } catch { sid = null; } }
  if (!subs.some((x) => x.id === sid)) sid = subs[0].id;
  try { localStorage.setItem('guideTab', sid); } catch { /* 無痕模式等情況忽略 */ }
  const subj = subs.find((x) => x.id === sid); const g = subj.guide;
  setTitle('考試要點與報名注意事項');
  view().innerHTML = `
    <div class="crumb"><a href="#/">首頁</a> › 考試要點與報名注意事項</div>
    <h1 class="page-title">考試要點與報名注意事項</h1>
    <nav class="guide-tabs" role="tablist" aria-label="選擇科目">${subs.map((x) => `<a role="tab" href="#/guide/${x.id}" aria-selected="${x.id === sid}" class="${x.id === sid ? 'on' : ''}" data-testid="guide-tab-${x.id}">${x.icon} ${esc(x.short)}</a>`).join('')}</nav>
    <section class="card guide-head" data-testid="guide">
      <h2>${esc(subj.exam?.title || subj.name)}</h2>
      <p class="muted small">主辦：${esc(g.organizer)}</p>
    </section>
    ${g.sections.map((sec) => `<section class="card guide-sec"><h2>${esc(sec.title)}</h2><ul class="guide-list">${sec.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>`).join('')}
    <section class="card guide-src">
      <h2>資料來源</h2>
      <ul class="guide-list">${g.sources.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a></li>`).join('')}</ul>
      <p class="muted small">本頁依官方簡章整理（查核日 ${esc(g.checkedDate)}）。報名日期、費用與規則以主辦單位最新公告為準。</p>
    </section>
    <div class="guide-actions"><a class="btn" href="#/">回首頁</a><a class="btn primary" href="#/subject/${sid}">開始練習 ${esc(subj.short)}</a></div>`;
}

// ---------- 每日目標與連續天數 ----------
const GOAL_CHOICES = [10, 20, 30, 50, 100];
function dayKey(t = now()) { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
/** 作答題數依日期（及科目）累計；只計入有作答的題目 */
function addDaily(subject, n = 1, t = now()) {
  const k = dayKey(t);
  S.daily.set(k, (S.daily.get(k) || 0) + n);
  if (subject) S.daily.set(`${k}|${subject}`, (S.daily.get(`${k}|${subject}`) || 0) + n);
}
function dailyGoal() { return S.settings.dailyGoal || 30; }
function todayCount(subject) { return S.daily.get(subject ? `${dayKey()}|${subject}` : dayKey()) || 0; }
/** 連續達標天數：今天已達標從今天算起，否則從昨天往回算 */
function streakDays() {
  const goal = dailyGoal(); const d = new Date(); d.setHours(12, 0, 0, 0);
  if ((S.daily.get(dayKey(d.getTime())) || 0) < goal) d.setDate(d.getDate() - 1);
  let n = 0;
  while ((S.daily.get(dayKey(d.getTime())) || 0) >= goal) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function dailyCardHtml() {
  const goal = dailyGoal(); const done = todayCount(); const streak = streakDays();
  const sprints = S.catalog.subjects.map((x) => ({ x, p: sprintPlan(x.id) })).filter((r) => r.p && r.p.left >= 0);
  return `<section class="card daily-card" data-testid="daily-card">
    <div class="daily-row"><span><b>今日目標</b>　<b class="big" data-testid="daily-count">${done}</b> / ${goal} 題</span>
      <span class="streak" data-testid="streak" title="連續達成每日目標的天數">🔥 連續 <b>${streak}</b> 天</span></div>
    <div class="progress" role="progressbar" aria-label="今日目標進度" aria-valuenow="${Math.min(100, pct(done, goal))}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.min(100, pct(done, goal))}%"></span></div>
    <p class="small muted">${done >= goal ? '✓ 今天已達標，繼續保持！' : `還差 ${goal - done} 題達成今日目標`}・<a href="#/bank" data-testid="goal-setting">調整目標</a></p>
    ${sprints.map(({ x, p }) => `<a class="row-link" href="#/sprint/${x.id}" data-testid="home-sprint-${x.id}"><span>📅 ${esc(x.short)}・${p.left === 0 ? '<b>今天考試</b>' : `還有 <b>${p.left}</b> 天`}<small class="muted">　今日建議 ${p.perDay} 題，已練 ${p.todayDone}</small></span><b>衝刺 ›</b></a>`).join('')}
  </section>`;
}

// ---------- 考前衝刺 ----------
function dayDiff(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const exam = new Date(y, m - 1, d); const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((exam - today) / 864e5);
}
function sprintPlan(sid) {
  const date = S.settings.examDate?.[sid];
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const left = dayDiff(date);
  const qs = pool(sid);
  const unseen = qs.filter((q) => !(S.stats.get(q.id)?.attempts)).length;
  const wrong = wrongList(sid).length; const due = reviewList(sid).length;
  const remaining = unseen + wrong;
  const perDay = Math.min(150, Math.max(dailyGoal(), Math.ceil(remaining / Math.max(left, 1))));
  return { date, left, unseen, wrong, due, remaining, perDay, todayDone: todayCount(sid) };
}
/** 今日衝刺題目：到期複習 → 錯題 → 最弱章節未練或低正確率 → 其他未練 → 正確率低者 */
function sprintQids(sid, n) {
  const out = []; const seen = new Set();
  const add = (qs) => { for (const q of qs) { if (out.length >= n) return; if (!seen.has(q.id)) { seen.add(q.id); out.push(q.id); } } };
  add(shuffle(reviewList(sid)));
  add(shuffle(wrongList(sid)));
  for (const w of weakChapters(sid, 3)) add(weakPracticeQids(sid, w.chapter, n).map((id) => S.q.get(id)).filter(Boolean));
  const qs = pool(sid);
  add(shuffle(qs.filter((q) => !(S.stats.get(q.id)?.attempts))));
  add(qs.filter((q) => S.stats.get(q.id)?.attempts).sort((a, b) => { const x = S.stats.get(a.id); const y = S.stats.get(b.id); return x.correct / x.attempts - y.correct / y.attempts; }));
  return out;
}
async function startSprint(sid) {
  const subj = subjectOf(sid); if (!subj) return go('#/');
  const p = sprintPlan(sid);
  if (!p) { toast('請先在科目頁設定應考日期'); return go(`#/subject/${sid}`); }
  const n = Math.min(50, Math.max(10, p.perDay - p.todayDone || 20));
  const qids = sprintQids(sid, n);
  if (!qids.length) { toast('目前沒有可練習的題目'); return go(`#/subject/${sid}`); }
  const ss = await startPractice(sid, 'sprint', qids, `${subj.short}｜考前衝刺`);
  location.replace(`#/practice/${ss.id}`);
}
function sprintCardHtml(id) {
  const p = sprintPlan(id); const date = S.settings.examDate?.[id] || '';
  let body;
  if (!p) body = '<p class="small muted">設定應考日期後，會倒數天數，並依未練題數與錯題算出每天建議題數，安排「今日衝刺」題目（到期複習 → 錯題 → 弱點章節 → 未練題）。</p>';
  else if (p.left < 0) body = `<p class="small">應考日期 ${esc(p.date)} 已過。考完了嗎？可以清除或改成下一次的應考日期。</p>`;
  else {
    const n = Math.min(50, Math.max(10, p.perDay - p.todayDone || 20));
    body = `<p class="sprint-count" data-testid="sprint-days">${p.left === 0 ? '今天就是考試日，加油！' : `距離考試還有 <b>${p.left}</b> 天`}</p>
      <ul class="small sprint-facts"><li>尚未練過 ${p.unseen} 題、錯題本 ${p.wrong} 題、今日到期複習 ${p.due} 題</li>
      <li>建議每天練 <b data-testid="sprint-perday">${p.perDay}</b> 題，今天本科已練 ${p.todayDone} 題</li></ul>
      <a class="btn primary big" href="#/sprint/${id}" data-testid="start-sprint">開始今日衝刺（${n} 題）</a>
      <a class="btn big" href="#/cram/${id}" data-testid="cram-entry-sprint">📄 考前一頁總複習</a>
      ${p.left <= 7 ? `<p class="small">考前一週，建議至少做一次 <a href="#/exam-intro/${id}">正式模擬考</a>，熟悉時間分配。</p>` : ''}`;
  }
  return `<section class="card sprint-card" data-testid="sprint-card"><h2>📅 考前衝刺</h2>
    <label class="field">我的應考日期<input type="date" data-sprint-date="${id}" value="${esc(date)}" data-testid="sprint-date-${id}"></label>
    ${id === 'ethics' ? '<p class="small muted">金融常識也會依此日期選擇適用的官方題庫版本。</p>' : ''}
    ${body}</section>`;
}
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t?.dataset?.sprintDate) {
    S.settings.examDate = { ...(S.settings.examDate || {}), [t.dataset.sprintDate]: t.value };
    await db.kvSet('settings', S.settings);
    toast(t.value ? '已設定應考日期' : '已清除應考日期');
    route();
  } else if (t?.name === 'dailyGoal') {
    S.settings.dailyGoal = Number(t.value);
    await db.kvSet('settings', S.settings);
    toast(`每日目標改為 ${t.value} 題`);
  }
});

// ---------- 模擬考成績趨勢 ----------
function examScore(s) { return round2(s.result.sections.reduce((a, r) => a + r.score, 0)); }
function examFull(s) { return s.result.sections.reduce((a, r) => a + r.fullScore, 0); }
function passLine(subj) { const p = subj.exam?.pass; return !p ? null : p.type === 'single' ? p.min : p.total; }
function trendHtml(sessions) {
  const blocks = S.catalog.subjects.map((subj) => {
    const list = sessions.filter((x) => x.subject === subj.id && x.kind === 'exam' && !x.partial && x.status === 'done' && x.result).sort((a, b) => (a.finishedAt || a.createdAt) - (b.finishedAt || b.createdAt)).slice(-20);
    if (!list.length) return '';
    const full = examFull(list[0]); const pass = passLine(subj);
    const pts = list.map((x, i) => ({ i, score: examScore(x), passed: x.result.passed, date: fmtDate(x.finishedAt || x.createdAt), id: x.id }));
    const W = 320; const H = 150; const L = 34; const R = 14; const T = 12; const B = 26;
    const xAt = (i) => (pts.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1));
    const yAt = (v) => T + (1 - v / full) * (H - T - B);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${xAt(p.i).toFixed(1)},${yAt(p.score).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1];
    const best = Math.max(...pts.map((p) => p.score));
    const svg = `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(subj.short)}正式模擬考分數趨勢，共 ${pts.length} 次，最近一次 ${last.score} 分，合格線 ${pass} 分">
      ${[0, full / 2, full].map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${yAt(v)}" y2="${yAt(v)}"/><text class="axis" x="${L - 6}" y="${yAt(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      ${pass != null ? `<line class="pass" x1="${L}" x2="${W - R}" y1="${yAt(pass)}" y2="${yAt(pass)}"/><text class="pass-label" x="${L - 6}" y="${yAt(pass) + 4}" text-anchor="end">${pass}</text>` : ''}
      <path class="line" d="${line}"/>
      ${pts.map((p) => `<circle class="dot${p.passed === false ? ' miss' : ''}" cx="${xAt(p.i)}" cy="${yAt(p.score)}" r="4"/><circle class="hit" cx="${xAt(p.i)}" cy="${yAt(p.score)}" r="13" tabindex="0" data-tip="第 ${p.i + 1} 次・${esc(p.date)}：${p.score} 分${p.passed === true ? '（合格）' : p.passed === false ? '（未合格）' : ''}"><title>第 ${p.i + 1} 次 ${esc(p.date)}：${p.score} 分</title></circle>`).join('')}
      <text class="axis" x="${L}" y="${H - 8}">第 1 次</text><text class="axis" x="${W - R}" y="${H - 8}" text-anchor="end">第 ${pts.length} 次</text>
    </svg>`;
    return `<div class="trend-block" data-testid="trend-${subj.id}">
      <h3>${subj.icon} ${esc(subj.short)} <small class="muted">滿分 ${full}・最近 <b>${last.score}</b> 分・最高 ${best} 分</small></h3>
      ${svg}
      <p class="small trend-tip" aria-live="polite">${pts.length > 1 ? '點選圓點可看每次分數' : '再做一次模擬考就能看到趨勢'}</p>
      <details class="small"><summary>以表格檢視</summary><table class="tbl"><thead><tr><th>次</th><th>日期</th><th>分數</th><th>結果</th></tr></thead><tbody>${pts.map((p) => `<tr><td>${p.i + 1}</td><td>${esc(p.date)}</td><td>${p.score}</td><td>${p.passed === true ? '合格' : p.passed === false ? '未合格' : '—'}</td></tr>`).join('')}</tbody></table></details>
    </div>`;
  }).join('');
  return blocks ? `<section class="card" data-testid="trend-card"><h2>正式模擬考成績趨勢</h2><p class="small muted">虛線為合格標準（左側粗體數字；兩節制科目為兩節合計分數）；空心點為未合格。</p>${blocks}</section>` : '';
}
document.addEventListener('click', (e) => {
  const h = e.target.closest?.('.trend .hit'); if (!h) return;
  const tip = h.closest('.trend-block').querySelector('.trend-tip'); tip.textContent = h.dataset.tip;
  h.closest('svg').querySelectorAll('.dot').forEach((d) => d.classList.remove('on'));
  h.previousElementSibling?.classList.add('on');
});
document.addEventListener('focusin', (e) => { if (e.target.classList?.contains('hit')) e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
document.addEventListener('mouseover', (e) => { if (e.target.classList?.contains('hit')) e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

// ---------- 數字與期限速記表 ----------
async function loadCheats() {
  if (S.cheats) return S.cheats;
  try {
    const r = await fetch(S.catalog.cheatsheets); if (!r.ok) throw new Error(r.status);
    S.cheats = (await r.json()).subjects || {};
    await db.kvSet('cheatsheets', S.cheats);
  } catch (e) { console.warn('速記表載入失敗，改用本機副本', e); S.cheats = (await db.kvGet('cheatsheets')) || {}; }
  return S.cheats;
}
function cheatRows(sid) { return (S.cheats?.[sid]?.groups || []).flatMap((g) => g.rows); }
function cheatCardHtml(id) {
  const rows = cheatRows(id); if (!rows.length) return '';
  const due = flashDue(id).length;
  return `<section class="card" data-testid="cheat-entry-card"><h2>🔢 數字與期限速記</h2>
    <p class="muted small">本科最常考的期限、金額與比率 ${rows.length} 項整理成表，每項可直接練相關題目；也能做成閃卡，用間隔複習記牢。</p>
    <div class="btn-pair"><a class="btn" href="#/cheat/${id}" data-testid="cheat-entry">看速記表</a><a class="btn primary" href="#/flash/${id}" data-testid="flash-entry">🃏 閃卡${due ? `（${due} 張待複習）` : ''}</a></div>
  </section>`;
}
async function renderCheat(sid) {
  const subj = subjectOf(sid); if (!subj) return go('#/');
  await loadCheats();
  const sheet = S.cheats[sid];
  setTitle('數字與期限速記');
  if (!sheet) { view().innerHTML = '<section class="card"><p>此科目尚無速記表。</p><a class="btn" href="#/">回首頁</a></section>'; return; }
  const rec = (id) => S.flash[id];
  view().innerHTML = `<div class="crumb"><a href="#/">首頁</a> › <a href="#/subject/${sid}">${esc(subj.short)}</a> › 速記表</div>
    <h1 class="page-title">${subj.icon} ${esc(sheet.title)}</h1>
    <a class="btn primary big" href="#/flash/${sid}" data-testid="cheat-flash">🃏 用閃卡背這張表（${flashDue(sid).length} 張待複習）</a>
    ${sheet.groups.map((g) => `<section class="card cheat-group"><h2>${esc(g.name)}</h2>
      <dl class="cheat">${g.rows.map((r) => `<div class="cheat-row" data-testid="cheat-row">
        <dt>${esc(r.front)}</dt>
        <dd><b class="cheat-val">${esc(r.value)}</b>${rec(r.id)?.stage >= 3 ? ' <span class="tag" title="閃卡已連續記得 3 次以上">已記牢</span>' : ''}
          ${r.detail ? `<span class="cheat-detail">${esc(r.detail)}</span>` : ''}
          <span class="cheat-links">${(r.legal || []).map((l) => (l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.text)}</a>` : esc(l.text))).join('、')}
          <a href="#/search?q=${encodeURIComponent(r.q)}&s=${sid}" data-testid="cheat-related">練相關題目 ›</a></span></dd>
      </div>`).join('')}</dl></section>`).join('')}
    <p class="small muted">數字依 2026-11-30 現行條文整理；法規修正時以最新規定為準。</p>`;
}

// ---------- 閃卡（間隔複習） ----------
const FLASH_DAYS = [1, 3, 7, 14, 30];
async function saveFlash() { await db.kvSet('flash', S.flash); }
function flashDue(sid) { const t = now(); return cheatRows(sid).filter((r) => !S.flash[r.id] || S.flash[r.id].due <= t); }
async function renderFlash(sid) {
  const subj = subjectOf(sid); if (!subj) return go('#/');
  await loadCheats();
  setTitle('閃卡');
  const rows = cheatRows(sid);
  if (!rows.length) { view().innerHTML = '<section class="card"><p>此科目尚無閃卡。</p><a class="btn" href="#/">回首頁</a></section>'; return; }
  // 本輪佇列：已到期的舊卡優先，再加新卡；一輪最多 30 張
  const due = flashDue(sid);
  const queue = [...shuffle(due.filter((r) => S.flash[r.id])), ...shuffle(due.filter((r) => !S.flash[r.id]))].slice(0, 30);
  const st = { sid, queue, i: 0, flipped: false, ok: 0, again: 0, total: queue.length };
  const draw = () => {
    if (st.i >= st.queue.length) {
      const next = rows.map((r) => S.flash[r.id]?.due).filter((x) => x && x > now()).sort((a, b) => a - b)[0];
      view().innerHTML = `<div class="crumb"><a href="#/subject/${sid}">${esc(subj.short)}</a> › 閃卡</div>
        <section class="card center" data-testid="flash-done"><h2>${st.total ? '本輪完成 🎉' : '目前沒有要複習的閃卡'}</h2>
        ${st.total ? `<p>記得 <b>${st.ok}</b> 次、不記得 <b>${st.again}</b> 次。不記得的卡片已在本輪重複出現，並從第 1 天重新排程。</p>` : ''}
        <p class="small muted">${next ? `下一張到期：${esc(fmtDate(next))}` : ''}</p>
        <div class="btn-pair"><a class="btn" href="#/cheat/${sid}">看速記表</a><a class="btn primary" href="#/subject/${sid}">回科目</a></div></section>`;
      return;
    }
    const r = st.queue[st.i]; const rec = S.flash[r.id];
    view().innerHTML = `<div class="crumb"><a href="#/subject/${sid}">${esc(subj.short)}</a> › 閃卡</div>
      <div class="practice-top"><span>🃏 ${esc(subj.short)}・閃卡</span><span>第 <b data-testid="flash-index">${st.i + 1}</b> / ${st.queue.length} 張</span></div>
      <div class="flash ${st.flipped ? 'flipped' : ''}" data-testid="flash-card" tabindex="0" role="button" aria-label="${st.flipped ? '答案' : '點一下翻面'}">
        <p class="flash-tag">${rec ? `複習・已連續記得 ${rec.stage} 次` : '新卡'}</p>
        <p class="flash-front">${esc(r.front)}</p>
        ${st.flipped ? `<div class="flash-back" data-testid="flash-back"><b class="cheat-val">${esc(r.value)}</b>${r.detail ? `<p class="small">${esc(r.detail)}</p>` : ''}${r.law ? `<p class="small muted">${esc(r.law)}</p>` : ''}</div>` : '<p class="flash-hint">點卡片翻面，看答案</p>'}
      </div>
      ${st.flipped ? `<div class="flash-actions"><button class="btn big" data-act="again" data-testid="flash-again">😕 不記得</button><button class="btn primary big" data-act="ok" data-testid="flash-ok">🙂 記得</button></div>
        <p class="small muted center">也可以左右滑動：← 不記得、記得 →</p>` : `<button class="btn primary big" data-act="flip" data-testid="flash-flip">翻面</button>`}`;
  };
  const answer = async (remembered) => {
    const r = st.queue[st.i]; const rec = S.flash[r.id] || { stage: 0, lapses: 0 };
    if (remembered) {
      const stage = rec.stage + 1;
      S.flash[r.id] = { ...rec, stage, due: now() + FLASH_DAYS[Math.min(stage - 1, FLASH_DAYS.length - 1)] * 864e5, last: now() };
      st.ok++;
    } else {
      S.flash[r.id] = { ...rec, stage: 0, lapses: (rec.lapses || 0) + 1, due: now(), last: now() };
      st.again++;
      st.queue.push(r); // 本輪稍後再出現
    }
    await saveFlash();
    st.i++; st.flipped = false; draw();
  };
  view().onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (b) { if (b.dataset.act === 'flip') { st.flipped = true; draw(); } else answer(b.dataset.act === 'ok'); return; }
    if (e.target.closest('[data-testid="flash-card"]') && !st.flipped) { st.flipped = true; draw(); }
  };
  let x0 = null;
  view().onpointerdown = (e) => { if (e.target.closest('.flash')) x0 = e.clientX; };
  view().onpointerup = (e) => { if (x0 === null) return; const dx = e.clientX - x0; x0 = null; if (st.flipped && Math.abs(dx) > 60) answer(dx > 0); };
  draw();
}

// ---------- 錯題原因 ----------
const WRONG_REASONS = { concept: '觀念不懂', number: '記錯數字', misread: '看錯題目', careless: '粗心' };
function reasonChipsHtml(q) {
  const st = S.stats.get(q.id);
  if (!st || !st.inWrong) return '';
  return `<div class="reason" data-testid="reason-chips"><span class="small muted">這題錯在哪裡？</span>
    ${Object.entries(WRONG_REASONS).map(([k, v]) => `<button type="button" class="chip-btn${st.wrongReason === k ? ' on' : ''}" data-reason="${k}" data-qid="${esc(q.id)}" aria-pressed="${st.wrongReason === k}">${v}</button>`).join('')}</div>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-reason]'); if (!b) return;
  const st = S.stats.get(b.dataset.qid); if (!st) return;
  const k = b.dataset.reason;
  if (st.wrongReason === k) delete st.wrongReason; else { st.wrongReason = k; st.reasonCounts = { ...(st.reasonCounts || {}), [k]: (st.reasonCounts?.[k] || 0) + 1 }; }
  await db.put('qstats', st);
  b.parentElement.querySelectorAll('[data-reason]').forEach((x) => { const on = st.wrongReason === x.dataset.reason; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
  if (st.wrongReason) toast(`已標記：${WRONG_REASONS[k]}`);
});
/** 本科錯題原因分布（只計目前錯題本中已標記者） */
function reasonStats(sid) {
  const list = wrongList(sid); const c = {};
  for (const q of list) { const r = S.stats.get(q.id)?.wrongReason; if (r) c[r] = (c[r] || 0) + 1; }
  const tagged = Object.values(c).reduce((a, b) => a + b, 0);
  return { c, tagged, total: list.length, top: Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] };
}
function reasonAdvice(k) {
  return { concept: '回到章節詳解與教材觀念，再做同章節練習。', number: '用「數字與期限速記」與閃卡加強記憶。', misread: '作答時圈出「不」「錯誤」「何者非」等否定字眼。', careless: '送出前再看一次選項，模擬考時留時間檢查。' }[k] || '';
}

// ---------- 模擬考配速 ----------
/** 依已用時間與已答題數，判斷是否落後建議配速（每題時間 = 該節時間 ÷ 題數） */
function paceInfo(s, sec) {
  const n = sec.qids.length; const per = sec.durationSec / n;
  const elapsed = Math.max(0, (now() - sec.startedAt) / 1000);
  const answered = sec.qids.filter((x) => s.answers[x] !== undefined).length;
  const left = Math.max(0, (sec.deadline - now()) / 1000); const remainQ = n - answered;
  if (!remainQ) return { cls: 'ok', text: '✓ 已全部作答，可檢查標記題後交卷' };
  const lag = elapsed - answered * per; // 正值 = 落後
  const perLeft = left / remainQ;
  const tail = `剩 ${remainQ} 題，平均每題可用 ${fmtSec(perLeft)}`;
  if (lag > 60) return { cls: 'ng', lag, text: `⚠ 落後約 ${Math.ceil(lag / 60)} 分鐘・${tail}` };
  if (lag < -60) return { cls: 'ok', lag, text: `超前約 ${Math.floor(-lag / 60)} 分鐘・${tail}` };
  return { cls: '', lag, text: `進度正常・${tail}` };
}

// ---------- 模擬考時間分析 ----------
function fmtSec(sec) { sec = Math.round(sec); return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`; }
function timeAnalysisHtml(s) {
  const qt = s.qTime || {};
  if (!Object.keys(qt).length) return '';
  const secRows = s.sections.map((sec, si) => {
    const r = s.result.sections[si];
    const pace = sec.durationSec ? sec.durationSec / sec.qids.length : null; // 建議每題秒數
    const answered = sec.qids.filter((x) => s.answers[x] !== undefined && s.answers[x] !== null);
    const spent = sec.qids.reduce((a, x) => a + (qt[x] || 0), 0) / 1000;
    const avg = answered.length ? sec.qids.filter((x) => qt[x]).reduce((a, x) => a + qt[x], 0) / 1000 / Math.max(1, sec.qids.filter((x) => qt[x]).length) : 0;
    const unanswered = sec.qids.length - answered.length;
    const slowCut = pace ? pace * 2 : null;
    const slow = slowCut ? sec.qids.filter((x) => (qt[x] || 0) / 1000 > slowCut) : [];
    let verdict = '';
    if (pace) {
      const usedRatio = r.usedSec / sec.durationSec;
      if (r.auto && unanswered) verdict = `時間不夠：時間到時還有 ${unanswered} 題沒作答。建議每題控制在 ${fmtSec(pace)} 內，卡住的題目先標記跳過。`;
      else if (avg > pace * 1.15) verdict = `作答偏慢：平均每題 ${fmtSec(avg)}，超過建議的 ${fmtSec(pace)}。`;
      else if (usedRatio < 0.5) verdict = `作答很快：只用了 ${Math.round(usedRatio * 100)}% 的時間，可以多留時間檢查標記題與否定敘述。`;
      else verdict = '時間分配合宜。';
    }
    return { sec, r, pace, avg, spent, unanswered, slow, verdict };
  });
  const all = s.sections.flatMap((sec) => sec.qids.map((x) => ({ x, sec }))).filter((o) => qt[o.x]);
  const top = all.sort((a, b) => qt[b.x] - qt[a.x]).slice(0, 5);
  const idxOf = (x) => s.sections.flatMap((sec) => sec.qids).indexOf(x) + 1;
  const slowWrong = all.filter((o) => { const q = S.q.get(o.x); const pace = o.sec.durationSec ? o.sec.durationSec / o.sec.qids.length : null; return q && pace && qt[o.x] / 1000 > pace * 2 && !isRight(q, s.answers[o.x]); });
  return `<section class="card" data-testid="time-analysis"><h2>⏱ 時間分配分析</h2>
    <table class="tbl small"><thead><tr><th>節次</th><th>平均每題</th><th>建議每題</th><th>超時題</th></tr></thead><tbody>
    ${secRows.map((x) => `<tr><td>${esc(x.sec.name)}</td><td data-testid="avg-sec">${fmtSec(x.avg)}</td><td>${x.pace ? fmtSec(x.pace) : '—'}</td><td>${x.slow.length} 題</td></tr>`).join('')}</tbody></table>
    ${secRows.map((x) => (x.verdict ? `<p class="small" data-testid="time-verdict"><b>${esc(x.sec.name)}：</b>${esc(x.verdict)}</p>` : '')).join('')}
    ${top.length ? `<h4>最花時間的題目</h4><ol class="small slow-list">${top.map((o) => { const q = S.q.get(o.x); if (!q) return ''; const st = s.answers[o.x] === undefined ? '○ 未作答' : isRight(q, s.answers[o.x]) ? '✓ 答對' : '✗ 答錯'; return `<li><span class="slow-t">第 ${idxOf(o.x)} 題・${esc(q.chapter)}</span><b>${fmtSec(qt[o.x] / 1000)}</b><small class="muted">${st}</small></li>`; }).join('')}</ol>` : ''}
    ${slowWrong.length ? `<p class="small">有 <b>${slowWrong.length}</b> 題花了超過建議時間兩倍仍答錯，這類題目通常是觀念不熟，建議回到章節重練。</p>` : ''}
    <p class="small muted">「建議每題」是該節時間除以題數；超時題是花了超過建議時間兩倍的題目。</p>
  </section>`;
}

// ---------- 相似題推薦 ----------
function similarQs(q, n = 3) {
  const laws = new Set((q.legalBasis || []).map((l) => (l.law && l.article ? `${l.law}|${l.article}` : l.text)));
  const scored = [];
  for (const x of S.q.values()) {
    if (x.id === q.id || x.subject !== q.subject || x.status === 'pending' || !versionApplies(x)) continue;
    let sc = 0;
    if (laws.size && (x.legalBasis || []).some((l) => laws.has(l.law && l.article ? `${l.law}|${l.article}` : l.text))) sc += 3;
    if (x.chapter === q.chapter) sc += 2;
    if (sc < 2) continue;
    const st = S.stats.get(x.id);
    if (st?.attempts && st.correct === st.attempts) sc -= 1; // 已穩定答對者往後排
    scored.push({ x, sc: sc + Math.random() * 0.5 });
  }
  return scored.sort((a, b) => b.sc - a.sc).slice(0, n).map((o) => o.x);
}
function similarHtml(q) {
  const list = similarQs(q);
  if (!list.length) return '';
  return `<div class="similar" data-testid="similar"><h4>趁熱再練相似題</h4>
    <ul class="small">${list.map((x) => `<li>${esc(x.stem.length > 46 ? x.stem.slice(0, 46) + '…' : x.stem)}</li>`).join('')}</ul>
    <button type="button" class="btn small" data-similar="${list.map((x) => esc(x.id)).join(',')}" data-subject="${esc(q.subject)}" data-testid="similar-start">練這 ${list.length} 題 ›</button></div>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-similar]'); if (!b) return;
  const ids = b.dataset.similar.split(',').filter((id) => S.q.has(id));
  if (!ids.length) return;
  const ss = await startPractice(b.dataset.subject, 'similar', ids, `${subjectOf(b.dataset.subject).short}｜相似題練習`);
  go(`#/practice/${ss.id}`);
});

// ---------- 字體大小 ----------
const FONT_SIZES = { s: '小', m: '中', l: '大' };
function getFontSize() { try { const f = localStorage.getItem('fontSize'); return f === 's' || f === 'l' ? f : 'm'; } catch { return 'm'; } }
function applyFontSize(f) {
  try { if (f === 'm') localStorage.removeItem('fontSize'); else localStorage.setItem('fontSize', f); } catch { /* 無法儲存時僅套用本次 */ }
  if (f === 'm') delete document.documentElement.dataset.font; else document.documentElement.dataset.font = f;
}
document.addEventListener('change', async (e) => {
  if (e.target?.name === 'fontSize') { applyFontSize(e.target.value); toast(`字體大小：${FONT_SIZES[e.target.value]}`); }
  else if (e.target?.name === 'pacing') { S.settings.pacing = e.target.checked; await db.kvSet('settings', S.settings); toast(e.target.checked ? '已開啟配速提示' : '已關閉配速提示'); }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-fs-cycle]'); if (!b) return;
  const order = ['s', 'm', 'l']; const next = order[(order.indexOf(getFontSize()) + 1) % 3];
  applyFontSize(next); b.setAttribute('aria-label', `切換字體大小（目前${FONT_SIZES[next]}）`); toast(`字體大小：${FONT_SIZES[next]}`);
});

// ---------- 考前一頁總複習 ----------
function cramWrongQs(sid, n = 20) {
  return [...S.q.values()].filter((q) => q.subject === sid && q.status !== 'pending' && versionApplies(q) && (S.stats.get(q.id)?.wrongCount || 0) > 0)
    .sort((a, b) => { const x = S.stats.get(a.id); const y = S.stats.get(b.id); return (y.inWrong - x.inWrong) || (y.wrongCount - x.wrongCount) || ((x.correct / x.attempts) - (y.correct / y.attempts)); })
    .slice(0, n);
}
async function renderCram(sid) {
  const subj = subjectOf(sid); if (!subj) return go('#/');
  await loadCheats();
  setTitle('考前一頁總複習');
  const wrong = cramWrongQs(sid);
  const rows = cheatRows(sid).filter((r) => !(S.flash[r.id]?.stage >= 3));
  const weak = weakChapters(sid);
  const rs = reasonStats(sid);
  const plan = sprintPlan(sid);
  const ex = subj.exam;
  view().innerHTML = `<div class="crumb"><a href="#/">首頁</a> › <a href="#/subject/${sid}">${esc(subj.short)}</a> › 考前總複習</div>
    <h1 class="page-title">📄 ${esc(subj.short)} 考前一頁總複習</h1>
    <p class="small muted">依你的作答紀錄、錯題原因與閃卡進度自動整理${plan && plan.left >= 0 ? `・距離考試 <b>${plan.left}</b> 天` : ''}。也可以用瀏覽器「列印」存成 PDF。</p>
    <section class="card cram" data-testid="cram-rules"><h2>考試規則</h2><ul class="small">${(ex?.ruleText || []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>
    <section class="card cram" data-testid="cram-focus"><h2>重點提醒</h2>
      ${weak.length ? `<p class="small"><b>最弱章節：</b>${weak.map((w) => `${esc(w.chapter)}（${w.acc}%）`).join('、')}</p>` : '<p class="small muted">各章節作答次數還不夠，暫時無法判斷弱點章節。</p>'}
      ${rs.tagged ? `<p class="small"><b>主要錯因：</b>${WRONG_REASONS[rs.top]}（${rs.c[rs.top]} 題）。${esc(reasonAdvice(rs.top))}</p>` : ''}
    </section>
    <section class="card cram" data-testid="cram-cheat"><h2>還沒記牢的數字（${rows.length} 項）</h2>
      ${rows.length ? `<table class="tbl small cram-tbl"><tbody>${rows.map((r) => `<tr><td>${esc(r.front)}</td><td><b>${esc(r.value)}</b></td></tr>`).join('')}</tbody></table>
        <a class="btn small" href="#/flash/${sid}">用閃卡複習 ›</a>` : '<p class="small">速記表的數字都已用閃卡連續記得 3 次以上 👍</p>'}
    </section>
    <section class="card cram" data-testid="cram-wrong"><h2>最常錯的題目（${wrong.length} 題）</h2>
      ${wrong.length ? `<ol class="cram-list">${wrong.map((q) => { const st = S.stats.get(q.id); return `<li data-testid="cram-item"><p class="cram-q">${esc(q.stem)}</p>
        <p class="small"><b class="ok">正解：${esc(answerText(q))} ${esc(q.options[q.answer] ?? '')}</b>　<span class="muted">答錯 ${st.wrongCount} 次${st.wrongReason ? `・${WRONG_REASONS[st.wrongReason]}` : ''}${st.inWrong ? '・在錯題本' : ''}</span></p>
        ${q.explanation ? `<details class="small"><summary>看詳解</summary><p>${esc(q.explanation)}</p></details>` : ''}</li>`; }).join('')}</ol>
        <button class="btn primary big" data-act="cram-practice" data-testid="cram-practice">練這 ${wrong.length} 題</button>` : '<p class="small muted">還沒有答錯過的題目。</p>'}
    </section>`;
  view().onclick = async (e) => {
    if (!e.target.closest('[data-act="cram-practice"]')) return;
    const ss = await startPractice(sid, 'wrong', wrong.map((q) => q.id), `${subj.short}｜考前總複習`);
    go(`#/practice/${ss.id}`);
  };
}

// ---------- 外觀（深色模式） ----------
function getTheme() { try { const t = localStorage.getItem('theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; } }
function applyTheme(t) {
  try { if (t === 'auto') localStorage.removeItem('theme'); else localStorage.setItem('theme', t); } catch { /* 無法儲存時僅套用本次 */ }
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
}
document.addEventListener('change', (e) => { if (e.target?.name === 'theme') { applyTheme(e.target.value); toast(e.target.value === 'dark' ? '已切換為深色' : e.target.value === 'light' ? '已切換為淺色' : '已改為跟隨系統'); } });

async function renderBank() {
  setTitle('題庫');
  const imported = S.banks.filter((b) => b.meta?.imported);
  const subjBlocks = S.catalog.subjects.map((s) => {
    const c = counts(s.id);
    const versions = s.officialBanks ? `<h4>官方題庫版本與適用日期</h4><ul class="small">${s.officialBanks.map((v) => `<li><b>${esc(v.version)}</b>：${esc(v.effectiveFrom)} 起${v.effectiveTo ? `至 ${esc(v.effectiveTo)} 止` : ''}。${esc(v.note)}</li>`).join('')}</ul>
      <label class="field">我的應考日期（依此選擇適用版本）<input type="date" data-exam-date="${s.id}" value="${esc(S.settings.examDate?.[s.id] || '')}" data-testid="exam-date-${s.id}"></label>
      <p class="small" data-applies="${s.id}">${appliesText(s)}</p>` : '';
    const periods = s.officialPeriods ? `<h4>官方歷屆期別</h4><ul class="small">${s.officialPeriods.map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.period)} 試題與答案（台灣金融研訓院）</a></li>`).join('')}</ul>${s.officialNotice ? `<p class="small muted">${esc(s.officialNotice)}</p>` : ''}` : '';
    return `<section class="card" data-testid="bank-${s.id}"><h2>${s.icon} ${esc(s.name)}</h2>
      <table class="tbl small"><thead><tr><th>來源</th><th>可用題數</th></tr></thead><tbody>
      ${Object.entries(SOURCE_TYPES).map(([k, v]) => `<tr><td>${sourceBadge(k)}</td><td>${c.bySource[k]}</td></tr>`).join('')}
      ${c.pending ? `<tr><td>待審（不列入練習）</td><td>${c.pending}</td></tr>` : ''}</tbody></table>
      <p class="small"><b>官方題收錄狀況：</b>${esc(s.officialStatus)}</p>
      ${versions}${periods}
      <h4>官方連結</h4><ul class="small">${s.officialLinks.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a></li>`).join('')}</ul>
    </section>`;
  }).join('');
  view().innerHTML = `<h1 class="page-title">題庫與離線</h1>
    ${offlineBadge()}
    <section class="card" data-testid="theme-card"><h2>外觀</h2>
      <fieldset class="seg" aria-label="外觀">${[['auto', '跟隨系統'], ['light', '淺色'], ['dark', '深色']].map(([v, t]) => `<label><input type="radio" name="theme" value="${v}" ${getTheme() === v ? 'checked' : ''} data-testid="theme-${v}"><span>${t}</span></label>`).join('')}</fieldset>
      <p class="small muted">深色模式晚上刷題比較不刺眼；選「跟隨系統」會依手機的深色模式設定自動切換。</p>
    </section>
    <section class="card" data-testid="font-card"><h2>字體大小</h2>
      <fieldset class="seg" aria-label="字體大小">${Object.entries(FONT_SIZES).map(([v, t]) => `<label><input type="radio" name="fontSize" value="${v}" ${getFontSize() === v ? 'checked' : ''} data-testid="font-${v}"><span>${t}</span></label>`).join('')}</fieldset>
      <p class="small muted">調整題目、選項、詳解、速記表與閃卡的字級；練習時也可按題號旁的「Aa」切換。</p>
    </section>
    <section class="card" data-testid="pace-card"><h2>模擬考配速提示</h2>
      <label class="check"><input type="checkbox" name="pacing" ${S.settings.pacing !== false ? 'checked' : ''} data-testid="pace-toggle"> 模擬考時依剩餘時間與題數提示「進度正常／落後幾分鐘」</label>
    </section>
    <section class="card" data-testid="goal-card"><h2>每日目標</h2>
      <fieldset class="seg" aria-label="每日目標題數">${GOAL_CHOICES.map((n) => `<label><input type="radio" name="dailyGoal" value="${n}" ${dailyGoal() === n ? 'checked' : ''} data-testid="goal-${n}"><span>${n} 題</span></label>`).join('')}</fieldset>
      <p class="small muted">首頁會顯示今天的作答進度，以及連續達成目標的天數（所有科目、練習與模擬考都算）。</p>
    </section>
    <section class="card"><h2>匯入自己有權使用的題庫</h2>
      <p class="small">匯入的題庫與作答紀錄只存在這台裝置的瀏覽器（IndexedDB），不會上傳；分享網址給別人時，對方只會看到公開站內容。</p>
      <form id="import-form" class="form">
        <label class="field">檔案（JSON 或 CSV）<input type="file" name="file" accept=".json,.csv,application/json,text/csv" data-testid="import-file"></label>
        <details class="small"><summary>CSV 需要的補充資訊</summary>
          <label class="field">科目<select name="subject">${S.catalog.subjects.map((s) => `<option value="${s.id}">${esc(s.short)}</option>`).join('')}</select></label>
          <label class="field">來源類型<select name="sourceType">${Object.entries(SOURCE_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
          <label class="field">題庫代號（英數字）<input name="bankId" value="my-bank"></label>
          <label class="field">版本或期別<input name="version" placeholder="例：116年1月1日起適用版／第63期"></label>
        </details>
        <button class="btn primary big" type="submit" data-testid="import-submit">匯入</button>
      </form>
      <p class="small">格式範例：<a href="samples/import-sample.json" download>JSON 範例</a>・<a href="samples/import-sample.csv" download>CSV 範例</a></p>
      <div id="import-log" class="small"></div>
      ${imported.length ? `<h4>已匯入</h4><ul class="records">${imported.map((b) => `<li><div><b>${esc(b.meta.title)}</b><small>${esc(SOURCE_TYPES[b.meta.sourceType])}・${esc(subjectOf(b.meta.subject)?.short || '')}・${b.questions.length} 題${b.meta.version ? '・' + esc(b.meta.version) : ''}${S.dupHidden[b.id]?.length ? `・<span data-testid="dup-hidden">${S.dupHidden[b.id].length} 題與已收錄題目重複，已自動略過</span>` : ''}</small></div><button class="btn small" data-act="del-bank" data-id="${esc(b.id)}">刪除</button></li>`).join('')}</ul>` : ''}
    </section>
    ${subjBlocks}
    <section class="card" id="backup"><h2>備份與還原作答紀錄</h2>
      <p class="small">作答紀錄只存在這台裝置。iOS 在網站長時間未開啟時可能清除資料，建議定期匯出備份檔，存到「檔案」或雲端硬碟；換手機或資料被清除時，可以匯入還原。</p>
      <p class="small">備份內容：每題統計與錯題本、作答歷史、收藏、進行中的練習與模擬考、應考日期、申論題擬答，以及自行匯入的題庫。${S.lastBackup ? `上次匯出：${esc(fmtDate(S.lastBackup))}` : '尚未匯出過備份。'}</p>
      <button class="btn primary" data-act="export" data-testid="backup-export">匯出備份檔</button>
      <form id="restore-form" class="form" style="margin-top:12px">
        <label class="field">從備份檔還原（與目前紀錄合併，不會覆蓋較新的紀錄）<input type="file" name="file" accept=".json,application/json" data-testid="restore-file"></label>
        <button class="btn" type="submit" data-testid="restore-submit">還原</button>
      </form>
      <div id="restore-log" class="small" data-testid="restore-log"></div></section>
    <section class="card"><h2>資料管理</h2>
      <p class="small">題庫版本 ${esc(S.catalog.dataVersion)}。App 或題庫更新時會提示重新載入，作答紀錄、錯題與收藏都會保留。</p>
      <button class="btn" data-act="reset" data-testid="reset">清除所有作答紀錄</button></section>`;

  view().querySelectorAll('[data-exam-date]').forEach((inp) => inp.addEventListener('change', async () => {
    S.settings.examDate = { ...(S.settings.examDate || {}), [inp.dataset.examDate]: inp.value };
    await db.kvSet('settings', S.settings);
    document.querySelector(`[data-applies="${inp.dataset.examDate}"]`).textContent = appliesText(subjectOf(inp.dataset.examDate));
  }));
  document.getElementById('import-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const file = fd.get('file');
    const log = document.getElementById('import-log');
    if (!file || !file.size) { log.innerHTML = '<p class="ng">請先選擇檔案</p>'; return; }
    try {
      const text = await file.text();
      const obj = file.name.toLowerCase().endsWith('.csv')
        ? csvToImport(text, { id: fd.get('bankId'), subject: fd.get('subject'), sourceType: fd.get('sourceType'), title: file.name, version: fd.get('version'), period: fd.get('version') })
        : JSON.parse(text);
      const res = await importBank(obj);
      log.innerHTML = `<p class="${res.ok ? 'ok' : 'ng'}">${esc(res.message)}</p>${res.details.length ? `<details><summary>明細（${res.details.length}）</summary><ul>${res.details.slice(0, 50).map((d) => `<li>${esc(d)}</li>`).join('')}</ul></details>` : ''}`;
      if (res.ok) setTimeout(() => { if (location.hash === '#/bank') renderBank(); }, 1200);
    } catch (err) { log.innerHTML = `<p class="ng">匯入失敗：${esc(err.message)}</p>`; }
  });
  document.getElementById('restore-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = new FormData(e.target).get('file');
    const log = document.getElementById('restore-log');
    if (!file || !file.size) { log.innerHTML = '<p class="ng">請先選擇備份檔</p>'; return; }
    try {
      const n = await restoreBackup(JSON.parse(await file.text()));
      log.innerHTML = `<p class="ok">已還原：每題統計 ${n.qstats} 題、作答歷史 ${n.attempts} 筆、收藏 ${n.favs} 題、練習與測驗 ${n.sessions} 場、匯入題庫 ${n.banks} 份、申論題擬答 ${n.drafts} 題。</p>`;
    } catch (err) { log.innerHTML = `<p class="ng">還原失敗：${esc(err.message)}</p>`; }
  });
  view().onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'export') {
      await exportBackup(); S.lastBackup = now(); await db.kvSet('lastBackup', S.lastBackup);
      toast('已匯出備份檔，請存到「檔案」或雲端硬碟');
    } else if (b.dataset.act === 'del-bank') {
      if (!confirm('確定刪除這份匯入題庫？（作答紀錄會保留，但題目將無法再練習）')) return;
      await db.del('banks', b.dataset.id); await loadState(); renderBank();
    } else if (b.dataset.act === 'reset') {
      if (!confirm('確定清除所有作答紀錄、錯題本、收藏與進度？題庫不會刪除。')) return;
      for (const st of ['qstats', 'attempts', 'favs', 'sessions']) await db.clear(st);
      await db.kvSet('lastSessionId', null); await loadState(); toast('已清除作答紀錄'); renderBank();
    }
  };
}
function appliesText(s) {
  const d = S.settings.examDate?.[s.id];
  if (!d) return '尚未設定應考日期：練習與模擬考會使用所有已匯入的官方版本。';
  const v = s.officialBanks.find((x) => d >= x.effectiveFrom && (!x.effectiveTo || d <= x.effectiveTo));
  return v ? `應考日期 ${d} 適用：${v.version}。不適用此日期的已匯入官方題庫將不列入練習與模擬考。` : `應考日期 ${d} 沒有對應的官方版本。`;
}

async function importBank(obj) {
  const n = normalizeImport(obj, S.catalog);
  if (n.errors.length) return { ok: false, message: '格式錯誤，未匯入', details: n.errors };
  const details = []; let bad = 0; let pending = 0;
  const qs = n.questions.map((q) => {
    const r = validateQuestion(q, { subject: subjectOf(q.subject) });
    details.push(...r.warnings);
    if (r.errors.length) { bad++; details.push(...r.errors); return { ...q, status: 'pending', reviewNote: r.errors.join('；') }; }
    if (q.status === 'pending') pending++;
    return q;
  });
  const ids = new Set();
  for (const q of qs) { if (ids.has(q.id)) { details.push(`ID 重複：${q.id}`); q.status = 'pending'; bad++; } ids.add(q.id); }
  await db.put('banks', { id: n.bank.id, meta: n.bank, questions: qs });
  await loadState();
  const dup = (S.dupHidden[n.bank.id] || []).length;
  return { ok: true, message: `已匯入「${n.bank.title}」${qs.length} 題：可練習 ${qs.length - bad - pending - dup} 題，列為待審 ${bad + pending} 題（待審題不進入練習與模擬考）${dup ? `，另有 ${dup} 題與已收錄題目重複，已自動略過` : ''}。`, details };
}

// ---------- 作答紀錄備份與還原 ----------
const BACKUP_FORMAT = 'fin-quiz-backup/v1';
async function buildBackup() {
  const [qstats, attempts, favs, sessions, banks, kv] = await Promise.all(['qstats', 'attempts', 'favs', 'sessions', 'banks', 'kv'].map((st) => db.getAll(st)));
  return {
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    dataVersion: S.catalog.dataVersion,
    data: {
      qstats, favs, sessions,
      attempts: attempts.map(({ aid, ...a }) => a),
      banks: banks.filter((b) => b.meta?.imported), // 只備份自行匯入的題庫，內建題庫會隨 App 安裝
      kv: kv.filter((x) => x.key === 'settings' || x.key === 'lastSessionId' || x.key === 'flash' || x.key.startsWith('essayDraft:')),
    },
  };
}
async function exportBackup() {
  const b = await buildBackup();
  const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `金融證照刷題站-備份-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return b;
}
/** 還原：與目前資料合併，不覆蓋較新的紀錄 */
async function restoreBackup(obj) {
  if (!obj || obj.format !== BACKUP_FORMAT || !obj.data) throw new Error('不是本站的備份檔');
  const d = obj.data;
  const ops = []; const n = { qstats: 0, attempts: 0, favs: 0, sessions: 0, banks: 0, drafts: 0 };
  const cur = {
    qstats: new Map((await db.getAll('qstats')).map((x) => [x.qid, x])),
    favs: new Set((await db.getAll('favs')).map((x) => x.qid)),
    sessions: new Map((await db.getAll('sessions')).map((x) => [x.id, x])),
    banks: new Set((await db.getAll('banks')).map((x) => x.id)),
    attempts: new Set((await db.getAll('attempts')).map((a) => `${a.qid}|${a.ts}|${a.sessionId || ''}`)),
  };
  for (const st of d.qstats || []) {
    const c = cur.qstats.get(st.qid);
    if (!c || (st.attempts || 0) > (c.attempts || 0) || ((st.attempts || 0) === (c.attempts || 0) && (st.lastTs || 0) > (c.lastTs || 0))) { ops.push(['qstats', st]); n.qstats++; }
  }
  for (const a of d.attempts || []) { if (!cur.attempts.has(`${a.qid}|${a.ts}|${a.sessionId || ''}`)) { const { aid, ...rest } = a; ops.push(['attempts', rest]); n.attempts++; } }
  for (const f of d.favs || []) if (!cur.favs.has(f.qid)) { ops.push(['favs', f]); n.favs++; }
  for (const s of d.sessions || []) { const c = cur.sessions.get(s.id); if (!c || (s.lastActive || s.createdAt || 0) > (c.lastActive || c.createdAt || 0)) { ops.push(['sessions', s]); n.sessions++; } }
  for (const b of d.banks || []) if (b?.meta?.imported && !cur.banks.has(b.id)) { ops.push(['banks', b]); n.banks++; }
  for (const k of d.kv || []) {
    if (k.key === 'settings') {
      const curSet = (await db.kvGet('settings')) || { examDate: {} };
      ops.push(['kv', { key: 'settings', value: { ...k.value, ...curSet, examDate: { ...(k.value?.examDate || {}), ...(curSet.examDate || {}) } } }]);
    } else if (k.key === 'flash') {
      // 閃卡進度：同一張卡保留較新的紀錄
      const cur = (await db.kvGet('flash')) || {}; const merged = { ...cur };
      for (const [id, r] of Object.entries(k.value || {})) if (!cur[id] || (r.last || 0) > (cur[id].last || 0)) merged[id] = r;
      ops.push(['kv', { key: 'flash', value: merged }]);
    } else if (k.key === 'lastSessionId') {
      if (!(await db.kvGet('lastSessionId'))) ops.push(['kv', k]);
    } else if (k.key.startsWith('essayDraft:') && k.value && !(await db.kvGet(k.key))) { ops.push(['kv', k]); n.drafts++; }
  }
  for (let i = 0; i < ops.length; i += 500) await db.putMany(ops.slice(i, i + 500));
  await loadState();
  return n;
}

// ---------- 加入主畫面 ----------
function renderInstall() {
  setTitle('加入主畫面');
  view().innerHTML = `<h1 class="page-title">加入 iPhone 主畫面</h1>
    <section class="card"><ol class="steps">
      <li>用 <b>Safari</b> 開啟本站網址（其他瀏覽器可能沒有此功能）。</li>
      <li>點畫面下方的 <b>分享</b> 按鈕（方框加向上箭頭 <span aria-hidden="true">⬆︎</span>）。</li>
      <li>向下捲動，點 <b>加入主畫面</b>。</li>
      <li>名稱保持「金融證照刷題站」，點右上角 <b>新增</b>。</li>
      <li>從主畫面圖示開啟一次，等首頁顯示「✓ 離線使用已準備完成」。</li>
      <li>之後開啟飛航模式，仍可刷題、看詳解、重練錯題、續考、交卷及查看紀錄。</li>
    </ol>
    <p class="small muted">作答紀錄存在這台 iPhone 的主畫面 App 中；Safari 分頁與主畫面 App 的資料互相獨立。若長時間未開啟，iOS 可能清除網站資料，建議定期開啟使用。</p></section>
    ${offlineBadge()}`;
}

// ---------- Service Worker 與離線狀態 ----------
async function checkOffline() {
  if (!('serviceWorker' in navigator)) { S.offline = { ready: false, detail: '此瀏覽器不支援離線功能' }; return refreshBadges(); }
  const reg = await navigator.serviceWorker.ready;
  const ask = () => new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 4000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    (navigator.serviceWorker.controller || reg.active).postMessage({ type: 'STATUS' }, [ch.port2]);
  });
  const st = await ask();
  const banksOk = S.catalog.banks.every((b) => S.banks.some((x) => x.id === b.id));
  if (st && st.ready && banksOk) S.offline = { ready: true, detail: '' };
  else S.offline = { ready: false, detail: st ? `離線資源下載中（${st.cached}/${st.total}）…` : '離線資源準備中…' };
  refreshBadges();
  if (!S.offline.ready) setTimeout(checkOffline, 2000);
}
function refreshBadges() {
  document.querySelectorAll('[data-testid="offline-status"]').forEach((el) => { el.outerHTML = offlineBadge(); });
}
function showUpdateBanner(worker) {
  S.swWaiting = worker;
  const b = document.getElementById('update-banner');
  b.hidden = false;
  b.onclick = () => { b.textContent = '更新中…'; worker.postMessage({ type: 'SKIP_WAITING' }); };
}
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
    // 新版可能在註冊完成前就已開始安裝，因此同時檢查 waiting／installing，並監聽之後的 updatefound
    const track = (w) => {
      if (!w) return;
      const check = () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(w);
        if (w.state === 'activated') checkOffline();
      };
      w.addEventListener('statechange', check);
      check();
    };
    if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg.waiting);
    track(reg.installing);
    reg.addEventListener('updatefound', () => track(reg.installing));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (S.swWaiting && !reloading) { reloading = true; location.reload(); } });
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  } catch (e) { console.warn('SW 註冊失敗', e); }
}

// ---------- 啟動 ----------
async function boot() {
  registerSW();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  S.catalog = await loadCatalog();
  S.subjects = Object.fromEntries(S.catalog.subjects.map((s) => [s.id, s]));
  let updated = false;
  try { updated = await installBundled(S.catalog); } catch (e) { console.warn(e); }
  await loadState();
  if (!S.banks.length) throw new Error('尚未下載題庫，請連線後重新開啟。');
  await loadEssays();
  await loadCheats();
  if (updated) toast(`題庫已更新至 ${S.catalog.dataVersion}，作答紀錄已保留`, 4000);
  await sweepExpired();
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sweepExpired().then(() => { if (location.hash.startsWith('#/exam/')) route(); }); });
  await route();
  checkOffline();
}
boot().catch((e) => { console.error(e); view().innerHTML = `<section class="card"><h2>無法啟動</h2><p>${esc(e.message)}</p></section>`; });

// 測試用：暴露少量狀態（不影響使用）
window.__finQuiz = { S, db, isRight, buildBackup, restoreBackup, reviewList, REVIEW_DAYS };
