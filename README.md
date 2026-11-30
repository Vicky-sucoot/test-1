# 金融證照刷題站

繁體中文、手機優先的 PWA 刷題 App，可加入 iPhone 主畫面並離線使用。涵蓋三科：

- 金融市場常識與職業道德（分「金融市場常識」「職業道德」兩個練習區）
- 信託業業務人員信託業務專業測驗（一般測驗）
- 人身保險業務員資格測驗

內建三科各 300 題原創模擬題（共 900 題）、證基會「金融市場常識與職業道德」官方題庫 1,174 題（116年版 Part I 558 題、113年版 Part II 616 題），台灣金融研訓院信託業務專業測驗第61–63期官方歷屆試題 390 題（每期信託法規 50 題＋信託實務 80 題；信託法規乙科第43–45期與同期信託法規為同一試卷，已標示乙科期別），以及考選部 111–115年普通考試「人身保險代理人」四科測驗題 800 題、113–115年「人身保險經紀人」測驗題 264 題（與代理人共用或重複的題目已併入同一題）與申論題 58 題；另有信託、金融常識原創申論題各 8 題（兩科官方測驗全為選擇題）。申論題都附出題分析與參考解答。每題附白話詳解（官方題的詳解標示「編寫解析」，原創題另附易誤選說明）；涉及法規的題目附條文連結與查核日期。官方題的收錄狀況見 [OFFICIAL_SOURCES.md](OFFICIAL_SOURCES.md)。

## 功能

- **首頁**：三科入口與練習進度、「繼續上次進度」、「重練錯題」（顯示待重練總題數）、離線準備狀態、加入主畫面教學。
- **分類練習**：可依練習區、章節、題目來源、歷屆期別篩選，也可只練未做過的題目。送出答案後留在原題看詳解，按「下一題」才換題；最後一題的按鈕改為「查看練習結果」。
- **申論題分析與解答**：科目頁的「查看申論題」進入（人身保險：考選部代理人、經紀人國考原題 58 題；信託、金融常識：原創申論題各 8 題，標示「原創模擬題」）。每題有原題、配分、考選部試題連結、「出題分析與作答架構」及「參考解答」（標示「編寫解答」），可先在「我的擬答」寫下答案（只存在本機），再展開對照。
- **錯題本與收藏**：
  - 各科獨立。練習答錯立即加入；測驗類的錯題在交卷後加入。
  - 重練答對一次即移出，並顯示「已從錯題本移出」；歷史作答與累計答錯次數會保留，之後再答錯會自動加回。
- **正式模擬考**：
  - 依官方簡章設定題數、時間、配分與合格規則；考前顯示規則、版本與官方來源。
  - 支援倒數、跳題、標記、暫存續考、手動交卷，時間到自動交卷。
  - 剩餘時間以實際截止時間計算；重新開啟時若已到期，會自動交卷。
  - 三科原創題量都足以組成符合官方題數的完整模擬考（信託 50＋80 題、人身保險 100＋50 題、金融常識 100 題）；若篩除待審或不適用版本後題量不足，會顯示實際可用題數，並提供單節模擬與短測驗。
- **短測驗**：自訂題數與時間限制，同一回不重複抽題。
- **成績與紀錄**：得分或正確率、用時、各章節表現、逐題作答與詳解、各科統計。
- **重複題自動略過**：匯入的題目若與已收錄題目重複，App 會自動略過，並在匯入結果與「題庫」頁顯示略過題數。
- **題庫匯入**：
  - JSON／CSV 格式，只存在本機的 IndexedDB，不上傳。
  - 支援官方題的期別、版本、原題號，以及法規修訂題的「當期官方答案／現行規定說明」。
  - 待審題不會進入練習與模擬考。
- **離線與更新**：Service Worker 預先快取全部檔案與題庫，可離線冷啟動。App 或題庫更新時會提示重新載入，作答紀錄保留。

## 啟動

不需要安裝任何套件（Node 18 以上）：

```bash
npm start
```

開啟 http://localhost:8080/ 。站點檔案都在 `docs/`，是純靜態網站，沒有建置步驟。

## 題庫

| 檔案 | 說明 |
|---|---|
| `bank-src/*.txt` | 原創題人工撰寫原稿（格式說明見 `tools/build-bank.mjs` 開頭） |
| `docs/data/banks/*-original.json` | 獨立題庫資料檔（App 實際載入） |
| `docs/data/catalog.json` | 科目、章節、考試規則、官方來源與版本 |
| `docs/samples/import-sample.json`、`.csv` | 匯入格式範例 |

官方題來源在 `bank-src/official/`（PDF 解析結果與每題解析 TSV），由 `tools/build-official.mjs` 產生 `docs/data/banks/ethics-sfi*.json` 與 `trust-tabf*.json`：

