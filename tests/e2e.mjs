#!/usr/bin/env node
// 端對端驗收測試（Chromium + iPhone 13 尺寸模擬）
//   node tests/e2e.mjs            使用本機伺服器
//   BASE_URL=https://... node tests/e2e.mjs   對已部署網址測試
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let server = null;
let BASE = process.env.BASE_URL;
if (!BASE) {
  const { startServer } = await import(join(root, 'tools/serve.mjs'));
  server = await startServer(8765);
  BASE = 'http://localhost:8765/';
}
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(['✓', name]); console.log(`✓ ${name}`); }
  catch (e) {
    results.push(['✗', name, e.message]); console.log(`✗ ${name}\n    ${e.message.split('\n')[0]}`); if (process.env.DEBUG) console.log(e.stack);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
function assert(c, m) { if (!c) throw new Error(m); }

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-TW' });
const page = await ctx.newPage();
page.on('console', (m) => { if (process.env.DEBUG) console.log('[page]', m.type(), m.text().slice(0, 200)); });
page.on('pageerror', (e) => { if (process.env.DEBUG) console.log('[pageerror]', e.message); });
page.on('dialog', (d) => d.accept());
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

// 先回首頁並等首頁畫完（避免未知路由轉址與首頁非同步繪製蓋過目標頁），再前往目標頁
async function nav(hash) {
  await page.goto(BASE + '#/blank');
  await page.waitForFunction(() => (location.hash === '#/' || location.hash === '') && document.querySelector('.subject-card'));
  await page.goto(BASE + hash);
  await page.waitForFunction((h) => location.hash === h, hash);
}
async function examNext(p = page) {
  const before = await p.getAttribute('article.question', 'data-qid');
  await p.click('[data-testid="exam-next"]');
  await p.waitForFunction((b) => document.querySelector('article.question')?.dataset.qid !== b, before);
}
async function examAnswer(p = page) {
  const qid = await p.getAttribute('article.question', 'data-qid');
  const a = await p.evaluate((id) => window.__finQuiz.S.q.get(id).answer, qid);
  await p.click(`.opt[data-i="${a}"]`);
  await p.waitForSelector(`.opt.selected[data-i="${a}"]`);
}
const answerOf = (qid) => page.evaluate((id) => window.__finQuiz.S.q.get(id).answer, qid);
const curQid = () => page.getAttribute('article.question', 'data-qid');
const wrongTotal = async () => { await nav('#/'); await page.waitForSelector('[data-testid="wrong-total"]'); return Number(await page.textContent('[data-testid="wrong-total"]')); };
async function answer(correct) {
  const qid = await curQid();
  const a = await answerOf(qid);
  const n = await page.locator('.opt').count();
  const pick = correct ? a : (a + 1) % n;
  await page.click(`.opt[data-i="${pick}"]`);
  return qid;
}

await check('公開站首次載入：標題、三科入口與「離線使用已準備完成」', async () => {
  await page.goto(BASE);
  await page.waitForSelector('.subject-card');
  assert((await page.title()) === '金融證照刷題站', '標題不符');
  assert((await page.locator('.subject-card').count()) === 3, '科目入口不是 3 個');
  await page.waitForSelector('.offline.ok', { timeout: 20000 });
  const manifest = await page.getAttribute('link[rel=manifest]', 'href');
  const m = await page.evaluate((u) => fetch(u).then((r) => r.json()), manifest);
  assert(m.name === '金融證照刷題站' && m.short_name === '金融證照刷題站', 'manifest 名稱不符');
  assert(await page.getAttribute('meta[name="apple-mobile-web-app-title"]', 'content') === '金融證照刷題站', 'iOS 主畫面名稱不符');
});

await check('分類練習：依練習區、來源、章節篩選題數正確', async () => {
  await page.click('[data-subject="ethics"]');
  await page.waitForSelector('#practice-form');
  await page.check('input[name=part][value=ethics]', { force: true });
  await page.selectOption('select[name=source]', 'original');
  assert(await page.textContent('#avail') === '150', '職業道德原創題應為 150');
  await page.selectOption('select[name=chapter]', '保密原則');
  assert(await page.textContent('#avail') === '21', '保密原則應為 21 題');
  await page.selectOption('select[name=source]', 'official_bank');
  const offCount = await page.evaluate(() => [...window.__finQuiz.S.q.values()].filter((q) => q.sourceType === 'official_bank' && q.chapter === '保密原則').length);
  assert(offCount > 0 && await page.textContent('#avail') === String(offCount), `官方公開題庫保密原則題數不符（${offCount}）`);
  await page.selectOption('select[name=chapter]', '');
  await page.check('input[name=part][value=market]', { force: true });
  assert(await page.textContent('#avail') === '558', '官方公開題庫金融市場常識應為 558 題');
});

await check('內建信託官方歷屆試題：第61–63期依期別、科目篩選，保留原題號，多重給分題兩個選項都算對', async () => {
  await nav('#/subject/trust');
  await page.waitForSelector('select[name=period]');
  await page.selectOption('select[name=source]', 'official_past');
  for (const p of ['第61期', '第62期', '第63期']) {
    await page.selectOption('select[name=period]', p);
    assert(await page.textContent('#avail') === '130', `${p} 應為 130 題`);
  }
  await page.selectOption('select[name=period]', '信託法規乙科 第45期');
  assert(await page.textContent('#avail') === '50', '信託法規乙科第45期應為 50 題（與第63期信託法規同一試卷）');
  await page.selectOption('select[name=period]', '第63期');
  await page.check('input[name=part][value=law]', { force: true });
  assert(await page.textContent('#avail') === '50', '第63期信託法規應為 50 題');
  await page.selectOption('select[name=count]', '10');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('article.question');
  const tags = await page.textContent('.q-tags');
  assert(tags.includes('官方歷屆試題') && /第63期 第\d+題/.test(tags), `期別與原題號標示缺漏：${tags}`);
  await answer(true); // 答對，避免影響後續錯題流程的計數
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="explain"]');
  const ex = await page.textContent('[data-testid="explain"]');
  assert(ex.includes('編寫解析') && ex.includes('官方出處') && ex.includes('信託法規') && ex.includes('信託法規乙科 第45期'), '詳解、官方出處、科目或乙科期別缺漏');
  const multi = await page.evaluate(() => { const { S, isRight } = window.__finQuiz; const q = S.q.get('TRU-P63-P-68'); return q && [0, 1, 2, 3].map((i) => isRight(q, i)).join(','); });
  assert(multi === 'true,false,false,true', `多重給分判定不符（第63期實務第68題應 A、D 皆對）：${multi}`);
});

