# debate-review-room 練習賽檢討台

把練習賽的錄音或錄影，變成看得到「誰在講」的檢討頁：辯士的色塊在發言時亮起，教練邊聽邊暫停、錄下當下的意見，最後輸出附時間軸的檢討影片，讓選手之後自己看。

> **狀態：第 1 階段技術驗證中。** 處理流程、檢討台、輸出影片都能跑，結果見[第 1 階段報告](docs/experiments/2026-12-09-phase1.md)。

## 要解決的問題

- 練習賽常常只有錄音。教練聽的時候沒有畫面，要分辨每句話是誰講的，很容易分心。
- 教練和選手常常不是同時檢討：教練有空先看、給意見，選手之後再看。

## 怎麼運作（規劃）

1. **處理**（本機）：把錄音轉成文字，找出主席的環節宣告（例如「接下來是正方二辯申論」），對照賽制的環節順序，標出每一段是誰在講，做成「檢討包」。
2. **檢討**（瀏覽器）：左邊正方、右邊反方，正在講的人的色塊亮起。教練想給意見時暫停、錄音，再接著播。
3. **輸出**：
   - 整場版：播到教練暫停的地方，比賽畫面停住、教練色塊亮起、播教練的意見，講完接著播比賽。
   - 精華版：每則意見加上前面一段比賽。
   - 兩種影片的底部都有時間軸：環節依正反方上色，教練意見用另一種顏色標出。

第一版支援序曦盃賽制。

## 使用方式（開發中）

需要：Apple Silicon 的 Mac、[uv](https://docs.astral.sh/uv/)、Node、ffmpeg。

```sh
# 1. 處理：練習賽紀錄 → 檢討包（會問辯題與隊名，可留空）
cd processing
uv run drr process "../data/raw/練習賽.m4a" ../data/packages/2026-12-05

# （選用）自由辯論換邊：用聲紋判斷此刻是哪一方
uv sync --group voice && uv run --group voice drr voice ../data/packages/2026-12-05

# 2. 檢討：開檢討台，按「開啟檢討包」選上面的資料夾（用電腦版 Chrome）
cd ../web && npm install && npm run dev

# （選用）AI 檢查待確認：用你自己訂閱的 AI（codex、claude、agy）
cd ../web && npm run agent -- run ../data/packages/2026-12-05 --via codex
# 或在檢討台按「匯出給 AI 檢查」，上傳到慣用的 AI，再把回答貼回來

# 3. 教練意見轉文字，再輸出影片
cd ../processing && uv run drr comments ../data/packages/2026-12-05
cd ../web && npm run export -- ../data/packages/2026-12-05 full       # 整場版
cd ../web && npm run export -- ../data/packages/2026-12-05 highlight  # 精華版
```

影片會輸出到檢討包的 `exports/`。

用 AI 代理（例如 Claude Code）的話，可以直接用說的：「處理 data/raw 裡的新錄音」「幫我跑 AI 檢查」。做法寫在 [.claude/skills/review-room/SKILL.md](.claude/skills/review-room/SKILL.md)。

## 文件

| 文件 | 內容 |
|---|---|
| [docs/roadmap.md](docs/roadmap.md) | 開發路線與各階段驗收 |
| [docs/decisions.md](docs/decisions.md) | 已決定、暫行與待決的事項 |
| [docs/domain-model.md](docs/domain-model.md) | 名詞與檢討包格式 |
| [docs/architecture.md](docs/architecture.md) | 處理流程、檢討台與輸出的做法 |
| [docs/experiments/](docs/experiments/) | 技術驗證報告（只有數字與結論） |
| [formats/README.md](formats/README.md) | 賽制檔 |

## 隱私

練習賽的錄音、錄影、逐字稿、教練意見與辯士姓名都不進這個 repo。本機測試資料放在 `data/`，已被 git 忽略。公開的範例只用合成資料，或取得當事人同意的資料。

## 授權

[MIT](LICENSE)
