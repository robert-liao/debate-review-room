# 使用說明：用 AI 代理操作（skill）

給有在用 AI 代理（例如 Claude Code）的人：從錄音到檢討影片，**全程用說的**。代理照這個 repo 的 skill（[`.claude/skills/review-room/SKILL.md`](../.claude/skills/review-room/SKILL.md)）下指令、處理錯誤、回報結果。

> 文中截圖都是**合成的範例**（虛構的辯題與內容），不是真實練習賽。

## 你需要

| 項目 | 說明 |
|---|---|
| Apple Silicon 的 Mac | 語音轉文字用 MLX，目前只能在 Apple Silicon 上跑 |
| uv、Node、ffmpeg | `brew install uv node ffmpeg` |
| AI 代理 | Claude Code 會自動讀到 skill；Codex、Antigravity 等會讀 `AGENTS.md` 的代理，能從 `AGENTS.md` 找到 skill，但能不能當 skill 使用未查證 |
| （選用）其他家 AI 的命令列工具 | 要叫其他家做 AI 檢查時：ChatGPT 用 `codex`、Gemini 用 `agy`、Claude 用 `claude`，先各自登入一次 |

第一次使用：下載這個 repo，在 repo 資料夾裡開代理，說「**幫我把環境裝好**」。代理會執行 `uv sync` 與 `npm install`。

## 整個流程

```mermaid
sequenceDiagram
    actor 你
    participant 代理 as AI 代理（照 skill）
    participant 工具 as 處理工具（drr、npm）
    participant 檢討包 as data/packages/場次
    你->>代理: 「處理 data/raw 裡新的錄音」
    代理->>你: 確認場次名稱、問辯題與隊名
    代理->>工具: drr process（轉檔、語音轉文字、找環節）
    工具->>檢討包: 逐字稿、時間軸
    代理->>你: 13 個環節，4 個待確認
    你->>代理: 「跑 AI 檢查」
    代理->>工具: 匯出檔 → 讀逐字稿作答 → 匯入
    代理->>你: 校正 110 句字幕、標出 538 句是誰講的、剩 1 個待確認
    你->>你: 開檢討台：看比賽、按 R 錄意見
    你->>代理: 「意見轉文字，輸出整場版」
    代理->>工具: drr comments、npm run export
    工具->>檢討包: exports/full.mp4
```

## 你可以這樣說

| 你說 | 代理會做 |
|---|---|
| 處理 data/raw 裡新的錄音 | 找出還沒處理的檔案，確認檢討包名稱、問辯題與隊名，跑 `drr process`（1 小時錄音約 4～6 分鐘），回報環節數、待確認、沒錄到的環節 |
| 判斷自由辯論換邊 | 用聲紋判斷自由辯論此刻是哪一方（`drr voice`） |
| 幫我跑 AI 檢查 | **代理自己讀**整份逐字稿：校正字幕、標出質詢與自由辯論每句是誰講的、確認待確認環節的起點，寫回後給你摘要 |
| 用 codex 跑 AI 檢查 | 叫其他家的 AI 做同樣的事（用你自己的訂閱）：`npm run agent -- run … --via codex`（也可以用 `claude`、`agy`），一場約 2～6 分鐘 |
| 開檢討台 | 告訴你怎麼開、怎麼操作；建議你在自己的終端機開 |
| 把教練意見轉成文字 | `drr comments` |
| 打包給教練 | `drr share`，做出一個 zip（在 `data/outbox/`），你放進共用的雲端硬碟資料夾 |
| 收回教練的意見 | `drr receive`，把教練交回的意見與修正併進來，兩邊都改過的會列出來 |
| 輸出整場版／精華版 | `npm run export`，影片在檢討包的 `exports/` |

## 範例對話