await check('內建人身保險國考試題：期別篩選、法規修訂題顯示當期答案與現行規定並排除於模擬考', async () => {
  await nav('#/subject/life');
  await page.waitForSelector('select[name=period]');
  await page.selectOption('select[name=source]', 'official_past');
  await page.selectOption('select[name=period]', '113年 人身保險代理人普考');
  assert(await page.textContent('#avail') === '160', '人身保險代理人普考測驗題應為 160 題');
  for (const y of ['111', '112', '114', '115']) {
    await page.selectOption('select[name=period]', `${y}年 人身保險代理人普考`);
    assert(await page.textContent('#avail') === '160', `${y}年人身保險代理人普考測驗題應為 160 題`);
  }
  // 經紀人：與代理人共用或重複的題目併入同一題，依「亦見於」計入經紀人期別，每期仍為 160 題
  for (const y of ['113', '114', '115']) {
    await page.selectOption('select[name=period]', `${y}年 人身保險經紀人普考`);
    assert(await page.textContent('#avail') === '160', `${y}年人身保險經紀人普考測驗題應為 160 題`);
  }
  const r = await page.evaluate(() => {
    const { S, isRight } = window.__finQuiz;
    const q = S.q.get('LIF-M113-1302-18'); const m = S.q.get('LIF-M113-2302-39');
    return { rule: !!(q && q.currentRule && q.excludeFromMock), multi: m && [0, 1, 2, 3].map((i) => isRight(m, i)).join(',') };
  });
  assert(r.rule, '法規修訂題缺少現行規定或未排除於模擬考');
  assert(r.multi === 'false,true,false,true', `多重給分判定不符：${r.multi}`);
  await page.goto(BASE + '#/exam-intro/life');
  await page.waitForSelector('[data-testid="start-mock"]');
  assert((await page.textContent('main')).includes('共 12 題'), '人身保險模擬考應排除法規修訂與答案疑義題 12 題');
});

await check('申論題頁：人身保險國考與信託、金融常識原創申論題、擬答存在本機、出題分析與參考解答', async () => {
  await nav('#/subject/life');
  await page.waitForSelector('[data-testid="essay-entry"]');
  await page.click('[data-testid="essay-entry"]');
  await page.waitForSelector('[data-testid="essay-item"]');
  assert(await page.locator('[data-testid="essay-item"]').count() === 58, '人身保險申論題應為 58 題（代理人 111–115年各 8 題、經紀人 113–115年各 6 題）');
  await page.click('[data-testid="essay-item"] >> nth=0');
  await page.waitForSelector('[data-testid="essay"]');
  await page.fill('[data-testid="essay-draft"]', '我的擬答：第30條、第33條、第29條');
  await page.waitForFunction(() => document.getElementById('draft-state')?.textContent.includes('已儲存'));
  await page.reload();
  await page.waitForSelector('[data-testid="essay-draft"]');
  assert((await page.inputValue('[data-testid="essay-draft"]')).includes('第33條'), '擬答未保存在本機');
  await page.waitForSelector('[data-testid="essay-analysis"] summary');
  await page.click('[data-testid="essay-analysis"] summary');
  await page.click('[data-testid="essay-answer"] summary');
  const txt = await page.textContent('[data-testid="essay-answer"]');
  assert(txt.includes('編寫解答') && txt.includes('保險法第119條') && (await page.locator('.essay-answer h3').count()) >= 3, '參考解答或法規依據未顯示');
  await page.click('[data-testid="essay-next"]');
  await page.waitForFunction(() => location.hash.endsWith('1302-2'));
  // 信託：官方無申論題，提供原創申論題並標示「原創模擬題」
  await nav('#/subject/trust');
  await page.waitForSelector('[data-testid="essay-entry"]');
  await page.click('[data-testid="essay-entry"]');
  await page.waitForSelector('[data-testid="essay-item"]');
  assert(await page.locator('[data-testid="essay-item"]').count() === 8, '信託原創申論題應為 8 題');
  await page.click('[data-testid="essay-item"] >> nth=0');
  await page.waitForSelector('[data-testid="essay"]');
  const head = await page.textContent('[data-testid="essay"] .q-tags');
  assert(head.includes('原創模擬題') && !(await page.textContent('[data-testid="essay"]')).includes('考選部試題 PDF'), `信託申論題來源標示不符：${head}`);
  await nav('#/essays/ethics');
  await page.waitForSelector('[data-testid="essay-item"]');
  assert(await page.locator('[data-testid="essay-item"]').count() === 8, '金融常識原創申論題應為 8 題');
});

let firstWrongQid = null;
await check('手動換題：送出後留在原題顯示詳解，最後一題按鈕為「查看練習結果」', async () => {
  await nav('#/subject/ethics');
  await page.waitForSelector('#practice-form');
  await page.selectOption('select[name=count]', '10');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('article.question');
  for (let i = 0; i < 10; i++) {
    const before = await page.textContent('[data-testid="q-index"]');
    const qid = await answer(i !== 0);
    if (i === 0) firstWrongQid = qid;
    await page.click('[data-testid="submit"]');
    await page.waitForSelector('[data-testid="explain"]');
    assert(await page.textContent('[data-testid="q-index"]') === before, '送出後不應自動換題');
    assert((await curQid()) === qid, '題目已被更換');
    assert(await page.locator('.explain .label').first().textContent() === '編寫解析', '缺少「編寫解析」標示');
    const label = await page.textContent('[data-testid="next"]');
    assert(label === (i === 9 ? '查看練習結果' : '下一題'), `第${i + 1}題按鈕文字為 ${label}`);
    await page.click('[data-testid="next"]');
    if (i < 9) await page.waitForSelector('[data-testid="submit"]');
  }
  await page.waitForSelector('[data-testid="accuracy"]');
  assert(await page.textContent('[data-testid="accuracy"]') === '90%', '正確率應為 90%');
  assert(await page.locator('[data-testid="review-item"]').count() === 10, '作答紀錄應有 10 題');
});