- 證基會題庫：`tools/parse-sfi-pdf.py` 解析 PDF，解析檔 `sfi*.tsv`（題號、章節代碼、編寫解析）。
- 考選部國家考試：`tools/parse-moex-pdf.py` 解析試題、標準答案與更正答案 PDF，解析檔 `life/moex<年度>-<類科>-<科目>.tsv`（目前代理人 111–115年、經紀人 113–115年；113–115年代理人沿用舊檔名 `moex<年度>-<科目>.tsv`）；與其他類科共用或重複的題目在建置時自動併入既有題目並標示「亦見於」，TSV 只需寫新題目。法規修訂或答案有疑義的題目寫在 `life/overrides.json`（鍵值為「年度-科目-題號」，經紀人為「年度-304-科目-題號」）。新增年度或類科時在 `tools/build-official.mjs` 的 `MOEX_EXAMS` 加一筆。申論題原稿在 `bank-src/essays/*.json`（`sourceType: original` 為原創題），建置時產生 `docs/data/essays.json`。
- 信託歷屆試題：`tools/parse-tabf-pdf.py` 解析官方試題與答案 PDF，解析檔 `trust/p<期>-<law|practice>.tsv`（題號、章節代碼、法規依據、編寫解析）。官方公布兩個選項皆給分的題目，以 `acceptAnswers` 記錄，選任一個都算答對。
- 法規名稱與全國法規資料庫連結的對照在 `tools/law-refs.mjs`，原創題與官方題共用。

修改原稿後，用下面的指令重建題庫並更新 Service Worker 快取清單。建置時會自動去除重複題（`tools/dedup-banks.mjs`）：同一科目中題幹與選項相同，或題幹、選項相似度都達 90% 且正解相同者，只保留先收錄的一題（官方歷屆試題 → 官方公開題庫 → 原創題），並在保留題標示「亦見於」原出處；原創題若與官方題重複會讓建置失敗，需改寫。

```bash
npm run build
```

### 題庫驗證

```bash
npm run validate
```

驗證內容：

- 三科各 300 題可使用的原創題（目標數由 `docs/data/catalog.json` 的 `originalTarget` 設定），編號 001–300 連續。
- ID 不重複，選項完整不重複，正解對應到選項。
- 詳解、易誤選說明、「編寫解析」標示、來源與章節欄位齊全。
- 有法規依據的題目附查核日期。
- 題幹高度相似的重複題會提出提醒。
- 標為 `"status": "pending"` 的待審題另外列出，不計入 300 題。
- 全站不得有重複題（題幹與選項相同者）。
- 官方題：每題附詳解、官方網址與原題號；原題號依科目（信託法規、信託實務）分別檢查是否連續；歷屆試題須有期別與科目。

驗證準備匯入的檔案：

```bash
node tools/validate-bank.mjs my-bank.json
```

```bash
node tools/validate-bank.mjs my-bank.csv ethics official_bank
```

### 匯入格式（JSON）

```json
{
  "format": "fin-quiz-bank/v1",
  "bank": { "id": "trust-63", "subject": "trust", "sourceType": "official_past", "title": "第63期", "period": "第63期", "sourceUrl": "https://..." },
  "questions": [
    { "id": "63-law-01", "originalNo": "1", "part": "law", "chapter": "信託法", "stem": "…", "options": ["…","…","…","…"], "answer": "A",
      "explanation": "…", "legalBasis": ["信託法第2條"], "checkedDate": "2026-11-27",
      "currentRule": { "note": "現行規定說明", "currentAnswer": "C", "basis": "官方依據", "checkedDate": "2026-11-27" } }
  ]
}
```

欄位說明：

- `subject`：`ethics`、`trust` 或 `life`。
- `sourceType`：`official_bank`（官方公開題庫）、`official_past`（官方歷屆試題）或 `original`（原創模擬題）。
- `part`：ethics 為 `market`／`ethics`；trust 與 life 為 `law`／`practice`。
- `answer`：可填字母或 1 起算的數字。
- `acceptAnswers`（選用）：官方公布多個選項皆給分時填入，例如 `["A", "D"]`。
- 有 `currentRule` 的題目，會同時顯示當期官方答案與現行規定，並排除於現行模擬考。

官方公開題庫可以在 `bank` 加上 `version`、`effectiveFrom`、`effectiveTo`，App 會依使用者設定的應考日期選擇適用版本。

## 測試

```bash
npm test
```

以 Playwright（Chromium，iPhone 13 尺寸）跑 18 項端對端驗收，涵蓋：首次載入、篩選、內建信託歷屆試題（期別、科目、原題號、多重給分）、人身保險國考試題（代理人與經紀人期別、法規修訂題、模擬考排除）、申論題頁（擬答保存、分析與解答）、手動換題、錯題流程、三科正式模擬考（含信託與人身保險兩節制、到期自動交卷、配分與合格規則）、短測驗、匯入、離線冷啟動後的刷題、續考、交卷與紀錄，弱點分析、搜尋題目、備份與還原，以及 App 更新提示與紀錄保留。

對已部署的網址測試：

```bash
BASE_URL=https://<網址>/ npm test
```

## 部署（GitHub Pages）

`docs/` 是完整的靜態站，所有路徑都是相對路徑，可放在任何子路徑下。

**方式 A：從分支部署（最簡單）**

1. 到 GitHub 倉庫 → Settings → Pages。
2. Source 選「Deploy from a branch」。
3. Branch 選本專案所在分支，資料夾選 `/docs`，按 Save。
4. 約 1 分鐘後，網址為 `https://<帳號>.github.io/<倉庫>/`（HTTPS）。

**方式 B：GitHub Actions**

1. Settings → Pages → Source 選「GitHub Actions」。
2. 合併到 `main` 或手動執行 `.github/workflows/pages.yml`，會先建置、驗證題庫再部署。

其他靜態主機（Netlify、Cloudflare Pages、Vercel）把發布目錄設為 `docs`、不需要建置指令即可。Service Worker 必須在 HTTPS 下才會運作。