> **你**：處理 data/raw 裡新的錄音
>
> **代理**：找到 1 個還沒處理的檔案：`練習賽 (2026-11-30).mp4`。檢討包名稱用 `2026-11-30` 可以嗎？辯題和隊名要填嗎（可以留空）？
>
> **你**：好，都留空
>
> **代理**：處理完成（4 分 12 秒）：13 個環節，4 個待確認，沒有缺漏的環節。要接著判斷自由辯論換邊、跑 AI 檢查嗎？
>
> **你**：都要，AI 檢查你直接做
>
> **代理**：校正了 112 句字幕（例如「深論」→「申論」），標出 540 句是誰講的（質詢與自由辯論）。環節起點：
>
> | 環節 | 原起點 → 新起點 | 有把握 | 理由 |
> |---|---|---|---|
> | 反方三辯質詢正方一辯 | 4:34 → 4:31 | 是 | 招呼語在前一句 |
> | 正方三辯質詢反方一辯 | 不變 | 是 | 停頓後直接開始提問 |
> | 反方二辯質詢正方二辯 | 20:28 → 20:31 | 否 | 前一句像試音，請你確認 |
> | 正方二辯質詢反方二辯 | 不變 | 是 | 招呼後開始質詢 |
>
> 還剩 1 個待確認。要開檢討台嗎？

（範例的內容是虛構的。）

## 在檢討台看結果

代理做完後，用檢討台檢查剩下的待確認、錄教練意見。操作方式和[一般使用者的說明](guide-web.md)一樣：

- 按 `]` 只會跳到 AI 沒把握的環節。
- AI 改過的環節，側欄的「AI 檢查」清單列出原本 → 新的起點與理由，可以接受或還原。

![AI 檢查清單](images/05-ai-check.jpg)

## AI 檢查的三種方式

AI 檢查做的事：讀整份逐字稿，**校正字幕**的錯字、**標出質詢與自由辯論每句是誰講的**（色塊逐句換人亮）、**確認待確認環節的起點**。

三種方式用同一套判斷規則（[`web/src/agent-skill.md`](../web/src/agent-skill.md)），結果可以互相比較：

| 方式 | 怎麼觸發 | 特色 |
|---|---|---|
| 代理自己做 | 「幫我跑 AI 檢查」 | 不用另外登入 |
| 叫其他家的命令列 | 「用 codex 跑 AI 檢查」 | 用你自己的訂閱；在空的暫存資料夾裡跑、只准回答 |
| 網頁匯出 | 檢討台「匯出給 AI 檢查」 | 不用命令列，教練也能做 |

三種方式用同一份匯出檔、同一個匯入檢查：不合理的筆數（校正改動太大、發言者不屬於該環節等）不採用。

## 輸出的影片

| 比賽中 | 教練意見 |
|---|---|
| ![影片：比賽中](images/06-video-match.jpg) | ![影片：教練意見](images/07-video-comment.jpg) |

## 隱私

- 這是公開 repo：`data/` 裡的錄音、逐字稿、教練意見一律不 commit，skill 也會遵守。
- AI 檢查送到雲端的是待確認環節前後的**逐字稿片段**，不含錄音。**有未成年選手的話，請先取得同意。**

## 不用代理也可以

skill 底下呼叫的都是一般指令，自己打也行：

```sh
# 處理（在 processing/）
uv run drr process "../data/raw/錄音.m4a" ../data/packages/2026-11-30
uv run --group voice drr voice ../data/packages/2026-11-30      # 自由辯論換邊（先 uv sync --group voice）
uv run drr comments ../data/packages/2026-11-30                  # 教練意見轉文字
uv run drr share ../data/packages/2026-11-30                     # 打包給教練，zip 在 data/outbox/
uv run drr receive ../data/packages/2026-11-30 <交回的資料夾或 zip>  # 收回意見與修正

# AI 檢查、輸出（在 web/）
npm run agent -- run ../data/packages/2026-11-30 --via codex     # 或 claude、agy
npm run export -- ../data/packages/2026-11-30 full               # 或 highlight
npm run build && npx vite preview --port 5173                    # 開檢討台
```

每個指令的細節見 [architecture.md](architecture.md)。
