---
name: review-room
description: 練習賽檢討台的操作流程。使用者說要處理練習賽錄音或錄影、做成檢討包、跑 AI 檢查待確認、判斷自由辯論換邊、教練意見轉文字、輸出整場版或精華版影片、開檢討台時使用。
---

# 練習賽檢討台操作

使用者用說的（「處理新的錄音」「跑 AI 檢查」「輸出影片」），你照這份下指令、處理錯誤、回報。名詞照 `docs/domain-model.md`，全程用台灣正體中文。

## 開始前

- **路徑**：在 repo 根目錄下操作。原始錄音錄影放 `data/raw/`，檢討包在 `data/packages/<名稱>/`。
- **環境**：處理需要 Apple Silicon 的 Mac，以及 uv、Node、ffmpeg。第一次使用先跑：
  ```sh
  (cd processing && uv sync)
  (cd web && npm install)
  ```
- **隱私**（D-013）：這是公開 repo，`data/` 裡的東西一律不 commit。回報時只說數字與判斷，不大段貼逐字稿。私人 repo 照該 repo 的 `AGENTS.md`。
- **費時的指令**（語音轉文字、輸出影片）用背景執行，等完成通知再回報，不要一直輪詢。

## 1. 處理新的練習賽紀錄

1. 列出 `data/raw/` 裡還沒有對應檢討包的檔案；不只一個就問使用者要處理哪個。
2. 檢討包名稱：檔名裡有日期就用日期（`2026-11-30`），同一天已有檢討包就加 `-2`；跟使用者確認一次。
3. 問辯題、正方隊名、反方隊名（可以都留空，用在語音辨識的提示）。
4. 執行（1 小時的錄音約 4～6 分鐘；第一次會下載語音模型，比較久）：
   ```sh
   cd processing
   uv run drr process "../data/raw/<檔名>" ../data/packages/<名稱> --topic "<辯題>" --pro-team "<正方>" --con-team "<反方>"
   # 都留空就改用 --no-input
   ```
5. 回報：環節數、待確認幾個、沒錄到的環節（比賽開始後才開始錄等）。
6. 問要不要接著做第 2、3 步。

## 2. 自由辯論換邊（選用）

用聲紋判斷自由辯論此刻是哪一方。第一次要裝套件：

```sh
cd processing
uv sync --group voice
uv run --group voice drr voice ../data/packages/<名稱>
```

- 要在對齊之後跑。之後如果重跑 `drr align` 或 `drr process`，聲紋的換邊會被清掉（人工標的會保留），要再跑一次。

## 3. AI 檢查待確認

先問使用者用哪種（沒指定就用 a）：

**a. 你直接在對話裡檢查**

1. 讀線索：
   ```sh
   cd processing
   uv run drr review-context ../data/packages/<名稱>
   ```
   會列出全部環節的起點，以及每個待確認環節的前後環節、附近的開始候選、起點前 90 秒到後 45 秒的逐字稿（含停頓）。要看特定環節加 `--stage <id>`，要看全部加 `--all`；需要更多逐字稿可以直接讀檢討包的 `transcript.json`。
2. 判斷每個待確認環節的起點：**照 `web/src/agent-skill.md` 的規則**。這份也是匯出給其他 AI 的同一套規則，不要另外發明。看不出來就不要改。
3. 寫回：
   ```sh
   # 改起點（秒），有把握加 --sure
   uv run drr set-stage ../data/packages/<名稱> <環節 id> --start <秒> --note "<一句理由>" --sure
   # 起點沒問題，只確認
   uv run drr set-stage ../data/packages/<名稱> <環節 id> --note "<一句理由>" --sure
   # 沒把握：改了但留給使用者確認（不加 --sure）
   ```
   依據是 `manual`（人工修正過）的環節不要動。

**b. 叫其他家的 AI（用使用者自己的訂閱）**

```sh
cd web
npm run agent -- run ../data/packages/<名稱> --via codex   # 或 claude、agy
```

- 需要該家的命令列工具已經登入：ChatGPT 用 `codex`、Claude 用 `claude`、Gemini 用 `agy`（Gemini CLI 已不支援個人帳號）。
- 會先備份 `timeline.json.before-ai`；AI 的原始回答存在檢討包的 `work/`。

**c. 使用者自己用網頁**：檢討台「AI 檢查」→「匯出給 AI 檢查」→ 上傳到慣用的 AI → 把回答貼回來。

不管哪種，都提醒一次：送到雲端 AI 的是待確認環節前後的逐字稿片段，有未成年選手要先取得同意（D-013、D-031）。

**回報**：一張表，列出環節、原起點 → 新起點、有沒有把握、理由，最後寫還剩幾個待確認。

## 4. 開檢討台

建議使用者在自己的 terminal 開。代理開的背景程式可能會被時間上限停掉。

```sh
cd web
npm run build && npx vite preview --port 5173
```

然後告訴使用者：

- 用電腦版 Chrome 開 http://localhost:5173/ ，按「開啟檢討包」，選 `data/packages/<名稱>`。
- 快捷鍵：
  - 空白鍵：播放／暫停
  - R：暫停並錄意見，再按一次存檔並接著播
  - `]` ／ `[`：跳到下一個／上一個待確認
  - N：此刻是環節開始
  - Enter：確認此環節
  - 自由辯論中 ← ／ →：換正方／換反方
  - ⌘＋Z：復原
- 修改會直接寫回資料夾。

## 5. 教練意見轉文字

```sh
cd processing
uv run drr comments ../data/packages/<名稱>
```

## 6. 輸出影片

先做第 5 步，影片的字幕才有意見的文字。

```sh
cd web
npm run export -- ../data/packages/<名稱> full        # 整場版
npm run export -- ../data/packages/<名稱> highlight   # 精華版（每則意見前帶 30 秒）
```

影片在檢討包的 `exports/`。影片只顯示辯位，不顯示姓名（D-016）。

## 7. 其他

- 舊的檢討包字幕有語音辨識的幻覺（同一句重複很多次等）：`uv run drr clean ../data/packages/<名稱>`。
- 只想重新對齊（例如改了規則）：`uv run drr align ../data/packages/<名稱>`。人工修正會保留。

## 出錯時

| 狀況 | 處理 |
|---|---|
| 找不到 `ffmpeg`、`uv`、`node` | 請使用者安裝（Homebrew：`brew install ffmpeg uv node`） |
| 第一次語音轉文字很久 | 正在下載模型（數 GB），等它完成 |
| `codex`、`claude`、`agy` 說沒登入 | 請使用者在自己的 terminal 執行該工具登入一次 |
| AI 回答裡找不到 JSON | 再跑一次，或換一家 |
| 處理或輸出失敗 | 讀錯誤訊息，能修就修；修不了就把錯誤摘要告訴使用者，不要硬試 |

不要改 `formats/` 的賽制檔，不要刪 `data/` 裡的任何東西。
