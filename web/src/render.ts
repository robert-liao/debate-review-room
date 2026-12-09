// 畫一格畫面。檢討台與輸出影片共用這一支，教練看到的和選手看到的一樣。
// 只用標準 Canvas 2D API，瀏覽器與 Node（@napi-rs/canvas）都能跑。

import type { CoachComment, Side, Timeline, TimelineStage, Transcript } from "./types.ts";

export const COLORS = {
  bg: "#14161c",
  panel: "#1e222b",
  text: "#e8eaf0",
  muted: "#8a90a0",
  dim: "#2a2f3a",
  pro: "#3b7be8",
  con: "#e04a4a",
  coach: "#e8b23a",
  review: "#f0c419",
};

export const FONT = `"PingFang TC", "Heiti TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;

export const POSITION_NAMES = ["", "一辯", "二辯", "三辯", "四辯"];

export interface FrameState {
  /** 比賽時間（秒） */
  t: number;
  timeline: Timeline;
  transcript?: Transcript;
  comments: CoachComment[];
  showSubtitles: boolean;
  /** 正在播教練意見時：這則意見（畫面停在它的時間點） */
  coach?: { comment: CoachComment; elapsed: number };
  /** 正在錄教練意見 */
  recording?: boolean;
}

export function stageAt(tl: Timeline, t: number): TimelineStage | undefined {
  return tl.stages.find((s) => t >= s.start && t < s.end);
}

export function subtitleAt(tr: Transcript | undefined, t: number): string {
  if (!tr) return "";
  // 逐字稿依時間排序，二分搜尋
  const segs = tr.segments;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].end <= t) lo = mid + 1;
    else if (segs[mid].start > t) hi = mid - 1;
    else return segs[mid].text;
  }
  return "";
}

/** 此刻每個色塊亮的程度：0 暗、0.5 半亮（可能是他）、1 亮 */
export function litLevels(tl: Timeline, stage: TimelineStage | undefined, t: number) {
  const lit: Record<Side, number[]> = {
    pro: new Array(tl.speakersPerSide + 1).fill(0),
    con: new Array(tl.speakersPerSide + 1).fill(0),
  };
  if (!stage) return lit;
  if (stage.type === "free") {
    const turn = [...(stage.turns ?? [])].reverse().find((x) => x.start <= t);
    for (const side of ["pro", "con"] as Side[]) {
      const level = turn ? (turn.side === side ? 0.5 : 0) : 0.5;
      for (let p = 1; p <= tl.speakersPerSide; p++) lit[side][p] = level;
    }
    return lit;
  }
  for (const sp of stage.speakers) lit[sp.side][sp.position] = 1;
  return lit;
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function mix(hex: string, level: number): string {
  // level 0 → 暗色，1 → 原色
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(COLORS.dim.slice(1), 16);
  const ch = (shift: number) =>
    Math.round(((b >> shift) & 255) * (1 - level) + ((a >> shift) & 255) * level);
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

/** 把文字依寬度折行，最多 maxLines 行（超過的從前面截掉，保留最新的內容） */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > width && line) {
      lines.push(line);
      line = ch;
    } else line += ch;
  }
  if (line) lines.push(line);
  return lines.slice(-maxLines);
}

export function stageColor(stage: TimelineStage): string {
  if (stage.type === "free") return "#8e5bd6";
  const side = stage.speakers[0]?.side;
  return side === "con" ? COLORS.con : side === "pro" ? COLORS.pro : COLORS.muted;
}

export function drawFrame(ctx: CanvasRenderingContext2D, w: number, h: number, st: FrameState) {
  const tl = st.timeline;
  const u = h / 720; // 以 720p 為基準縮放
  const stage = stageAt(tl, st.t);

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "middle";

  // ── 上方：環節名稱與計時
  ctx.textAlign = "center";
  ctx.fillStyle = COLORS.text;
  ctx.font = `600 ${40 * u}px ${FONT}`;
  const title = st.coach ? "教練意見" : stage ? stage.title : "（環節之間）";
  ctx.fillText(title, w / 2, 60 * u);
  if (stage && !st.coach) {
    const dur = stage.type === "free" ? stage.end - stage.start : stage.end - stage.start;
    ctx.font = `${28 * u}px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(`${fmtClock(st.t - stage.start)} / ${fmtClock(dur)}`, w / 2, 108 * u);
    if (stage.needsReview) {
      ctx.fillStyle = COLORS.review;
      ctx.font = `${20 * u}px ${FONT}`;
      ctx.fillText("待確認", w / 2, 140 * u);
    }
  }

  // ── 中間：正反方色塊
  const lit = st.coach
    ? { pro: [0, 0, 0, 0, 0], con: [0, 0, 0, 0, 0] }
    : litLevels(tl, stage, st.t);
  const n = tl.speakersPerSide;
  const boxW = 150 * u;
  const boxH = 64 * u;
  const gap = 18 * u;
  const top = 175 * u;
  for (const side of ["pro", "con"] as Side[]) {
    const x = side === "pro" ? 90 * u : w - 90 * u - boxW * 2 - gap;
    ctx.fillStyle = COLORS.muted;
    ctx.font = `600 ${26 * u}px ${FONT}`;
    ctx.textAlign = "center";
    const colX = x + boxW + gap / 2;
    ctx.fillText(tl.sideLabels[side], colX, top);
    for (let p = 1; p <= n; p++) {
      const bx = x + (boxW * 2 + gap - boxW * 1.6) / 2;
      const by = top + 30 * u + (p - 1) * (boxH + gap);
      const level = lit[side][p];
      ctx.fillStyle = mix(side === "pro" ? COLORS.pro : COLORS.con, level);
      roundRect(ctx, bx, by, boxW * 1.6, boxH, 12 * u);
      ctx.fill();
      ctx.fillStyle = level > 0 ? "#ffffff" : COLORS.muted;
      ctx.font = `600 ${28 * u}px ${FONT}`;
      ctx.fillText(`${tl.sideLabels[side]}${POSITION_NAMES[p] ?? p}`, bx + boxW * 0.8, by + boxH / 2);
    }
  }

  // 教練色塊（中間）
  const cW = 200 * u;
  const cH = 64 * u;
  const cx = w / 2 - cW / 2;
  const cy = top + 30 * u + (boxH + gap);
  ctx.fillStyle = st.coach || st.recording ? COLORS.coach : COLORS.dim;
  roundRect(ctx, cx, cy, cW, cH, 12 * u);
  ctx.fill();
  ctx.fillStyle = st.coach || st.recording ? "#1a1a1a" : COLORS.muted;
  ctx.font = `600 ${28 * u}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(st.recording ? "● 錄音中" : "教練", w / 2, cy + cH / 2);

  // ── 字幕
  const subTop = 470 * u;
  let sub = "";
  if (st.coach) sub = st.coach.comment.text;
  else if (st.showSubtitles) sub = subtitleAt(st.transcript, st.t);
  if (sub) {
    ctx.font = `${30 * u}px ${FONT}`;
    const lines = wrap(ctx, sub, w - 200 * u, 2);
    ctx.fillStyle = st.coach ? COLORS.coach : COLORS.text;
    lines.forEach((ln, i) => ctx.fillText(ln, w / 2, subTop + i * 44 * u));
  }

  drawTimelineBar(ctx, w, h, st, u);
}

function drawTimelineBar(ctx: CanvasRenderingContext2D, w: number, h: number, st: FrameState, u: number) {
  const tl = st.timeline;
  const x0 = 40 * u;
  const x1 = w - 40 * u;
  const y = h - 80 * u;
  const barH = 26 * u;
  const total = tl.duration || 1;
  const X = (t: number) => x0 + ((x1 - x0) * t) / total;

  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(x0, y, x1 - x0, barH);
  for (const s of tl.stages) {
    ctx.fillStyle = stageColor(s);
    ctx.globalAlpha = s.needsReview ? 0.55 : 0.9;
    ctx.fillRect(X(s.start), y, Math.max(1, X(s.end) - X(s.start)), barH);
  }
  ctx.globalAlpha = 1;
  // 教練意見
  for (const c of st.comments) {
    ctx.fillStyle = COLORS.coach;
    const cx = X(c.time);
    ctx.beginPath();
    ctx.moveTo(cx, y - 2 * u);
    ctx.lineTo(cx - 8 * u, y - 16 * u);
    ctx.lineTo(cx + 8 * u, y - 16 * u);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(cx - 1.5 * u, y, 3 * u, barH);
  }
  // 播放位置
  const px = X(st.t);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(px - 2 * u, y - 6 * u, 4 * u, barH + 12 * u);

  ctx.font = `${18 * u}px ${FONT}`;
  ctx.fillStyle = COLORS.muted;
  ctx.textAlign = "left";
  ctx.fillText(fmtClock(st.t), x0, y + barH + 22 * u);
  ctx.textAlign = "right";
  ctx.fillText(fmtClock(total), x1, y + barH + 22 * u);
}
