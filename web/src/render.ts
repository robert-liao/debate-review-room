// 畫一格畫面。檢討台與輸出影片共用這一支，教練看到的和選手看到的一樣。
// 只用標準 Canvas 2D API，瀏覽器與 Node（@napi-rs/canvas）都能跑。

import type { CoachComment, Match, Side, Timeline, TimelineStage, Transcript, TranscriptSegment } from "./types.ts";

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
  /** 正在播教練意見時：這則意見、播了幾秒、實際長度（畫面停在它的時間點；長度用來替字幕翻頁） */
  coach?: { comment: CoachComment; elapsed: number; duration?: number };
  /** 正在錄教練意見 */
  recording?: boolean;
  /** 場次資訊：辯題、隊名（留空就不畫） */
  match?: Match;
  /** 檢討台才畫的修正輔助（環節起點刻度、人工標示）；輸出影片不畫 */
  editing?: boolean;
}

/** 時間軸的位置，檢討台點擊、拖動時要用同一組數字 */
export function timelineBarGeometry(w: number, h: number) {
  const u = h / 720;
  const x0 = 40 * u;
  const x1 = w - 40 * u;
  return { u, x0, x1, y: h - 80 * u, barH: 26 * u };
}

export function stageAt(tl: Timeline, t: number): TimelineStage | undefined {
  return tl.stages.find((s) => t >= s.start && t < s.end);
}

/** 此刻正在講的那一句（沒有就 undefined） */
export function segmentAt(tr: Transcript | undefined, t: number): TranscriptSegment | undefined {
  if (!tr) return undefined;
  const segs = tr.segments;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].end <= t) lo = mid + 1;
    else if (segs[mid].start > t) hi = mid - 1;
    else return segs[mid];
  }
  return undefined;
}

/** 此刻每個色塊亮的程度：0 暗、0.5 半亮（可能是他）、1 亮 */
export function litLevels(tl: Timeline, stage: TimelineStage | undefined, t: number, tr?: Transcript) {
  const lit: Record<Side, number[]> = {
    pro: new Array(tl.speakersPerSide + 1).fill(0),
    con: new Array(tl.speakersPerSide + 1).fill(0),
  };
  if (!stage) return lit;
  // 自由辯論：此刻算哪一方的發言時間（和計時同一套）
  const span = stage.type === "free" ? freeDebateSpans(stage, tr).find((x) => x.start <= t && t < x.end) : undefined;
  // 有逐句的發言者（AI 或人工標的）：質詢、自由辯論照這句是誰講的亮
  if (stage.type === "cross" || stage.type === "free") {
    const code = segmentAt(tr, t)?.speaker;
    const m = code ? /^(pro|con)(\d)?$/.exec(code) : null;
    // 自由辯論中人工標的換邊和這句不同方時，以換邊為準
    if (m && (!span || span.side === m[1])) {
      const side = m[1] as Side;
      if (m[2]) lit[side][Number(m[2])] = 1;
      else for (let p = 1; p <= tl.speakersPerSide; p++) lit[side][p] = 0.5; // 只知道是哪一方
      return lit;
    }
    if (code === "chair") return lit; // 主席、旁人在講：都不亮
  }
  if (stage.type === "free") {
    // 這句沒標發言者：照此刻是哪一方的發言時間；不知道就兩方都半亮
    for (const side of ["pro", "con"] as Side[]) {
      const level = span ? (span.side === side ? 0.5 : 0) : 0.5;
      for (let p = 1; p <= tl.speakersPerSide; p++) lit[side][p] = level;
    }
    return lit;
  }
  for (const sp of stage.speakers) lit[sp.side][sp.position] = 1;
  return lit;
}

export interface SideSpan {
  start: number;
  end: number;
  side: Side;
}

const SIDE_RE = /^(pro|con)/;

/**
 * 自由辯論中，每一段時間算哪一方的發言時間（計時與色塊共用）。
 * 規則：一方停止發言，就開始計另一方的時間（兩邊不會同時停）。換邊點從哪來：
 * - 有人工標的換邊（← →）：照換邊，人工優先。
 * - 否則有逐句發言者（AI 檢查）：換邊點是上一方最後一句講完的時間；同一方句子之間的停頓不換，
 *   上一方講完到另一方開口之間（包括主席講話）算另一方。第一句之前算第一句那一方。
 * - 否則照換邊（聲音判斷）：第一次換邊前的時間算另一方（換邊的意思是從另一方換過來）。
 * - 都沒有：回傳空陣列，表示不知道。
 */