await check('錯題流程：答錯 → 首頁待重練 +1 → 重練答對移出 → 再答錯加回 → 重新開啟仍正確', async () => {
  assert(await wrongTotal() === 1, '答錯後首頁待重練應為 1');
  await page.click('[data-testid="wrong-shortcut"]');
  await page.waitForSelector('[data-testid="wrong-subject-ethics"]');
  assert((await page.textContent('[data-testid="wrong-subject-ethics"]')).includes('1 題'), '科目錯題數不符');
  await page.click('[data-testid="wrong-subject-ethics"]');
  await page.click('[data-testid="retrain-all"]');
  await page.waitForSelector('article.question');
  assert((await curQid()) === firstWrongQid, '重練題目不是錯題');
  await answer(true);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="removed-notice"]');
  assert((await page.textContent('[data-testid="removed-notice"]')).includes('已從錯題本移出'), '缺少移出提示');
  await page.click('[data-testid="next"]');
  await page.waitForSelector('[data-testid="accuracy"]');
  assert(await wrongTotal() === 0, '重練答對後應為 0');
  await page.click('[data-testid="wrong-shortcut"]');
  await page.waitForSelector('[data-testid="no-wrong"]');
  assert((await page.textContent('[data-testid="no-wrong"]')) === '目前沒有待重練的錯題', '空錯題本提示不符');
  // 日後再次答錯 → 自動加回
  const sid = await page.evaluate(async (qid) => {
    const db = window.__finQuiz.db; const id = 'e2e-' + Date.now();
    await db.put('sessions', { id, kind: 'practice', mode: 'normal', subject: 'ethics', title: '測試再答錯', qids: [qid], index: 0, answers: {}, createdAt: Date.now(), elapsedMs: 0, status: 'active' });
    return id;
  }, firstWrongQid);
  await page.goto(BASE + '#/practice/' + sid);
  await page.waitForSelector('article.question');
  await answer(false);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="explain"]');
  assert(await wrongTotal() === 1, '再答錯後應加回為 1');
  await page.reload();
  assert(await wrongTotal() === 1, '重新開啟後狀態應保持 1');
  const st = await page.evaluate((id) => window.__finQuiz.S.stats.get(id), firstWrongQid);
  assert(st.wrongCount === 2 && st.attempts === 3, `累計答錯/作答次數不符：${st.wrongCount}/${st.attempts}`);
});

await check('金融常識正式模擬考：規則與來源、跳題、標記、暫存續考、手動交卷、成績與詳解', async () => {
  await page.goto(BASE + '#/exam-intro/ethics');
  await page.waitForSelector('[data-testid="start-mock"]');
  const intro = await page.textContent('main');
  assert(intro.includes('100題') && intro.includes('60分鐘') && intro.includes('70分'), '未顯示官方規則');
  assert(intro.includes('116年1月1日起適用更新版'), '未顯示題庫版本');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="countdown"]');
  const c1 = await page.textContent('[data-countdown]');
  assert(/^(60:00|59:5\d)$/.test(c1), `倒數起始值異常：${c1}`);
  for (let i = 0; i < 3; i++) { await examAnswer(); await examNext(); }
  await page.click('[data-testid="flag"]');
  await page.waitForSelector('.tag.flag');
  await page.click('[data-testid="grid-toggle"]');
  await page.waitForSelector('[data-testid="grid"]');
  await page.click('.grid-nums .g >> nth=50');
  await page.waitForSelector('[data-testid="grid"]', { state: 'detached' });
  assert((await page.textContent('.exam-sub')).includes('51 / 100'), '跳題失敗');
  // 暫存續考
  await page.goto(BASE + '#/');
  await page.waitForSelector('[data-testid="continue"]');
  await page.click('[data-testid="continue"]');
  await page.waitForSelector('[data-testid="countdown"]');
  assert((await page.textContent('.exam-sub')).includes('已答 3・標記 1'), '續考後作答或標記遺失');
  await page.click('[data-testid="submit-exam"]');
  await page.waitForSelector('[data-testid="score"]');
  assert(await page.textContent('[data-testid="score"]') === '3', '成績應為 3 分');
  assert((await page.textContent('[data-testid="verdict"]')).includes('未合格'), '合格判定不符');
  assert(await page.locator('[data-testid="review-item"]').count() === 100, '應列出 100 題詳解');
});

await check('信託正式模擬考：兩節依官方題數與時間、第一節倒數到期自動交卷、開始第二節、交卷後依合格規則計分', async () => {
  await page.goto(BASE + '#/exam-intro/trust');
  await page.waitForSelector('[data-testid="start-mock"]');
  const intro = await page.textContent('main');
  assert(intro.includes('50題') && intro.includes('80題') && intro.includes('140分'), '未顯示信託官方規則');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="countdown"]');
  const sid = page.url().split('/').pop();
  let st = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  assert(st.sections.length === 2 && st.sections[0].qids.length === 50 && st.sections[1].qids.length === 80, '節次題數不符');
  assert(st.sections[0].durationSec === 3600 && st.sections[1].durationSec === 5400, '節次時間不符');
  assert(new Set([...st.sections[0].qids, ...st.sections[1].qids]).size === 130, '同一回出現重複題');
  await examAnswer();
  // 把第一節截止時間改成 3 秒後，停留在頁面上等待倒數歸零
  await page.evaluate(async (id) => { const db = window.__finQuiz.db; const s = await db.get('sessions', id); s.sections[0].deadline = Date.now() + 3000; await db.put('sessions', s); }, sid);
  await page.reload();
  await page.waitForSelector('[data-testid="next-section"]', { timeout: 10000 });
  assert((await page.textContent('main')).includes('時間到'), '未提示時間到自動交卷');
  await page.click('[data-testid="next-section"]');
  await page.waitForSelector('[data-testid="countdown"]');
  assert((await page.textContent('.exam-bar')).includes('信託實務'), '未進入第二節');
  await examAnswer();
  await page.click('[data-testid="submit-exam"]');
  await page.waitForSelector('[data-testid="score"]');
  const text = await page.textContent('main');
  assert(text.includes('時間到自動交卷') && text.includes('二科合計 140 分'), '成績頁未顯示自動交卷或合格規則');
  st = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  assert(st.result.sections[0].score === 2 && st.result.sections[1].score === 1.25, `配分不符：${st.result.sections.map((x) => x.score)}`);
  assert(st.result.passed === false, '合格判定不符');
});

await check('人身保險正式模擬考：關閉期間第一節到期，重新開啟時自動交卷並保留作答', async () => {
  await page.goto(BASE + '#/exam-intro/life');
  await page.waitForSelector('[data-testid="start-mock"]');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="countdown"]');
  const sid = page.url().split('/').pop();
  let st = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  assert(st.sections[0].qids.length === 100 && st.sections[0].durationSec === 4800, '保險法規節題數或時間不符');
  assert(st.sections[1].qids.length === 50 && st.sections[1].durationSec === 3600, '保險實務節題數或時間不符');
  await examAnswer();
  await page.evaluate(async (id) => { const db = window.__finQuiz.db; const s = await db.get('sessions', id); s.sections[0].deadline = Date.now() - 1000; await db.put('sessions', s); }, sid);
  await page.goto('about:blank');
  await page.goto(BASE + '#/records');
  await page.waitForSelector('[data-testid="record-item"]');
  st = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  assert(st.status === 'between' && st.sections[0].auto === true && st.sections[0].submittedAt, '到期未自動交卷');
  assert(Object.keys(st.answers).length === 1, '作答未保留');
  // 開始第二節並交卷
  await page.goto(BASE + '#/exam/' + sid);
  await page.click('[data-testid="next-section"]');
  await page.waitForSelector('[data-testid="countdown"]');
  await page.click('[data-testid="submit-exam"]');
  await page.waitForSelector('[data-testid="score"]');
  st = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  assert(st.result.sections[0].score === 1, `保險法規得分應為 1（每題1分），實際 ${st.result.sections[0].score}`);
});

