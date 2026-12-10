// 輸出影片：檢討包＋教練意見 → 整場版或精華版（mp4）。
// 畫面用檢討台同一支 drawFrame 逐格產生，ffmpeg 合成聲音與畫面。
//
// 用法：node scripts/export.ts <檢討包資料夾> [full|highlight] [--fps 10] [--lead 30]

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { drawFrame, type FrameState } from "../src/render.ts";
import type { CoachComment, CommentsFile, Match, Timeline, Transcript } from "../src/types.ts";

interface Piece {
  kind: "match" | "comment";
  /** match：比賽中的起訖；comment：意見的時間點 */
  from: number;
  to: number;
  comment?: CoachComment;
  commentWav?: string;
  /** 這段在輸出影片中的長度 */
  length: number;
}

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
}

function probeDuration(path: string): number {
  const r = spawnSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path,
  ]);
  return Number(String(r.stdout).trim());
}

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

const pkg = process.argv[2];
const mode = (process.argv[3] ?? "full") as "full" | "highlight";
if (!pkg || !["full", "highlight"].includes(mode)) {
  console.error("用法：node scripts/export.ts <檢討包資料夾> [full|highlight] [--fps 10] [--lead 30]");
  process.exit(1);
}
const FPS = arg("--fps", 10);
const LEAD = arg("--lead", 30); // 精華版每則意見前帶幾秒比賽
const W = 1280;
const H = 720;

const timeline = readJson<Timeline>(join(pkg, "timeline.json"))!;
const transcript = readJson<Transcript>(join(pkg, "transcript.json"));
const match = readJson<Match>(join(pkg, "match.json"));
const comments = (readJson<CommentsFile>(join(pkg, "comments.json"))?.comments ?? [])
  .slice()
  .sort((a, b) => a.time - b.time);
const matchAudio = join(pkg, "audio.m4a");
const matchLen = probeDuration(matchAudio);

// 教練錄音先轉成 wav，量出確實長度（瀏覽器錄的 webm 常沒有長度資訊）
const tmp = mkdtempSync(join(tmpdir(), "drr-export-"));
for (const c of comments) {
  const wav = join(tmp, `${c.id}.wav`);
  spawnSync("ffmpeg", ["-v", "error", "-y", "-i", join(pkg, c.file), "-ac", "1", "-ar", "48000", wav]);
  (c as CoachComment & { wav: string }).wav = wav;
}

function commentPiece(c: CoachComment): Piece {
  const wav = (c as CoachComment & { wav: string }).wav;
  return { kind: "comment", from: c.time, to: c.time, comment: c, commentWav: wav, length: probeDuration(wav) };
}

const pieces: Piece[] = [];
if (mode === "full") {
  let t = 0;
  for (const c of comments) {
    if (c.time > t) pieces.push({ kind: "match", from: t, to: c.time, length: c.time - t });
    pieces.push(commentPiece(c));
    t = Math.max(t, c.time);
  }
  if (matchLen > t) pieces.push({ kind: "match", from: t, to: matchLen, length: matchLen - t });
} else {
  let prev = 0;
  for (const c of comments) {
    const from = Math.max(prev, c.time - LEAD, 0);
    if (c.time > from) pieces.push({ kind: "match", from, to: c.time, length: c.time - from });
    pieces.push(commentPiece(c));
    prev = c.time;
  }
}
const total = pieces.reduce((s, p) => s + p.length, 0);
if (!pieces.length || total <= 0) {
  console.error("沒有內容可以輸出（精華版需要至少一則教練意見）");
  process.exit(1);
}

// ── 聲音：照片段切比賽聲音、插入教練錄音
const inputs: string[] = ["-i", matchAudio];
const filters: string[] = [];
const labels: string[] = [];
pieces.forEach((p, i) => {
  if (p.kind === "match") {
    filters.push(`[1:a]atrim=${p.from}:${p.to},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=mono[a${i}]`);
  } else {
    inputs.push("-i", p.commentWav!);
    const idx = inputs.filter((x) => x === "-i").length; // 第 0 個輸入是畫面
    filters.push(`[${idx}:a]aformat=sample_rates=48000:channel_layouts=mono,asetpts=PTS-STARTPTS[a${i}]`);
  }
  labels.push(`[a${i}]`);
});
filters.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[aout]`);

const outDir = join(pkg, "exports");
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, mode === "full" ? "full.mp4" : "highlight.mp4");

const ff = spawn("ffmpeg", [
  "-v", "error", "-y",
  "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
  ...inputs,
  "-filter_complex", filters.join(";"),
  "-map", "0:v", "-map", "[aout]",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
  "-profile:v", "high", "-level", "4.0",
  "-c:a", "aac", "-b:a", "128k",
  "-movflags", "+faststart", "-shortest",
  outFile,
], { stdio: ["pipe", "inherit", "inherit"] });

// ── 畫面：逐格畫
const canvas = createCanvas(W, H);
const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
const frames = Math.ceil(total * FPS);
let pieceIdx = 0;
let pieceStart = 0;
const started = Date.now();

async function write(buf: Buffer) {
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));
}

for (let f = 0; f < frames; f++) {
  const ot = f / FPS;
  while (pieceIdx < pieces.length - 1 && ot >= pieceStart + pieces[pieceIdx].length) {
    pieceStart += pieces[pieceIdx].length;
    pieceIdx++;
  }
  const p = pieces[pieceIdx];
  const local = ot - pieceStart;
  const st: FrameState = {
    t: p.kind === "match" ? p.from + local : p.from,
    timeline,
    transcript,
    comments,
    showSubtitles: true,
    match,
    coach: p.kind === "comment" ? { comment: p.comment!, elapsed: local, duration: p.length } : undefined,
  };
  drawFrame(ctx, W, H, st);
  const img = ctx.getImageData(0, 0, W, H);
  await write(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength));
  if (f % (FPS * 60) === 0) {
    process.stdout.write(`\r${Math.round((f / frames) * 100)}%`);
  }
}
ff.stdin.end();
await new Promise<void>((resolve, reject) =>
  ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg 結束碼 ${code}`)))),
);
rmSync(tmp, { recursive: true, force: true });
const secs = ((Date.now() - started) / 1000).toFixed(0);
console.log(`\r已輸出 ${outFile}：影片 ${(total / 60).toFixed(1)} 分鐘、${comments.length} 則意見，耗時 ${secs} 秒`);
