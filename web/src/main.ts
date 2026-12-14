// 檢討台：開檢討包、播放、發言標示、錄教練意見。
import skillText from "./agent-skill.md?raw";
import { acceptAgent, applyResult, buildPack, clearAgentSpeakers, extractResult, revertAgent, revertCorrections } from "./agentPack.ts";
import { confirmStage, findReview, markTurn, moveStageStart, nearestStageIndex, stageIndexAt } from "./edit.ts";
import { drawFrame, timelineBarGeometry, type FrameState } from "./render.ts";
import {
  backupAll, backupDelete, backupPut, readFile, readJson, removeFile, writeBlob, writeJson,
} from "./storage.ts";
import type { CoachComment, CommentsFile, Match, Timeline, Transcript } from "./types.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>("view");
const ctx = canvas.getContext("2d")!;
const audio = new Audio();
const status = $<HTMLDivElement>("status");

let dir: FileSystemDirectoryHandle | undefined;
let pkgName = "";
let timeline: Timeline | undefined;
let transcript: Transcript | undefined;
let comments: CoachComment[] = [];
let match: Match | undefined;
let showSubtitles = true;
let playingComment: { comment: CoachComment; el: HTMLAudioElement } | undefined;

let recorder: MediaRecorder | undefined;
let recordStart = 0;
let recordAt = 0;
let chunks: Blob[] = [];
let rerecordTarget: CoachComment | undefined;
let exporting = false;

// 人工修正：復原用的歷史、拖動中的預覽
// 復原用：每一步存下修改前的時間軸與逐字稿
const undoStack: { timeline: Timeline; transcript?: Transcript }[] = [];
let drag: { index: number; preview?: Timeline; moved: boolean } | undefined;

function say(msg: string) {
  status.textContent = msg;
}