await check('短測驗：自訂題數、同一回不重複抽題、交卷後錯題加入錯題本', async () => {
  const before = await wrongTotal();
  await page.goto(BASE + '#/subject/trust');
  await page.waitForSelector('#short-form');
  await page.fill('[data-testid="short-count"]', '8');
  await page.click('[data-testid="start-short"]');
  await page.waitForSelector('[data-testid="countdown"]');
  const sid = page.url().split('/').pop();
  const s = await page.evaluate((id) => window.__finQuiz.db.get('sessions', id), sid);
  const q = s.sections[0].qids;
  assert(q.length === 8 && new Set(q).size === 8, '題數或重複抽題錯誤');
  assert(q.every((x) => x.startsWith('TRU-')), '抽到其他科目題目');
  await page.click('[data-testid="submit-exam"]');
  await page.waitForSelector('[data-testid="score"]');
  const after = await wrongTotal();
  assert(after >= before + 8 - 0 || after > before, '交卷後錯題未加入');
});

await check('匯入官方歷屆試題（範例檔）：來源與期別篩選、待審與法規修訂題排除、重複題自動略過', async () => {
  await page.goto(BASE + '#/bank');
  await page.waitForSelector('[data-testid="import-file"]');
  await page.setInputFiles('[data-testid="import-file"]', join(root, 'docs/samples/import-sample.json'));
  await page.click('[data-testid="import-submit"]');
  await page.waitForSelector('#import-log p');
  const log = await page.textContent('#import-log');
  assert(log.includes('可練習 2 題') && log.includes('待審 1 題'), `匯入結果不符：${log}`);
  await page.goto(BASE + '#/subject/trust');
  await page.waitForSelector('select[name=period]');
  await page.selectOption('select[name=source]', 'official_past');
  await page.selectOption('select[name=period]', '範例期別');
  assert(await page.textContent('#avail') === '2', '期別篩選題數應為 2');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('article.question');
  const tags = await page.textContent('.q-tags');
  assert(tags.includes('官方歷屆試題') && tags.includes('範例期別'), '來源或期別標示缺漏');
  await page.goto(BASE + '#/exam-intro/trust');
  await page.waitForSelector('[data-testid="start-mock"]');
  assert((await page.textContent('main')).includes('共 2 題'), '待審與法規修訂題應被排除（2 題）');
  // 匯入含有內建題目的檔案：重複題自動略過，只新增不重複的題目
  const dupFile = await page.evaluate(() => {
    const q = window.__finQuiz.S.q.get('TRU-P61-L-01');
    return JSON.stringify({ format: 'fin-quiz-bank/v1', bank: { id: 'dup-test', subject: 'trust', sourceType: 'official_past', title: '重複測試', period: '重複測試期' },
      questions: [
        { id: 'd1', originalNo: '1', part: 'law', chapter: '信託法', stem: q.stem + ' ', options: q.options, answer: q.answer + 1, explanation: '同內建題' },
        { id: 'd2', originalNo: '2', part: 'law', chapter: '信託法', stem: '（測試）這是一題不重複的新題目？', options: ['甲', '乙', '丙', '丁'], answer: 'A', explanation: '新題' },
      ] });
  });
  await page.goto(BASE + '#/bank');
  await page.waitForSelector('[data-testid="import-file"]');
  await page.setInputFiles('[data-testid="import-file"]', { name: 'dup.json', mimeType: 'application/json', buffer: Buffer.from(dupFile) });
  await page.click('[data-testid="import-submit"]');
  await page.waitForSelector('#import-log p');
  const dlog = await page.textContent('#import-log');
  assert(dlog.includes('1 題與已收錄題目重複，已自動略過'), `重複題未自動略過：${dlog}`);
  const dc = await page.evaluate(() => [...window.__finQuiz.S.q.values()].filter((x) => x.official?.period === '重複測試期').length);
  assert(dc === 1, `匯入後應只新增 1 題不重複的題目，實際 ${dc}`);
});

await check('飛航模式：冷啟動、刷題看詳解、重練錯題、續考、交卷、查看紀錄', async () => {
  // 先開一場模擬考，離線後續考
  await page.goto(BASE + '#/exam-intro/ethics');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="countdown"]');
  await examAnswer();
  await examNext();
  await ctx.setOffline(true);
  const p2 = await ctx.newPage(); // 新分頁冷啟動
  p2.on('console', (m) => { if (process.env.DEBUG) console.log('[p2]', m.text()); });
  p2.on('dialog', (d) => d.accept());
  await p2.goto(BASE);
  await p2.waitForSelector('.subject-card', { timeout: 15000 });
  const net = await p2.evaluate(async () => ({ online: navigator.onLine, sw: !!navigator.serviceWorker.controller, probe: await fetch('probe-' + Date.now() + '.txt').then((r) => r.status).catch(() => 'fail') }));
  assert(net.online === false && net.sw && net.probe !== 200, `未處於離線狀態或未由 Service Worker 提供：${JSON.stringify(net)}`);
  await p2.click('[data-subject="life"]');
  await p2.click('[data-testid="start-practice"]');
  await p2.waitForSelector('article.question');
  await p2.click('.opt >> nth=0');
  await p2.click('[data-testid="submit"]');
  await p2.waitForSelector('[data-testid="explain"]');
  await p2.goto(BASE + '#/wrong');
  await p2.waitForSelector('[data-testid="wrong-page-total"]');
  await p2.click('[data-testid="wrong-subject-ethics"]');
  await p2.click('[data-testid="retrain-all"]');
  await p2.waitForSelector('article.question');
  // 從紀錄頁進入進行中的模擬考續考
  await p2.goto(BASE + '#/records');
  await p2.waitForSelector('[data-testid="record-item"]');
  const link = await p2.locator('[data-testid="record-item"]', { hasText: '正式模擬考' }).first().getAttribute('href');
  await p2.goto(BASE + link);
  await p2.waitForSelector('[data-testid="countdown"]');
  assert((await p2.textContent('.exam-sub')).includes('已答 1'), '離線續考時作答遺失');
  await p2.click('[data-testid="submit-exam"]');
  await p2.waitForSelector('[data-testid="score"]');
  await p2.goto(BASE + '#/records');
  await p2.waitForSelector('[data-testid="record-item"]');
  assert(await p2.locator('[data-testid="record-item"]').count() >= 6, '紀錄筆數不足');
  await p2.close();
  await ctx.setOffline(false);
});

