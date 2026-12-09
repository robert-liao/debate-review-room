# debate-review-room 練習賽檢討台

把練習賽的錄音或錄影，變成看得到「誰在講」的檢討頁：辯士的色塊在發言時亮起，教練邊聽邊暫停、錄下當下的意見，最後輸出附時間軸的檢討影片，讓選手之後自己看。

![檢討台](docs/images/02-review.jpg)

<sub>截圖是合成的範例（虛構的辯題與內容）。</sub>

## 要解決的問題

- 練習賽常常只有錄音。教練聽的時候沒有畫面，要分辨每句話是誰講的，很容易分心。
- 教練和選手常常不是同時檢討：教練有空先看、給意見，選手之後再看。

## 怎麼運作

```mermaid
flowchart LR
    A[練習賽<br>錄音／錄影] -->|處理| B[檢討包<br>逐字稿＋環節]
    B -->|AI 修正環節起點（選用）| B
    B -->|檢討台| C[教練看誰在講<br>按 R 錄意見]
    C -->|輸出| D[檢討影片<br>整場版／精華版]
```

1. **處理**（本機）：把錄音轉成文字，再切成一個個環節（正方一辯申論、反方三辯質詢正方一辯……），找出**每個環節從第幾秒開始**，檢討台才知道什麼時候該亮誰的色塊。程式靠主席宣告、「謝謝主席」這類開場招呼、停頓與賽制規定的時長來找。有些環節的起點找不準，例如正式開講前有試音、閒聊，或講錯順序又重來，程式就標「**待確認**」。
2. **AI 檢查**（選用）：讓 AI 讀待確認環節前後的逐字稿，判斷**辯士真正開口的是哪一句**，把那個環節的起點改過來。不用 AI 的話，也可以自己在檢討台聽、手動修正。AI 可以用你自己訂閱的 ChatGPT、Gemini 或 Claude。
3. **檢討**（瀏覽器）：正在講的人的色塊亮起。教練想給意見時按 R 暫停、錄音，再按一次接著播。
4. **輸出**：播到教練意見的地方，畫面停住、教練色塊亮起、播意見，講完接著播比賽。

| 輸出的影片：比賽中 | 輸出的影片：教練意見 |
|---|---|
| ![比賽中](docs/images/06-video-match.jpg) | ![教練意見](docs/images/07-video-comment.jpg) |

第一版支援序曦盃賽制。

## 怎麼使用：選一種

| | 一般使用者 | 有在用 AI 代理的人 |
|---|---|---|
| 適合 | 教練、選手 | 負責處理錄音的人、習慣用 Claude Code 等 AI 代理的人 |
| 要會什麼 | 開瀏覽器、選資料夾 | 用說的就好，代理幫你下指令 |
| 能做什麼 | 檢討、錄意見、修正環節、用自己的 AI 檢查 | 從錄音到影片全部：處理錄音、AI 檢查、輸出影片 |
| 說明 | **[檢討台網頁使用說明](docs/guide-web.md)** | **[用 AI 代理操作（skill）](docs/guide-agent.md)** |

不用代理、想自己下指令的話，指令列在 [AI 代理說明的最後](docs/guide-agent.md#不用代理也可以)。

## 狀態

- **第 1 階段技術驗證**：處理流程、檢討台、輸出影片都能跑；三場真實練習賽的結果見[報告](docs/experiments/2026-12-09-phase1.md)與 [AI 檢查的比較](docs/experiments/2026-12-09-ai-check.md)。
- **還沒做**：檢討台放上網（現在要在電腦上開）、檢討包怎麼交給教練（[待決 D-015](docs/decisions.md)）。見[開發路線](docs/roadmap.md)。

## 文件

| 文件 | 內容 |
|---|---|
| [docs/guide-web.md](docs/guide-web.md) | 使用說明：檢討台網頁（一般使用者） |
| [docs/guide-agent.md](docs/guide-agent.md) | 使用說明：用 AI 代理操作（skill） |
| [docs/roadmap.md](docs/roadmap.md) | 開發路線與各階段驗收 |
| [docs/decisions.md](docs/decisions.md) | 已決定、暫行與待決的事項 |
| [docs/domain-model.md](docs/domain-model.md) | 名詞與檢討包格式 |
| [docs/architecture.md](docs/architecture.md) | 處理流程、AI 檢查、檢討台與輸出的做法 |
| [docs/experiments/](docs/experiments/) | 技術驗證報告（只有數字與結論） |
| [formats/README.md](formats/README.md) | 賽制檔 |

## 隱私

練習賽的錄音、錄影、逐字稿、教練意見與辯士姓名都不進這個 repo。本機測試資料放在 `data/`，已被 git 忽略。說明文件的截圖都是合成的範例，可以用 `processing/tools/make_demo.py` 重新產生。

## 授權

[MIT](LICENSE)