export function freeDebateSpans(stage: TimelineStage, tr?: Transcript): SideSpan[] {
  const turns = [...(stage.turns ?? [])].sort((a, b) => a.start - b.start);
  let events: { start: number; side: Side }[] = turns;
  if (!turns.some((x) => x.basis === "manual")) {
    const fromSegs: { start: number; side: Side }[] = [];
    let lastEnd = stage.start; // 目前這一方最後一句講完的時間
    for (const s of tr?.segments ?? []) {
      const m = s.speaker ? SIDE_RE.exec(s.speaker) : null;
      if (!m || s.end <= stage.start || s.start >= stage.end) continue;
      const side = m[1] as Side;
      if (fromSegs.at(-1)?.side !== side) {
        fromSegs.push({ start: fromSegs.length ? Math.min(lastEnd, s.start) : stage.start, side });
      }
      lastEnd = s.end;
    }
    if (fromSegs.length) events = fromSegs;
  }
  events = events.filter((x) => x.start < stage.end);
  const spans: SideSpan[] = [];
  if (!events.length) return spans;
  if (events[0].start > stage.start + 1) {
    spans.push({ start: stage.start, end: events[0].start, side: events[0].side === "pro" ? "con" : "pro" });
  }
  events.forEach((ev, k) => {
    const start = Math.max(ev.start, stage.start);
    const end = k + 1 < events.length ? events[k + 1].start : stage.end;
    const last = spans.at(-1);
    if (last && last.side === ev.side) last.end = end;
    else if (end > start) spans.push({ start, end, side: ev.side });
  });
  return spans;
}

/**
 * 自由辯論雙方各自的計時：到 t 為止各用了幾秒、此刻計誰的時間、每方的時限。
 * 每方時限是環節時長的一半（自由辯論的 duration 是雙方合計）。不知道誰在講時回傳 undefined。
 */
export function freeClocks(stage: TimelineStage, t: number, tr?: Transcript) {
  const spans = freeDebateSpans(stage, tr);
  if (!spans.length) return undefined;
  const used: Record<Side, number> = { pro: 0, con: 0 };
  for (const x of spans) used[x.side] += Math.max(0, Math.min(x.end, t) - x.start);
  const running = spans.find((x) => x.start <= t && t < x.end)?.side;
  return { used, running, limit: (stage.duration || stage.end - stage.start) / 2 };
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

/** 文字超過寬度就截斷，加「…」 */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let s = text;
  while (s && ctx.measureText(s + "…").width > width) s = s.slice(0, -1);
  return s + "…";
}

/** 把文字依寬度折行 */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > width && line) {
      lines.push(line);
      line = ch;
    } else line += ch;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * 字幕太長時分頁：每頁 perPage 行，依講到哪裡（progress：0～1）決定顯示哪一頁。
 * 每頁顯示的時間照字數比例分配（字多的頁停久一點）。
 */
export function subtitlePage(lines: string[], perPage: number, progress: number): string[] {
  if (lines.length <= perPage) return lines;
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  const total = lines.reduce((s, l) => s + l.length, 0) || 1;
  const p = Math.min(Math.max(progress, 0), 1);
  let acc = 0;
  for (const page of pages) {
    acc += page.reduce((s, l) => s + l.length, 0);
    if (p < acc / total) return page;
  }
  return pages[pages.length - 1];
}

export function stageColor(stage: TimelineStage): string {
  if (stage.type === "free") return "#8e5bd6";
  const side = stage.speakers[0]?.side;
  return side === "con" ? COLORS.con : side === "pro" ? COLORS.pro : COLORS.muted;
}

// 色塊的尺寸（720p 基準）；計時與色塊要對齊同一欄
const BOX_W = 150;
const BOX_GAP = 18;