await check('弱點分析：章節正確率排序、首頁推薦、練習最弱章節；模擬考未合格顯示差距', async () => {
  // 模擬某章節多次答錯，確保至少有一個章節達分析門檻
  await page.evaluate(async () => {
    const { S, db } = window.__finQuiz;
    const qs = [...S.q.values()].filter((q) => q.subject === 'trust' && q.chapter === '保管銀行業務' && q.status !== 'pending').slice(0, 30);
    for (const q of qs) await db.put('qstats', { qid: q.id, subject: q.subject, part: q.part, chapter: q.chapter, attempts: 5, correct: 0, wrongCount: 5, inWrong: true, lastTs: Date.now() });
  });
  await nav('#/subject/trust');
  await page.reload();
  await page.waitForSelector('[data-testid="weak-card"] li');
  // 測試端獨立計算：各章節（作答≥5次）正確率最低值
  const minAcc = await page.evaluate(() => {
    const { S } = window.__finQuiz; const agg = {};
    for (const st of S.stats.values()) { const q = S.q.get(st.qid); if (!q || q.subject !== 'trust') continue; const a = (agg[q.chapter] ||= { att: 0, cor: 0 }); a.att += st.attempts || 0; a.cor += st.correct || 0; }
    return Math.min(...Object.values(agg).filter((a) => a.att >= 5).map((a) => Math.round((a.cor / a.att) * 100)));
  });
  const top = await page.evaluate(() => { const li = document.querySelector('[data-testid="weak-card"] li'); return { chapter: li.querySelector('span').childNodes[0].textContent.replace(/^1\.\s*/, '').trim(), acc: Number(li.querySelector('b').textContent.replace('%', '')) }; });
  assert(top.acc === minAcc, `弱點卡第一名不是正確率最低的章節：${JSON.stringify(top)} vs ${minAcc}`);
  await page.goto(BASE + '#/');
  await page.waitForSelector('[data-testid="weak-rec"]');
  assert((await page.textContent('[data-testid="weak-rec"]')).includes(top.chapter), `首頁推薦未包含最弱章節 ${top.chapter}`);
  await nav('#/subject/trust');
  await page.waitForSelector('[data-testid="weak-practice-0"]');
  await page.click('[data-testid="weak-practice-0"]');
  await page.waitForSelector('article.question');
  const info = await page.evaluate(() => { const { S } = window.__finQuiz; const id = document.querySelector('article.question').dataset.qid; return { chapter: S.q.get(id).chapter, inWrong: !!S.stats.get(id)?.inWrong }; });
  assert(info.chapter === top.chapter, `弱點練習題目章節不符：${info.chapter} vs ${top.chapter}`);
  assert(info.inWrong, '弱點練習應優先出錯題本的題目');
  // 先前未合格的模擬考成績頁：顯示距合格差距
  const failed = await page.evaluate(async () => (await window.__finQuiz.db.getAll('sessions')).find((x) => x.status === 'done' && x.kind === 'exam' && x.result?.passed === false)?.id);
  assert(failed, '找不到未合格的模擬考紀錄');
  await page.goto(BASE + '#/result/' + failed);
  await page.waitForSelector('[data-testid="pass-gap"]');
  assert(/還差 .*分/.test(await page.textContent('[data-testid="pass-gap"]')), '未顯示距合格差距');
});

await check('間隔複習：到期題目出現在首頁與錯題本、答對排入下一次、答錯回到錯題本', async () => {
  const qid = await page.evaluate(async () => {
    const { S, db } = window.__finQuiz;
    const q = [...S.q.values()].find((x) => x.subject === 'life' && x.sourceType === 'original' && !S.stats.get(x.id));
    const st = { qid: q.id, subject: q.subject, part: q.part, chapter: q.chapter, attempts: 2, correct: 1, wrongCount: 1, inWrong: false, review: { stage: 0, due: Date.now() - 1000 } };
    S.stats.set(q.id, st); await db.put('qstats', st);
    return q.id;
  });
  await nav('#/');
  await page.waitForSelector('[data-testid="home-review"]');
  assert((await page.textContent('[data-testid="home-review"]')) === '1', '首頁今日複習應為 1 題');
  await page.click('[data-testid="wrong-shortcut"]');
  await page.waitForSelector('[data-testid="review-life"]');
  await page.click('[data-testid="review-life"]');
  await page.waitForSelector('article.question');
  assert((await curQid()) === qid, '複習題目不符');
  await answer(true);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="explain"]');
  const r1 = await page.evaluate((id) => window.__finQuiz.S.stats.get(id).review, qid);
  assert(r1 && r1.stage === 1 && Math.abs(r1.due - Date.now() - 3 * 864e5) < 6e5, `答對後應排入 3 天後複習：${JSON.stringify(r1)}`);
  // 第二次複習答錯 → 回到錯題本、取消複習排程
  await page.evaluate(async (id) => { const { S, db } = window.__finQuiz; const st = S.stats.get(id); st.review.due = Date.now() - 1000; await db.put('qstats', st); }, qid);
  await nav('#/wrong/life');
  await page.waitForSelector('[data-testid="review-subject"]');
  await page.click('[data-testid="review-subject"]');
  await page.waitForSelector('article.question');
  await answer(false);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="explain"]');
  const r2 = await page.evaluate((id) => { const st = window.__finQuiz.S.stats.get(id); return { inWrong: st.inWrong, review: st.review || null }; }, qid);
  assert(r2.inWrong && !r2.review, `複習答錯應回到錯題本：${JSON.stringify(r2)}`);
});

await check('深色模式：題庫頁切換深色、重新開啟保留設定、可改回跟隨系統', async () => {
  await nav('#/bank');
  await page.waitForSelector('[data-testid="theme-card"]');
  await page.click('label:has([data-testid="theme-dark"])');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert(bg === 'rgb(15, 20, 27)', `深色背景不符：${bg}`);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await nav('#/bank');
  await page.waitForSelector('[data-testid="theme-card"]');
  await page.click('label:has([data-testid="theme-auto"])');
  await page.waitForFunction(() => !document.documentElement.dataset.theme);
});

