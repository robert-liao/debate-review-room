// 人工修正 timeline：移動環節起點、確認環節、標自由辯論換邊、找待確認。
// 都是純函式：傳入 timeline，回傳修改後的新 timeline，不改原本的（方便復原）。

import type { Side, Timeline, TimelineStage } from "./types.ts";

const END_GRACE = 15; // 和處理流程一致：環節結束可以超過規定時長幾秒
const MIN_GAP = 1; // 兩個環節起點至少相隔幾秒

function clone(tl: Timeline): Timeline {
  return JSON.parse(JSON.stringify(tl)) as Timeline;
}

/** 起點離 t 最近的環節（按鍵標「環節開始」時，要改的是哪一個） */
export function nearestStageIndex(tl: Timeline, t: number): number {
  let best = 0;
  tl.stages.forEach((s, i) => {
    if (Math.abs(s.start - t) < Math.abs(tl.stages[best].start - t)) best = i;
  });
  return best;
}

/** 把第 i 個環節的起點改到 t，依據記為人工；前後環節的起訖跟著調整 */
export function moveStageStart(tl: Timeline, i: number, t: number): Timeline {
  const out = clone(tl);
  const st = out.stages[i];
  const prev = out.stages[i - 1];
  const next = out.stages[i + 1];
  const lo = prev ? prev.start + MIN_GAP : 0;
  const hi = next ? next.start - MIN_GAP : out.duration;
  const start = Math.round(Math.min(Math.max(t, lo), hi) * 100) / 100;
  st.start = start;
  if (st.end <= start) st.end = Math.min(next ? next.start : out.duration, start + st.duration + END_GRACE);
  if (next && st.end > next.start) st.end = next.start;
  if (prev && prev.end > start) prev.end = start;
  st.basis = "manual";
  st.needsReview = false;
  // 自由辯論：換邊要落在環節裡
  if (st.turns) st.turns = st.turns.filter((x) => x.start >= start && x.start < st.end);
  return out;
}

/** 確認這個環節沒問題：取消待確認（依據不變） */
export function confirmStage(tl: Timeline, i: number): Timeline {
  const out = clone(tl);
  out.stages[i].needsReview = false;
  return out;
}

export function stageIndexAt(tl: Timeline, t: number): number {
  return tl.stages.findIndex((s) => t >= s.start && t < s.end);
}

const TURN_REPLACE = 3; // 秒：人工標記附近的自動換邊視為同一次，取代掉

/** 自由辯論中，標記「此刻換 side 講」。回傳 undefined 表示 t 不在自由辯論裡 */
export function markTurn(tl: Timeline, t: number, side: Side): Timeline | undefined {
  const i = stageIndexAt(tl, t);
  if (i < 0 || tl.stages[i].type !== "free") return undefined;
  const out = clone(tl);
  const st = out.stages[i];
  const turns = (st.turns ?? []).filter(
    (x) => !(x.basis !== "manual" && Math.abs(x.start - t) <= TURN_REPLACE) && x.start !== t,
  );
  turns.push({ start: Math.round(t * 100) / 100, side, basis: "manual" });
  turns.sort((a, b) => a.start - b.start);
  st.turns = turns;
  return out;
}

/** t 之後（不含正在的這個）下一個待確認的環節；dir = -1 往前找 */
export function findReview(tl: Timeline, t: number, dir: 1 | -1 = 1): TimelineStage | undefined {
  const list = tl.stages.filter((s) => s.needsReview);
  if (dir === 1) return list.find((s) => s.start > t + 1);
  // 往前找時，剛跳到的這一個（起點在 15 秒內）不算
  return [...list].reverse().find((s) => s.start < t - 15);
}
