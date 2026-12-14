# AGENTS.md

練習賽檢討台：把練習賽錄音變成標出「誰在講」的檢討頁，教練邊聽邊錄意見，輸出附時間軸的檢討影片。目前在第 2 階段（自用版）與第 3 階段（教練版），見 `docs/roadmap.md`。

## 依任務讀文件

不要一開始全部讀完，只讀這次任務需要的：

| 任務 | 讀什麼 |
|---|---|
| 所有任務 | `docs/domain-model.md`：名詞與檢討包格式。文件、程式、介面文字都用這裡的名詞；名詞變動先改這份 |
| 寫程式、改流程 | 再讀 `docs/architecture.md` |
| 要做決定、問進度 | `docs/decisions.md`（已決定、暫行、待決）與 `docs/roadmap.md`（階段與驗收）：**不在公開 repo**，見下方「內部文件與練習賽資料」 |
| 加或改賽制 | `formats/README.md` |
| 使用者要處理錄音、跑 AI 檢查、輸出影片等操作 | `.claude/skills/review-room/SKILL.md`（照步驟做） |

## 規則

- 文件、介面文字、對話與進度回報都用台灣正體中文。
- **這是公開 repo。** 練習賽的錄音、錄影、逐字稿、教練意見、辯士與教練姓名、私人連結（雲端硬碟等）一律不進 repo。本機測試資料放 `data/`（git 忽略）。commit 前看一次 `git status`，確認沒有這類檔案。
- 實驗報告只寫數字與結論，不貼逐字稿內容；實驗報告放私人 repo。
- commit 作者用 GitHub 帳號名稱與 noreply 信箱（已用 `git config --local` 設定；換電腦或重新 clone 要重設）。
- 賽制細節寫在 `formats/` 的賽制檔，不寫死在程式裡。
- 賽制規則以使用者提供的規則文件為準；網路上找到的規則可能是舊版。

## 內部文件與練習賽資料

內部過程紀錄（決策 `docs/decisions.md`、開發路線 `docs/roadmap.md`、實驗報告 `docs/experiments/`）與練習賽資料（`data/` 底下），**正本在私人資料 repo**（`debate-review-room-self`，只放資料、不放程式），公開 repo 用 git 忽略、不收。

- 本機兩個 repo 放在同一層時，公開 repo 的這幾個路徑是指向私人 repo 的符號連結，照常讀寫即可：`docs/decisions.md`、`docs/roadmap.md`、`docs/experiments`、`docs/self-decisions.md`，以及 `data/packages`、`data/raw`、`data/work`、`data/groundtruth`、`data/archive`。
- 存檔（備份）：到私人 repo 跑 `scripts/save.sh`（會先壓縮原始錄音錄影再 commit、推上去）；使用者說「存一下」就跑它。
- 換電腦或重新 clone 後重建連結（在公開 repo 根目錄）：

  ```sh
  for f in decisions.md roadmap.md experiments self-decisions.md; do ln -s ../../debate-review-room-self/docs/$f docs/$f; done
  for d in packages raw work groundtruth archive; do ln -s ../../debate-review-room-self/data/$d data/$d; done
  ```

- 沒有私人 repo 的人：這幾份不存在，`data/` 底下自己建資料夾即可。需要決策時問使用者；技術做法的結論寫進 `docs/architecture.md`，名詞與格式寫進 `docs/domain-model.md`。
- 公開 repo 的文件與程式註解不要寫決策編號（D-0xx），也不要連到這幾份。

## 決策與分工

- 使用者負責產品面與辯論專業判斷；技術決定（套件、參數、程式結構）由代理決定，寫進 `docs/decisions.md` 並標「暫行」。
- 需要使用者決定的事先問再動手：每題給編號與一句話的選項，附建議；收到回答當下就寫進 `docs/decisions.md`。
- 不需要使用者決定的步驟直接做，不用每步等確認。
- 同一個事實只在一份正本寫完整，其他地方放連結：名詞與檔案欄位以 `docs/domain-model.md` 為準，階段與驗收以 `docs/roadmap.md` 為準。
- 先讓 1 個真實案例完整走完並檢查，再擴充。
- 長時間的工作邊做邊存檔、分段 commit，中斷了也不會白做。
- 沒讀過、沒實測的第三方資訊（價格、模型、授權條款、瀏覽器支援）標「未查證」或「技術驗證時確認」，不寫成事實。

## 派工：模型與思考強度

主代理派子代理時，照下表指定模型與思考強度，任務說明裡也寫一行：

| 角色 | 模型 | 思考強度 |
|---|---|---|
| 純文件查核（對數字、路徑、指令、決策編號） | sonnet 或 haiku | medium |
| 照程序處理資料（標標準答案、整理清單） | 預設模型 | medium |
| 一般實作（處理腳本、檢討台、文件） | 預設模型 | high |
| 查核（沒參與實作的代理） | 預設模型 | high |
| 主對話 | 預設模型 | high |
| 最高強度（xhigh、max） | — | 只在使用者當次明講時用，做完改回 |

主對話每個工作天或每個大段落換一條新的；脈絡很長時就收尾換新的，靠 `docs/decisions.md` 與 `docs/roadmap.md` 接手。