await check('每日目標與連續天數：題庫頁設定目標、首頁顯示今日進度與連續達標天數', async () => {
  await nav('#/bank');
  await page.waitForSelector('[data-testid="goal-card"]');
  await page.click('label:has([data-testid="goal-10"])');
  await page.waitForFunction(() => window.__finQuiz.S.settings.dailyGoal === 10);
  await page.evaluate(async () => {
    const { S, db } = window.__finQuiz; const qs = [...S.q.values()].filter((q) => q.subject === 'trust').slice(0, 30); const ops = [];
    for (let d = 1; d <= 2; d++) for (let i = 0; i < 10; i++) { const q = qs[(d - 1) * 10 + i]; ops.push(['attempts', { qid: q.id, subject: 'trust', ts: Date.now() - d * 864e5, chosen: 0, correct: false, mode: 'normal', sessionId: 'e2e-daily' }]); }
    await db.putMany(ops);
  });
  await page.reload();
  await nav('#/');
  await page.waitForSelector('[data-testid="daily-card"]');
  const txt = await page.textContent('[data-testid="daily-card"]');
  const today = Number(await page.textContent('[data-testid="daily-count"]'));
  const streak = Number(await page.textContent('[data-testid="streak"] b'));
  assert(txt.includes('/ 10 題'), `每日目標未更新：${txt}`);
  assert(today > 0 && streak === (today >= 10 ? 3 : 2), `連續天數不符：今日 ${today} 題、連續 ${streak} 天`);
});

await check('考前衝刺：科目頁設定應考日期、倒數與每日建議題數、開始今日衝刺、首頁顯示倒數', async () => {
  await nav('#/subject/life');
  await page.waitForSelector('[data-testid="sprint-card"]');
  const d = new Date(Date.now() + 10 * 864e5); const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.fill('[data-testid="sprint-date-life"]', ds);
  await page.dispatchEvent('[data-testid="sprint-date-life"]', 'change');
  await page.waitForSelector('[data-testid="sprint-days"]');
  assert((await page.textContent('[data-testid="sprint-days"]')).includes('10'), '倒數天數應為 10 天');
  const perDay = Number(await page.textContent('[data-testid="sprint-perday"]'));
  assert(perDay >= 10, `每日建議題數不合理：${perDay}`);
  await page.click('[data-testid="start-sprint"]');
  await page.waitForSelector('article.question');
  assert((await page.textContent('.practice-top')).includes('考前衝刺'), '未進入考前衝刺練習');
  await nav('#/');
  await page.waitForSelector('[data-testid="home-sprint-life"]');
  assert((await page.textContent('[data-testid="home-sprint-life"]')).includes('還有 10 天'), '首頁未顯示衝刺倒數');
  await nav('#/subject/life');
  await page.fill('[data-testid="sprint-date-life"]', '');
  await page.dispatchEvent('[data-testid="sprint-date-life"]', 'change');
  await page.waitForFunction(() => !window.__finQuiz.S.settings.examDate.life);
});

await check('成績趨勢圖：紀錄頁依科目畫出正式模擬考分數與合格線、點選看分數、可切換表格', async () => {
  await page.evaluate(async () => {
    const { db } = window.__finQuiz; const day = 864e5;
    await db.putMany([[52, false], [76, true]].map(([sc, ok], i) => ['sessions', { id: 'e2e-trend-' + i, kind: 'exam', subject: 'ethics', title: '金融常識｜正式模擬考', createdAt: Date.now() - (5 - i) * day, finishedAt: Date.now() - (5 - i) * day, status: 'done', sections: [], result: { sections: [{ name: '金融市場常識與職業道德', score: sc, fullScore: 100 }], passed: ok, correct: sc, total: 100 } }]));
  });
  await nav('#/records');
  await page.waitForSelector('[data-testid="trend-ethics"]');
  const n = await page.locator('[data-testid="trend-ethics"] .dot').count();
  assert(n >= 2, `金融常識趨勢點數不足：${n}`);
  assert((await page.textContent('[data-testid="trend-ethics"] .pass-label')) === '70', '合格線應為 70 分');
  assert(await page.locator('[data-testid="trend-ethics"] .dot.miss').count() >= 1, '未合格應為空心點');
  await page.click('[data-testid="trend-ethics"] .hit[data-tip*="76 分"]');
  assert((await page.textContent('[data-testid="trend-ethics"] .trend-tip')).includes('76 分（合格）'), '點選後未顯示該次分數');
  assert((await page.textContent('[data-testid="trend-ethics"] table')).includes('未合格'), '表格檢視缺少結果');
});

await check('數字與期限速記表：科目頁進入、分組列出、法規連結與「練相關題目」搜尋有結果', async () => {
  await nav('#/subject/trust');
  await page.waitForSelector('[data-testid="cheat-entry"]');
  await page.click('[data-testid="cheat-entry"]');
  await page.waitForSelector('[data-testid="cheat-row"]');
  const n = await page.locator('[data-testid="cheat-row"]').count();
  assert(n >= 15, `信託速記表列數不足：${n}`);
  assert(await page.locator('.cheat-links a[href*="law.moj.gov.tw"]').count() >= 10, '速記表缺少法規連結');
  await page.click('[data-testid="cheat-related"] >> nth=0');
  await page.waitForFunction(() => location.hash.startsWith('#/search'));
  await page.waitForSelector('[data-testid="search-count"]');
  const cnt = Number((await page.textContent('[data-testid="search-count"]')).match(/\d+/)[0]);
  assert(cnt > 0, '練相關題目沒有搜尋結果');
});

await check('閃卡：翻面、記得排入 1 天後、不記得本輪重出並從頭排程、重新開啟保留進度', async () => {
  await nav('#/flash/ethics');
  await page.waitForSelector('[data-testid="flash-card"]');
  const total0 = Number((await page.textContent('.practice-top')).match(/\/\s*(\d+)/)[1]);
  await page.click('[data-testid="flash-flip"]');
  await page.waitForSelector('[data-testid="flash-back"]');
  await page.click('[data-testid="flash-ok"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="flash-index"]')?.textContent === '2');
  const rec = await page.evaluate(() => Object.values(window.__finQuiz.S.flash).find((r) => r.stage === 1));
  assert(rec && Math.abs(rec.due - Date.now() - 864e5) < 6e5, `記得後應排入 1 天後：${JSON.stringify(rec)}`);
  await page.click('[data-testid="flash-card"]');
  await page.click('[data-testid="flash-again"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="flash-index"]')?.textContent === '3');
  const total1 = Number((await page.textContent('.practice-top')).match(/\/\s*(\d+)/)[1]);
  assert(total1 === total0 + 1, `不記得的卡片應在本輪再出現：${total0} → ${total1}`);
  await page.reload();
  const saved = await page.evaluate(async () => Object.keys((await window.__finQuiz.db.kvGet('flash')) || {}).length);
  assert(saved >= 2, '閃卡進度未保存');
});