/** 正方／反方那一欄的中心 x */
function sideColumnX(side: Side, w: number, u: number): number {
  const half = (BOX_W + BOX_GAP / 2) * u;
  return side === "pro" ? 90 * u + half : w - 90 * u - half;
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
    const clocks = stage.type === "free" ? freeClocks(stage, st.t, st.transcript) : undefined;
    if (clocks) {
      // 自由辯論：正反方各自計時，畫在各方色塊的正上方；正在計時的一方用該方顏色
      for (const side of ["pro", "con"] as Side[]) {
        const running = clocks.running === side;
        ctx.font = `${running ? "600 " : ""}${28 * u}px ${FONT}`;
        ctx.fillStyle = running ? (side === "pro" ? COLORS.pro : COLORS.con) : COLORS.muted;
        ctx.fillText(`${fmtClock(clocks.used[side])} / ${fmtClock(clocks.limit)}`, sideColumnX(side, w, u), 108 * u);
      }
    } else {
      const dur = stage.duration || stage.end - stage.start;
      ctx.font = `${28 * u}px ${FONT}`;
      ctx.fillStyle = COLORS.muted;
      ctx.fillText(`${fmtClock(st.t - stage.start)} / ${fmtClock(dur)}`, w / 2, 108 * u);
    }
    if (st.editing && stage.needsReview) {
      ctx.fillStyle = COLORS.review;
      ctx.font = `${20 * u}px ${FONT}`;
      ctx.fillText(stage.basis === "agent" ? "待確認（代理修正過）" : "待確認", w / 2, 140 * u);
    } else if (st.editing && stage.basis === "agent") {
      ctx.fillStyle = COLORS.muted;
      ctx.font = `${20 * u}px ${FONT}`;
      ctx.fillText("代理修正", w / 2, 140 * u);
    } else if (st.editing && stage.basis === "manual") {
      ctx.fillStyle = COLORS.muted;
      ctx.font = `${20 * u}px ${FONT}`;
      ctx.fillText("已人工修正", w / 2, 140 * u);
    }
  }

  // ── 中間：正反方色塊
  const lit = st.coach
    ? { pro: [0, 0, 0, 0, 0], con: [0, 0, 0, 0, 0] }
    : litLevels(tl, stage, st.t, st.transcript);
  const n = tl.speakersPerSide;
  const boxW = BOX_W * u;
  const boxH = 64 * u;
  const gap = BOX_GAP * u;
  const top = 175 * u;
  for (const side of ["pro", "con"] as Side[]) {
    const colX = sideColumnX(side, w, u);
    const x = colX - boxW - gap / 2;
    ctx.fillStyle = COLORS.muted;
    ctx.font = `600 ${26 * u}px ${FONT}`;
    ctx.textAlign = "center";
    const team = st.match?.teams?.[side]?.trim();
    ctx.fillText(fitText(ctx, team ? `${tl.sideLabels[side]}　${team}` : tl.sideLabels[side], (BOX_W * 2 + BOX_GAP) * u), colX, top);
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
  let progress = 0; // 這段字幕講到哪裡（0～1），太長時用來翻頁
  if (st.coach) {
    sub = st.coach.comment.text;
    const dur = st.coach.duration || st.coach.comment.duration;
    progress = dur > 0 ? st.coach.elapsed / dur : 0;
  } else if (st.showSubtitles) {
    const seg = segmentAt(st.transcript, st.t);
    if (seg) {
      sub = seg.text;
      progress = seg.end > seg.start ? (st.t - seg.start) / (seg.end - seg.start) : 0;
    }
  }
  if (sub) {
    ctx.font = `${30 * u}px ${FONT}`;
    const lines = subtitlePage(wrap(ctx, sub, w - 200 * u), 2, progress);
    ctx.fillStyle = st.coach ? COLORS.coach : COLORS.text;
    lines.forEach((ln, i) => ctx.fillText(ln, w / 2, subTop + i * 44 * u));
  }

  // ── 辯題：字幕與時間軸之間
  const topic = st.match?.topic?.trim();
  if (topic) {
    ctx.font = `${20 * u}px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, `辯題：${topic}`, w - 200 * u), w / 2, 585 * u);
  }

  drawTimelineBar(ctx, w, h, st, u);
}

function drawTimelineBar(ctx: CanvasRenderingContext2D, w: number, h: number, st: FrameState, u: number) {
  const tl = st.timeline;
  const { x0, x1, y, barH } = timelineBarGeometry(w, h);
  const total = tl.duration || 1;
  const X = (t: number) => x0 + ((x1 - x0) * t) / total;

  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(x0, y, x1 - x0, barH);
  for (const s of tl.stages) {
    ctx.globalAlpha = st.editing && s.needsReview ? 0.55 : 0.9;
    ctx.fillStyle = stageColor(s);
    ctx.fillRect(X(s.start), y, Math.max(1, X(s.end) - X(s.start)), barH);
    // 自由辯論：下半部依換邊畫出哪一方在講
    if (s.type === "free" && s.turns?.length) {
      s.turns.forEach((turn, k) => {
        const end = k + 1 < s.turns!.length ? s.turns![k + 1].start : s.end;
        ctx.fillStyle = turn.side === "pro" ? COLORS.pro : COLORS.con;
        ctx.fillRect(X(turn.start), y + barH / 2, Math.max(1, X(end) - X(turn.start)), barH / 2);
      });
    }
    if (st.editing) {
      // 環節起點的刻度：可以拖
      ctx.globalAlpha = 1;
      ctx.fillStyle = s.needsReview ? COLORS.review : "#d0d4dc";
      ctx.fillRect(X(s.start) - 1, y - 5 * (barH / 26), 2, barH + 10 * (barH / 26));
    }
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