function fmt(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 開好檢討包：收起首頁的使用說明，換成檢討畫面 */
function showApp() {
  $("home").hidden = true;
  $("app").hidden = false;
}

// ── 開檢討包
async function openPackage() {
  if (!("showDirectoryPicker" in window)) {
    say("這個瀏覽器不支援開啟本機資料夾，請用電腦版 Chrome 或 Edge。");
    return;
  }
  dir = await (window as unknown as {
    showDirectoryPicker(o: object): Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker({ mode: "readwrite" });
  pkgName = dir.name;
  timeline = await readJson<Timeline>(dir, "timeline.json");
  transcript = await readJson<Transcript>(dir, "transcript.json");
  match = await readJson<Match>(dir, "match.json");
  comments = (await readJson<CommentsFile>(dir, "comments.json"))?.comments ?? [];
  if (!timeline) {
    say("找不到 timeline.json：這個資料夾不是處理好的檢討包。");
    return;
  }
  const file = await readFile(dir, "audio.m4a");
  if (!file) {
    say("找不到 audio.m4a。");
    return;
  }
  audio.src = URL.createObjectURL(file);
  await restoreBackups();
  fillMatchForm();
  renderCommentList();
  renderAIList();
  showApp();
  say(`已開啟 ${pkgName}`);
}

// ── 場次資訊（辯題、隊名可留空）
function fillMatchForm() {
  $<HTMLInputElement>("topic").value = match?.topic ?? "";
  $<HTMLInputElement>("proTeam").value = match?.teams.pro ?? "";
  $<HTMLInputElement>("conTeam").value = match?.teams.con ?? "";
}

async function saveMatch() {
  if (!dir || !match) return;
  match.topic = $<HTMLInputElement>("topic").value.trim();
  match.teams = {
    pro: $<HTMLInputElement>("proTeam").value.trim(),
    con: $<HTMLInputElement>("conTeam").value.trim(),
  };
  await writeJson(dir, "match.json", match);
  say("已儲存場次資訊");
}

// ── 教練意見
async function saveComments() {
  if (!dir) return;
  // 意見的文字是處理流程（drr comments）寫進檔案的；頁面手上的可能是舊的，
  // 存檔前先把檔案裡已經有的文字補回來，不然會被空白蓋掉
  const disk = (await readJson<CommentsFile>(dir, "comments.json"))?.comments ?? [];
  for (const c of comments) {
    const d = disk.find((x) => x.id === c.id && x.file === c.file);
    if (!c.text && d?.text) c.text = d.text;
  }
  comments.sort((a, b) => a.time - b.time);
  const data: CommentsFile = { schema: 1, comments };
  await writeJson(dir, "comments.json", data);
}

function pickMime(): { mime: string; ext: string } {
  for (const [mime, ext] of [
    ["audio/webm;codecs=opus", "webm"],
    ["audio/mp4", "m4a"],
    ["audio/ogg;codecs=opus", "ogg"],
  ]) {
    if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return { mime: "", ext: "webm" };
}

async function toggleRecord(target?: CoachComment) {
  if (recorder) {
    recorder.stop();
    return;
  }
  if (exporting) {
    say("正在輸出影片，做完再錄意見");
    return;
  }
  audio.pause();
  rerecordTarget = target;
  if (target) audio.currentTime = target.time;
  recordAt = target ? target.time : audio.currentTime;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const { mime, ext } = pickMime();
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  chunks = [];
  // 邊錄邊備份：每秒把目前錄到的存進瀏覽器，網頁中斷了下次開啟會救回
  const liveId = `c-${Date.now()}`;
  const liveKey = `${pkgName}/live-${liveId}`;
  const liveStart = performance.now();
  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    chunks.push(e.data);
    if (!dir) return;
    const partial: CoachComment = {
      id: liveId,
      time: Math.round(recordAt * 100) / 100,
      file: `comments/${liveId}-recovered.${ext}`,
      duration: Math.round(((performance.now() - liveStart) / 1000) * 100) / 100,
      text: "",
      createdAt: new Date().toISOString(),
    };
    void backupPut(liveKey, { comment: partial, blob: new Blob(chunks, { type: mime }) }).catch(() => undefined);
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunks, { type: recorder?.mimeType || mime });
    recorder = undefined;
    const dropLive = () => backupDelete(liveKey).catch(() => undefined);
    const old = rerecordTarget;
    rerecordTarget = undefined;
    // 一般錄意見：錄完接著播比賽（暫停、講評、繼續）。重錄：停在原地
    if (!old) void audio.play().catch(() => undefined);
    const id = old ? old.id : `c-${Date.now()}`;
    const c: CoachComment = {
      id,
      time: Math.round(recordAt * 100) / 100,
      // 重錄用新檔名，避免瀏覽器拿到舊檔的快取
      file: `comments/${id}-${Date.now()}.${ext}`,
      duration: Math.round(((performance.now() - recordStart) / 1000) * 100) / 100,
      text: "",
      createdAt: new Date().toISOString(),
    };
    try {
      comments = comments.filter((x) => x.id !== id);
      comments.push(c);
      renderCommentList();
      if (!dir) {
        say("開發模式：意見只留在這個分頁，沒有寫回資料夾");
        await dropLive();
        return;
      }
      // 先存瀏覽器，再寫回資料夾
      await backupPut(`${pkgName}/${id}`, { comment: c, blob });
      await dropLive(); // 完整的備份已經存好，邊錄邊存的那份可以丟了
      await writeBlob(dir, c.file, blob);
      await saveComments();
      await backupDelete(`${pkgName}/${id}`);
      if (old) await removeFile(dir, old.file).catch(() => undefined);
      say(`${old ? "已重錄" : "已存"}教練意見（${fmt(c.time)}，${c.duration.toFixed(1)} 秒）`);
    } catch (e) {
      say(`教練意見存檔失敗（瀏覽器裡有備份，下次開啟會補回）：${e}`);
    }
  };
  recordStart = performance.now();
  recorder.start(1000);
  say(target ? `重錄 ${fmt(target.time)} 的意見中…再按一次 R 結束` : "錄音中…再按一次 R 結束");
}

async function restoreBackups() {
  if (!dir) return;
  let restored = 0;
  for (const [key, value] of await backupAll()) {
    if (!key.startsWith(`${pkgName}/`)) continue;
    const { comment, blob } = value as { comment: CoachComment; blob: Blob };
    comments = comments.filter((c) => c.id !== comment.id);
    comments.push(comment);
    await writeBlob(dir, comment.file, blob);
    await backupDelete(key);
    restored++;
  }
  if (restored) {
    await saveComments();
    say(`從瀏覽器備份補回 ${restored} 則教練意見（包含錄到一半中斷的）`);
  }
}

async function playComment(c: CoachComment) {
  if (!dir) return;
  const f = await readFile(dir, c.file);
  if (!f) return say(`找不到 ${c.file}`);
  audio.pause();
  audio.currentTime = c.time;
  playingComment?.el.pause();
  const el = new Audio(URL.createObjectURL(f));
  playingComment = { comment: c, el };
  el.onended = () => (playingComment = undefined);
  await el.play();
}

async function deleteComment(c: CoachComment) {
  if (!dir) return;
  comments = comments.filter((x) => x.id !== c.id);
  await saveComments();
  try {
    await removeFile(dir, c.file);
  } catch {
    /* 檔案已不在 */
  }
  renderCommentList();
}

function renderCommentList() {
  const ul = $<HTMLUListElement>("comments");
  ul.innerHTML = "";
  for (const c of [...comments].sort((a, b) => a.time - b.time)) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${fmt(c.time)}　${c.duration.toFixed(0)} 秒　${c.text || "（文字待處理）"}`;
    const go = document.createElement("button");
    go.textContent = "跳到";
    go.onclick = () => (audio.currentTime = Math.max(0, c.time - 10));
    const play = document.createElement("button");
    play.textContent = "播放意見";
    play.onclick = () => playComment(c);
    const redo = document.createElement("button");
    redo.textContent = "重錄";
    redo.onclick = () => toggleRecord(c).catch((e) => say(String(e)));
    const del = document.createElement("button");
    del.textContent = "刪除";
    del.onclick = () => deleteComment(c);
    li.append(label, go, play, redo, del);
    ul.append(li);
  }
}

// ── 畫面
function frame() {
  if (timeline) {
    const st: FrameState = {
      t: audio.currentTime,
      timeline: drag?.preview ?? timeline,
      editing: true,
      transcript,
      comments,
      showSubtitles,
      match,
      recording: !!recorder,
      coach: playingComment
        ? {
            comment: playingComment.comment,
            elapsed: playingComment.el.currentTime,
            // 瀏覽器錄的 webm 常讀不到長度，讀不到就用存檔時記的長度
            duration: Number.isFinite(playingComment.el.duration) ? playingComment.el.duration : undefined,
          }
        : undefined,
    };
    drawFrame(ctx, canvas.width, canvas.height, st);
    $("playBtn").textContent = audio.paused ? "▶ 播放" : "❚❚ 暫停";
  }
  requestAnimationFrame(frame);
}

// ── 人工修正
async function saveTimeline(withTranscript = false) {
  if (!dir || !timeline) return false;
  await writeJson(dir, "timeline.json", timeline);
  if (withTranscript && transcript) await writeJson(dir, "transcript.json", transcript);
  return true;
}

/** 套用一個修改（時間軸，可以連逐字稿一起），存進復原紀錄並寫回資料夾 */
function applyEdit(next: Timeline | undefined, msg: string, nextTranscript?: Transcript) {
  if (!next || !timeline) return;
  undoStack.push({ timeline, transcript: nextTranscript ? transcript : undefined });
  if (undoStack.length > 100) undoStack.shift();
  timeline = next;
  if (nextTranscript) transcript = nextTranscript;
  renderAIList();
  saveTimeline(!!nextTranscript)
    .then((saved) => say(saved ? msg : `${msg}（開發模式：沒有寫回檔案）`))
    .catch((e) => say(`寫回檔案失敗：${e}`));
}

function undo() {
  const prev = undoStack.pop();
  if (!prev) return say("沒有可以復原的修改");
  timeline = prev.timeline;
  if (prev.transcript) transcript = prev.transcript;
  renderAIList();
  saveTimeline(!!prev.transcript).then(() => say("已復原上一個修改")).catch((e) => say(String(e)));
}

/** 畫布座標 → 時間；不在時間軸上就回傳 undefined */
function canvasPoint(e: MouseEvent) {
  const r = canvas.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * canvas.width;
  const y = ((e.clientY - r.top) / r.height) * canvas.height;
  const g = timelineBarGeometry(canvas.width, canvas.height);
  const onBar = y >= g.y - 20 * g.u && y <= g.y + g.barH + 20 * g.u;
  const t = ((x - g.x0) / (g.x1 - g.x0)) * (timeline?.duration ?? 0);
  return { x, onBar, t: Math.min(Math.max(0, t), timeline?.duration ?? 0), g };
}

canvas.addEventListener("pointerdown", (e) => {
  if (!timeline) return;
  const p = canvasPoint(e);
  if (!p.onBar) return;
  // 點在環節起點刻度附近（8 像素內）：拖動起點；否則跳轉
  const X = (t: number) => p.g.x0 + ((p.g.x1 - p.g.x0) * t) / timeline!.duration;
  const index = timeline.stages.findIndex((s) => Math.abs(X(s.start) - p.x) <= 8 * p.g.u);
  if (index >= 0) {
    drag = { index, moved: false };
    canvas.setPointerCapture(e.pointerId);
  } else {
    audio.currentTime = p.t;
  }
});

canvas.addEventListener("pointermove", (e) => {
  if (!drag || !timeline) return;
  const p = canvasPoint(e);
  drag.moved = true;
  drag.preview = moveStageStart(timeline, drag.index, p.t);
});

canvas.addEventListener("pointerup", (e) => {
  if (!drag || !timeline) return;
  const d = drag;
  drag = undefined;
  if (!d.moved) {
    audio.currentTime = timeline.stages[d.index].start;
    return;
  }
  const t = canvasPoint(e).t;
  const st = timeline.stages[d.index];
  applyEdit(moveStageStart(timeline, d.index, t), `已把「${st.title}」的起點改到 ${fmt(t)}`);
  audio.currentTime = t;
});

function markStageStart() {
  if (!timeline) return;
  const t = audio.currentTime;
  const i = nearestStageIndex(timeline, t);
  const st = timeline.stages[i];
  applyEdit(moveStageStart(timeline, i, t), `已把「${st.title}」的起點改到 ${fmt(t)}（Ctrl/⌘＋Z 復原）`);
}

function confirmCurrent() {
  if (!timeline) return;
  const i = stageIndexAt(timeline, audio.currentTime);
  if (i < 0) return say("此刻不在任何環節裡");
  applyEdit(confirmStage(timeline, i), `已確認「${timeline.stages[i].title}」`);
}

function jumpReview(dirn: 1 | -1) {
  if (!timeline) return;
  const st = findReview(timeline, audio.currentTime, dirn);
  if (!st) return say(dirn === 1 ? "後面沒有待確認的環節了" : "前面沒有待確認的環節了");
  audio.currentTime = Math.max(0, st.start - 3);
  say(`待確認：「${st.title}」，從起點前 3 秒開始`);
}

function turnMark(side: "pro" | "con") {
  if (!timeline) return;
  const next = markTurn(timeline, audio.currentTime, side);
  if (!next) return say("← → 只在自由辯論中用來標換邊");
  applyEdit(next, `已標記：${fmt(audio.currentTime)} 換${timeline.sideLabels[side]}發言`);
}

function togglePlay() {
  if (recorder) return;
  playingComment?.el.pause();
  playingComment = undefined;
  if (audio.paused) void audio.play();
  else audio.pause();
}

// ── 綁定
// 按過的按鈕不留焦點，快捷鍵才不會被按鈕吃掉
document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  if (el instanceof HTMLButtonElement || (el instanceof HTMLInputElement && el.type === "checkbox")) el.blur();
});
for (const id of ["openBtn", "homeOpen"]) {
  $(id).onclick = () =>
    openPackage().catch((e) => {
      // 在選資料夾的視窗按取消，不是錯誤
      if (!(e instanceof DOMException && e.name === "AbortError")) say(String(e));
    });
}
$("unsupported").hidden = "showDirectoryPicker" in window;
$("playBtn").onclick = togglePlay;
$("backBtn").onclick = () => (audio.currentTime = Math.max(0, audio.currentTime - 10));
$("recBtn").onclick = () => toggleRecord().catch((e) => say(String(e)));
$("aiExport").onclick = exportForAI;
$("aiImport").onclick = importFromAI;
$("saveMatch").onclick = () => saveMatch().catch((e) => say(String(e)));
$<HTMLSelectElement>("speed").onchange = (e) =>
  (audio.playbackRate = Number((e.target as HTMLSelectElement).value));
$<HTMLInputElement>("subs").onchange = (e) => (showSubtitles = (e.target as HTMLInputElement).checked);

// ── 輸出影片：呼叫本機伺服器的 /api/export（見 server/exportApi.ts）
const videoBtn = $<HTMLButtonElement>("videoExport");
const videoStatus = $<HTMLDivElement>("videoStatus");

// 線上版（不是從這台電腦的伺服器開的）：教練看的，不提終端機
const NO_EXPORT_SERVER = !["localhost", "127.0.0.1"].includes(location.hostname)
  ? "線上版不能輸出影片。意見錄完後，請把整個檢討包資料夾傳回給處理的人，由他輸出。"
  : "這個檢討台伺服器不能輸出影片。剛更新過程式的話，請重開伺服器：到跑檢討台的終端機按 Ctrl＋C，再執行 npx vite preview --port 5173，然後重新整理這一頁。" +
  "沒有裝處理工具的電腦不能輸出，請把檢討包交回給處理的人。";

/** 伺服器有沒有輸出功能（舊版伺服器或放上網的靜態版沒有：會回網頁本身而不是 JSON） */
async function exportServerReady(): Promise<boolean> {
  try {
    const r = await fetch("/api/export/ping");
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return false;
    const info = (await r.json()) as { packages: string };
    videoBtn.title = `輸出 ${info.packages} 裡的檢討包`;
    return true;
  } catch {
    return false;
  }
}

async function reloadComments() {
  if (dir) comments = (await readJson<CommentsFile>(dir, "comments.json"))?.comments ?? comments;
  else if (devPkg) {
    const r = await fetch(`/@fs${devPkg}/comments.json`);
    if (r.ok) comments = ((await r.json()) as CommentsFile).comments;
  }
  renderCommentList();
}

async function exportVideo() {
  if (exporting) return;
  if (!(await exportServerReady())) {
    videoStatus.textContent = NO_EXPORT_SERVER;
    say("不能輸出影片：伺服器沒有輸出功能（見右邊說明）");
    return;
  }
  if (!timeline) return;
  if (recorder) {
    say("先把意見錄完再輸出影片");
    return;
  }
  exporting = true;
  videoBtn.disabled = true;
  const lines: string[] = [];
  const show = (step?: string, progress?: string) => {
    if (step) lines.push(step);
    videoStatus.textContent = [...lines, progress ?? ""].filter(Boolean).join("\n");
  };
  show("開始輸出…");
  try {
    const res = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: matchName(), comments: comments.map((c) => ({ id: c.id, file: c.file })) }),
    });
    if (!res.ok || !res.body) throw new Error(await res.text());
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    let finished = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      for (const part of parts) {
        if (!part.trim()) continue;
        const ev = JSON.parse(part) as
          | { type: "step"; msg: string }
          | { type: "progress"; msg: string }
          | { type: "done"; files: string[]; dir: string }
          | { type: "error"; msg: string };
        if (ev.type === "step") show(ev.msg);
        else if (ev.type === "progress") show(undefined, ev.msg);
        else if (ev.type === "done") {
          finished = true;
          lines.length = 0;
          show(`完成：${ev.files.join("、")}\n在 ${ev.dir}`);
          say("影片輸出完成");
        } else {
          finished = true;
          lines.length = 0;
          show(`沒有輸出：${ev.msg}`);
          say("影片沒有輸出");
        }
      }
    }
    if (!finished) show("連線中斷，不確定有沒有輸出完成");
    await reloadComments(); // 轉好的意見文字讀回來
  } catch (e) {
    lines.length = 0;
    show(`沒有輸出：${e instanceof Error ? e.message : e}`);
  } finally {
    exporting = false;
    videoBtn.disabled = false;
  }
}

$("videoExport").onclick = () => void exportVideo();
// 一開頁就先檢查，不能用的話先寫出原因（按鈕照樣可以按，按了會再檢查一次）
void exportServerReady().then((ok) => {
  if (!ok) videoStatus.textContent = NO_EXPORT_SERVER;
});

// ── AI 檢查
function matchName(): string {
  return pkgName || (devPkg ?? "").split("/").filter(Boolean).pop() || "場次";
}

function exportForAI() {
  if (!timeline || !transcript) return;
  const md = buildPack(matchName(), timeline, transcript, skillText);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
  a.download = `${matchName()}-AI檢查.md`;
  a.click();
  URL.revokeObjectURL(a.href);
  const n = timeline.stages.filter((s) => s.needsReview && s.basis !== "manual").length;
  say(`已匯出（${n} 個待確認環節）：上傳到 AI，請它照檔案做，再把回答貼回來`);
}

function importFromAI() {
  if (!timeline || !transcript) return;
  const text = $<HTMLTextAreaElement>("aiAnswer").value;
  const via = $<HTMLSelectElement>("aiVia").value;
  let result;
  try {
    result = extractResult(text);
  } catch (e) {
    return say(String(e instanceof Error ? e.message : e));
  }
  const r = applyResult(timeline, transcript, result, via);
  const parts = [
    `校正 ${r.corrected} 句字幕`,
    `標出 ${r.labeled} 句是誰講的`,
    `改了 ${r.stages.changed.length} 個環節起點、確認 ${r.stages.confirmed.length} 個`,
  ];
  if (r.rejected.length) parts.push(`${r.rejected.length} 筆沒採用（${r.rejected.slice(0, 3).join("；")}${r.rejected.length > 3 ? "…" : ""}）`);
  if (result.match && result.match !== matchName()) parts.push(`注意：回答寫的場次是「${result.match}」`);
  applyEdit(r.timeline, `AI 檢查（${via}）：${parts.join("，")}`, r.transcript);
  $<HTMLTextAreaElement>("aiAnswer").value = "";
}

function renderAIList() {
  const ul = $<HTMLUListElement>("aiList");
  if (!timeline) return;
  const items = timeline.stages.map((s, i) => ({ s, i })).filter(({ s }) => s.agentNote);
  ul.innerHTML = "";
  const segs = transcript?.segments ?? [];
  const nCorrected = segs.filter((x) => x.asrText !== undefined).length;
  const nLabeled = segs.filter((x) => x.speakerBasis === "agent").length;
  if (nCorrected || nLabeled) {
    const li = document.createElement("li");
    const head = document.createElement("span");
    head.textContent = `字幕校正 ${nCorrected} 句、標出誰在講 ${nLabeled} 句`;
    li.append(head);
    if (nCorrected) {
      const b = document.createElement("button");
      b.textContent = "還原字幕";
      b.onclick = () => applyEdit(timeline!, "已還原 AI 的字幕校正", revertCorrections(transcript!));
      li.append(b);
    }
    if (nLabeled) {
      const b = document.createElement("button");
      b.textContent = "清除誰在講";
      b.onclick = () => applyEdit(timeline!, "已清除 AI 標的「誰在講」", clearAgentSpeakers(transcript!));
      li.append(b);
    }
    ul.append(li);
  }
  for (const { s, i } of items) {
    const li = document.createElement("li");
    const head = document.createElement("span");
    const moved = s.ruleStart !== undefined && Math.abs(s.ruleStart - s.start) > 0.01;
    head.textContent = `${s.title}　${moved ? `${fmt(s.ruleStart!)} → ${fmt(s.start)}` : `${fmt(s.start)} 不變`}${s.needsReview ? "　（待你確認）" : ""}`;
    const note = document.createElement("span");
    note.className = "ai-note";
    note.textContent = s.agentNote ?? "";
    const go = document.createElement("button");
    go.textContent = "跳到";
    go.onclick = () => (audio.currentTime = Math.max(0, s.start - 3));
    li.append(head, note, go);
    if (s.needsReview) {
      const ok = document.createElement("button");
      ok.textContent = "接受";
      ok.onclick = () => applyEdit(acceptAgent(timeline!, i), `已接受 AI 對「${s.title}」的判斷`);
      li.append(ok);
    }
    if (moved) {
      const back = document.createElement("button");
      back.textContent = "還原";
      back.onclick = () => applyEdit(revertAgent(timeline!, i), `已還原「${s.title}」到 ${fmt(s.ruleStart!)}`);
      li.append(back);
    }
    ul.append(li);
  }
  if (!items.length && !nCorrected && !nLabeled) ul.innerHTML = '<li class="hint">還沒有 AI 檢查的結果</li>';
}

function isTyping(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && ["text", "search", "number", ""].includes(el.type);
}

// 快捷鍵：用實體按鍵（e.code），注音輸入法開著也能用；焦點在按鈕、勾選框、選單上也照樣接管
window.addEventListener(
  "keydown",
  (e) => {
    if (!timeline || isTyping(document.activeElement)) return;
    if (e.metaKey || e.ctrlKey) {
      if (e.code === "KeyZ") {
        e.preventDefault();
        undo();
      }
      return;
    }
    const actions: Record<string, () => void> = {
      Space: togglePlay,
      KeyJ: () => (audio.currentTime = Math.max(0, audio.currentTime - 10)),
      KeyL: () => (audio.currentTime = Math.min(timeline!.duration, audio.currentTime + 10)),
      KeyR: () => void toggleRecord().catch((err) => say(String(err))),
      KeyN: markStageStart,
      Enter: confirmCurrent,
      NumpadEnter: confirmCurrent,
      BracketRight: () => jumpReview(1),
      BracketLeft: () => jumpReview(-1),
      ArrowLeft: () => turnMark("pro"),
      ArrowRight: () => turnMark("con"),
    };
    const act = actions[e.code];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    // 讓按鈕、勾選框、選單放開焦點，避免它們也被空白鍵或 Enter 觸發
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    if (e.repeat && (e.code === "KeyR" || e.code === "Space")) return;
    act();
  },
  { capture: true },
);

// 開發用：?pkg=<檢討包絕對路徑> 直接用 Vite 讀本機檔案（唯讀，不能錄意見）。只在 npm run dev 有效。
async function devLoad(path: string) {
  const get = async (name: string) => fetch(`/@fs${path}/${name}`);
  timeline = (await (await get("timeline.json")).json()) as Timeline;
  transcript = (await (await get("transcript.json")).json()) as Transcript;
  const m = await get("match.json");
  if (m.ok && (m.headers.get("content-type") ?? "").includes("json")) match = (await m.json()) as Match;
  const c = await get("comments.json");
  const isJson = c.ok && (c.headers.get("content-type") ?? "").includes("json");
  comments = isJson ? ((await c.json()) as CommentsFile).comments : [];
  audio.src = `/@fs${path}/audio.m4a`;
  renderCommentList();
  renderAIList();
  showApp();
  say(`開發模式（唯讀）：${path}`);
}
const devPkg = new URLSearchParams(location.search).get("pkg");
if (import.meta.env.DEV && devPkg) void devLoad(devPkg);
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__drr = { audio, state: () => ({ timeline, comments }) };

requestAnimationFrame(frame);