await check('錯題原因：答錯時標記原因、錯題本統計與依原因重練、弱點分析顯示主要錯因', async () => {
  await nav('#/subject/life');
  await page.waitForSelector('[data-testid="start-practice"]');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('article.question');
  const qid = await answer(false);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="reason-chips"]');
  await page.click('[data-reason="number"]');
  await page.waitForFunction((id) => window.__finQuiz.S.stats.get(id).wrongReason === 'number', qid);
  await nav('#/wrong/life');
  await page.waitForSelector('[data-testid="reason-top"]');
  assert((await page.textContent('[data-testid="reason-top"]')) === '記錯數字', '錯題原因統計不符');
  await page.click('[data-testid="reason-filter-number"]');
  await page.waitForSelector('article.question');
  assert((await curQid()) === qid, '依原因重練的題目不符');
  const st = await page.evaluate((id) => window.__finQuiz.S.stats.get(id), qid);
  assert(st.reasonCounts?.number === 1, '原因次數未累計');
});

await check('相似題推薦：答錯後列出同章節或同法條題目，可一鍵練習', async () => {
  await nav('#/subject/trust');
  await page.waitForSelector('[data-testid="start-practice"]');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('article.question');
  const qid = await answer(false);
  await page.click('[data-testid="submit"]');
  await page.waitForSelector('[data-testid="similar"]');
  const ok = await page.evaluate((id) => {
    const { S } = window.__finQuiz; const q = S.q.get(id);
    const ids = document.querySelector('[data-testid="similar-start"]').dataset.similar.split(',');
    return ids.length >= 1 && !ids.includes(id) && ids.every((x) => S.q.get(x)?.subject === q.subject);
  }, qid);
  assert(ok, '相似題不符（應為同科目、排除原題）');
  await page.click('[data-testid="similar-start"]');
  await page.waitForFunction(() => document.querySelector('.practice-top')?.textContent.includes('相似題'), null, { timeout: 8000 }).catch(() => {});
  assert((await page.textContent('.practice-top')).includes('相似題'), '未進入相似題練習');
});

await check('模擬考時間分析：記錄每題作答時間，成績頁顯示平均、建議每題時間與最花時間的題目', async () => {
  await page.goto(BASE + '#/exam-intro/ethics');
  await page.waitForSelector('[data-testid="start-mock"]');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="countdown"]');
  for (let i = 0; i < 3; i++) { await page.waitForTimeout(700); await examAnswer(); await examNext(); }
  await page.click('[data-testid="submit-exam"]');
  await page.waitForSelector('[data-testid="time-analysis"]');
  const txt = await page.textContent('[data-testid="time-analysis"]');
  assert(txt.includes('36 秒'), `建議每題時間應為 36 秒（60 分鐘 / 100 題）：${txt.slice(0, 120)}`);
  assert(await page.locator('[data-testid="time-analysis"] .slow-list li').count() >= 3, '缺少最花時間的題目');
  const avg = await page.textContent('[data-testid="avg-sec"]');
  assert(/[1-9]/.test(avg), `平均每題時間應大於 0：${avg}`);
});

await check('考前一頁總複習：列出最常錯題目、未記牢數字、規則與重點，可一鍵練習', async () => {
  const qid = await page.evaluate(async () => {
    const { S, db } = window.__finQuiz; const q = [...S.q.values()].find((x) => x.subject === 'ethics' && x.sourceType === 'original' && !S.stats.get(x.id));
    const st = { qid: q.id, subject: 'ethics', part: q.part, chapter: q.chapter, attempts: 6, correct: 1, wrongCount: 9, inWrong: true };
    S.stats.set(q.id, st); await db.put('qstats', st); return q.id;
  });
  await nav('#/subject/ethics');
  await page.waitForSelector('[data-testid="cram-entry"]');
  await page.click('[data-testid="cram-entry"]');
  await page.waitForSelector('[data-testid="cram-wrong"]');
  assert((await page.textContent('[data-testid="cram-rules"]')).includes('70'), '缺少考試規則');
  assert(await page.locator('[data-testid="cram-cheat"] tr').count() >= 1, '缺少未記牢的數字');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '總複習頁不應出現橫向捲動');
  const first = await page.textContent('[data-testid="cram-item"] >> nth=0');
  assert(first.includes('答錯 9 次'), `最常錯的題目應排第一：${first.slice(0, 80)}`);
  await page.click('[data-testid="cram-practice"]');
  await page.waitForFunction(() => location.hash.startsWith('#/practice'));
  await page.waitForSelector('article.question');
  assert(await page.evaluate((id) => document.querySelector('article.question').dataset.qid === id, qid), '總複習練習第一題應為最常錯題目');
});

await check('模擬考配速提示：顯示進度與每題可用時間、落後時警示、可在題庫頁關閉', async () => {
  await page.goto(BASE + '#/exam-intro/trust');
  await page.waitForSelector('[data-testid="start-mock"]');
  await page.click('[data-testid="start-mock"]');
  await page.waitForSelector('[data-testid="pace"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="pace"]').textContent.includes('進度正常'));
  assert((await page.textContent('[data-testid="pace"]')).includes('剩 50 題'), '配速提示題數不符');
  const sid = await page.evaluate(() => location.hash.split('/').pop());
  await page.evaluate(async (id) => {
    const { db } = window.__finQuiz; const s = await db.get('sessions', id); const sec = s.sections[s.cur];
    sec.startedAt -= 20 * 60e3; sec.deadline -= 20 * 60e3; await db.put('sessions', s);
  }, sid);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[data-testid="pace"]')?.textContent.includes('落後'));
  assert(await page.locator('[data-testid="pace"].ng').count() === 1, '落後時應以警示樣式顯示');
  await nav('#/bank');
  await page.waitForSelector('[data-testid="pace-toggle"]');
  await page.uncheck('[data-testid="pace-toggle"]');
  await page.waitForFunction(() => window.__finQuiz.S.settings.pacing === false);
  await page.goto(BASE + '#/exam/' + sid);
  await page.waitForSelector('[data-testid="countdown"]');
  assert(await page.locator('[data-testid="pace"]').count() === 0, '關閉後不應顯示配速提示');
  await nav('#/bank');
  await page.check('[data-testid="pace-toggle"]');
  await page.waitForFunction(() => window.__finQuiz.S.settings.pacing === true);
});

await check('字體大小：題庫頁切換小中大、練習頁 Aa 循環切換、重新開啟保留', async () => {
  await nav('#/bank');
  await page.waitForSelector('[data-testid="font-card"]');
  await page.click('label:has([data-testid="font-l"])');
  await page.waitForFunction(() => document.documentElement.dataset.font === 'l');
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.font === 'l');
  await nav('#/subject/ethics');
  await page.waitForSelector('[data-testid="start-practice"]');
  await page.click('[data-testid="start-practice"]');
  await page.waitForSelector('.stem');
  const big = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.stem')).fontSize));
  assert(big > 20, `大字體題幹字級應大於 20px：${big}`);
  await page.click('[data-testid="fs-cycle"]');
  await page.waitForFunction(() => document.documentElement.dataset.font === 's');
  const small = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.stem')).fontSize));
  assert(small < 18, `小字體題幹字級應小於 18px：${small}`);
  await page.click('[data-testid="fs-cycle"]');
  await page.waitForFunction(() => !document.documentElement.dataset.font);
});

await check('考試要點與報名注意事項：首頁入口在選項前、三科切換、內容與官方來源', async () => {
  await nav('#/');
  await page.waitForSelector('[data-testid="guide-entry"]');
  const before = await page.evaluate(() => { const g = document.querySelector('[data-testid="guide-entry"]'); const q = document.querySelector('.quick'); return !!(g && q && (g.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING)); });
  assert(before, '考試要點入口應位於首頁快捷選項之前');
  await page.click('[data-testid="guide-entry"]');
  await page.waitForSelector('[data-testid="guide"]');
  for (const [id, key] of [['ethics', '250 元'], ['trust', '565 元'], ['life', '600 元']]) {
    await page.click(`[data-testid="guide-tab-${id}"]`);
    await page.waitForFunction((k) => document.querySelector('main')?.textContent.includes(k), key);
    const txt = await page.textContent('main');
    assert(txt.includes('考試要點') && txt.includes('報名注意事項') && txt.includes('資料來源'), `${id} 考試要點頁缺少段落`);
  }
  await nav('#/subject/trust');
  await page.click('[data-testid="subject-guide"]');
  await page.waitForSelector('[data-testid="guide-tab-trust"].on');
});

await check('搜尋題目：關鍵字與科目篩選、標示關鍵字、從結果開始練習', async () => {
  await nav('#/search');
  await page.waitForSelector('[data-testid="search-input"]');
  await page.fill('[data-testid="search-input"]', '信託監察人');
  await page.selectOption('#search-form select[name=s]', 'trust');
  await page.click('[data-testid="search-submit"]');
  await page.waitForSelector('[data-testid="search-count"]');
  const n = Number(await page.textContent('[data-testid="search-count"] b'));
  assert(n >= 10, `信託監察人搜尋結果過少：${n}`);
  assert(await page.locator('[data-testid="search-hit"] mark').count() > 0, '未標示關鍵字');
  const none = await page.evaluate(() => [...document.querySelectorAll('[data-testid="search-hit"]')].some((el) => !el.textContent.includes('信託')));
  assert(!none, '搜尋結果含不相關題目');
  await page.click('[data-testid="search-hit"] >> nth=0 >> [data-act="practice-one"]');
  await page.waitForSelector('article.question');
  assert((await page.textContent('[data-testid="q-index"]')).includes('1'), '未開啟練習');
  // 多關鍵字（AND）
  await nav('#/search?q=' + encodeURIComponent('保險法 復效'));
  await page.waitForSelector('[data-testid="search-count"]');
  const m = Number(await page.textContent('[data-testid="search-count"] b'));
  assert(m > 0 && m < n * 20, `多關鍵字搜尋結果不合理：${m}`);
});

await check('備份與還原：匯出備份檔、清除紀錄後匯入還原，錯題本與統計恢復', async () => {
  await page.goto(BASE + '#/');
  await page.reload();
  await page.waitForSelector('[data-testid="wrong-total"]');
  const before = await page.evaluate(() => ({ wrong: document.querySelector('[data-testid="wrong-total"]').textContent, stats: window.__finQuiz.S.stats.size }));
  assert(before.stats > 0, '測試前應已有作答紀錄');
  await page.goto(BASE + '#/bank');
  await page.waitForSelector('[data-testid="backup-export"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="backup-export"]')]);
  const { readFileSync } = await import('node:fs');
  const file = readFileSync(await dl.path(), 'utf8');
  const obj = JSON.parse(file);
  assert(obj.format === 'fin-quiz-backup/v1' && obj.data.qstats.length === before.stats, '備份檔內容不符');
  await page.click('[data-testid="reset"]'); // dialog 自動確認
  await page.waitForFunction(() => window.__finQuiz.S.stats.size === 0);
  await page.goto(BASE + '#/bank');
  await page.waitForSelector('[data-testid="restore-file"]');
  await page.setInputFiles('[data-testid="restore-file"]', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await page.click('[data-testid="restore-submit"]');
  await page.waitForSelector('[data-testid="restore-log"] p.ok');
  const after = await page.evaluate(() => window.__finQuiz.S.stats.size);
  assert(after === before.stats, `還原後統計題數不符：${after} vs ${before.stats}`);
  assert(String(await wrongTotal()) === before.wrong, '還原後錯題本題數不符');
  // 再還原一次不應重複新增作答歷史
  const again = await page.evaluate(async (f) => window.__finQuiz.restoreBackup(JSON.parse(f)), file);
  assert(again.attempts === 0 && again.qstats === 0, `重複還原不應再新增：${JSON.stringify(again)}`);
});

if (!process.env.BASE_URL) {
  await check('App 更新：偵測到新版時顯示重新載入提示，重新載入後作答紀錄與錯題保留', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const swPath = join(root, 'docs/sw.js');
    const original = readFileSync(swPath, 'utf8');
    try {
      await page.goto(BASE + '#/');
      await page.reload(); // 先重新整理，讀取其他分頁寫入的最新紀錄
      await page.waitForSelector('[data-testid="wrong-total"]');
      const before = await page.evaluate(() => ({ wrong: document.querySelector('[data-testid="wrong-total"]').textContent, stats: window.__finQuiz.S.stats.size }));
      writeFileSync(swPath, original.replace(/const VERSION = '([^']+)';/, "const VERSION = '$1-e2e';"));
      await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
      await page.waitForSelector('#update-banner:not([hidden])', { timeout: 20000 });
      assert((await page.textContent('#update-banner')).includes('作答紀錄會保留'), '更新提示文字不符');
      await Promise.all([page.waitForEvent('load', { timeout: 20000 }), page.click('#update-banner')]);
      await page.waitForSelector('[data-testid="wrong-total"]');
      const after = await page.evaluate(() => ({ wrong: document.querySelector('[data-testid="wrong-total"]').textContent, stats: window.__finQuiz.S.stats.size }));
      assert(after.wrong === before.wrong && after.stats === before.stats, `更新後紀錄改變：${JSON.stringify({ before, after })}`);
      const keys = await page.evaluate(() => caches.keys());
      assert(keys.some((k) => k.endsWith('-e2e')), '新版快取未啟用');
    } finally {
      writeFileSync(swPath, original);
    }
  });
}

await check('頁面沒有 JavaScript 錯誤', async () => { assert(!errors.length, errors.join('\n')); });

await browser.close();
if (server) server.close();
const failed = results.filter((r) => r[0] === '✗');
console.log(`\n${results.length - failed.length}/${results.length} 項通過`);
process.exit(failed.length ? 1 : 0);
