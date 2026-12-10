// node --test src/render.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { freeClocks, freeDebateSpans, litLevels } from "./render.ts";
import type { Timeline, TimelineStage, Transcript } from "./types.ts";

function free(turns?: TimelineStage["turns"]): TimelineStage {
  // 自由辯論 100～460 秒，duration 是雙方合計 360 秒
  return { id: "f", title: "自由辯論", type: "free", start: 100, end: 460, duration: 360, speakers: [], basis: "format", needsReview: false, turns };
}

test("沒有換邊也沒有逐句發言者：不知道，不畫雙方計時", () => {
  assert.deepEqual(freeDebateSpans(free()), []);
  assert.equal(freeClocks(free(), 200), undefined);
});

test("照換邊計時：每段算到下一次換邊，時限是每方一半", () => {
  const st = free([
    { start: 100, side: "pro", basis: "voice" },
    { start: 130, side: "con", basis: "manual" },
    { start: 150, side: "pro", basis: "voice" },
  ]);
  const c = freeClocks(st, 160)!;
  assert.deepEqual(c.used, { pro: 40, con: 20 });
  assert.equal(c.running, "pro");
  assert.equal(c.limit, 180);
});

test("第一次換邊前的時間算另一方", () => {
  const st = free([{ start: 120, side: "con", basis: "manual" }]);
  assert.deepEqual(freeDebateSpans(st)[0], { start: 100, end: 120, side: "pro" });
  assert.deepEqual(freeClocks(st, 130)!.used, { pro: 20, con: 10 });
});

const TR: Transcript = {
  segments: [
    { start: 90, end: 99, text: "主席宣告", speaker: "chair" }, // 環節開始前，不算
    { start: 101, end: 105, text: "a", speaker: "pro1" },
    { start: 106, end: 110, text: "b", speaker: "pro2" },
    { start: 112, end: 118, text: "c", speaker: "con" },
    { start: 118, end: 120, text: "d", speaker: "chair" },
    { start: 121, end: 125, text: "e", speaker: "con3" },
  ],
};

test("有逐句發言者就照句子：一方停止發言就計另一方", () => {
  // 只有聲音判斷的換邊：被逐句發言者取代
  const st = free([{ start: 100, side: "pro", basis: "voice" }]);
  assert.deepEqual(freeDebateSpans(st, TR), [
    { start: 100, end: 110, side: "pro" }, // 第一句之前也算正方；105～106 同方停頓還是正方
    { start: 110, end: 460, side: "con" }, // 正方 110 講完就計反方；主席講話不換邊
  ]);
  const c = freeClocks(st, 123, TR)!;
  assert.deepEqual(c.used, { pro: 10, con: 13 });
  assert.equal(c.running, "con");
  assert.equal(freeClocks(st, 111, TR)!.running, "con"); // 正方講完、反方還沒開口：計反方
  assert.equal(freeClocks(st, 109, TR)!.running, "pro");
});

test("人工標的換邊優先於逐句發言者，色塊也跟著換邊", () => {
  const st = free([
    { start: 100, side: "pro", basis: "voice" },
    { start: 112, side: "con", basis: "voice" },
    { start: 121, side: "pro", basis: "manual" },
  ]);
  const c = freeClocks(st, 123, TR)!;
  assert.deepEqual(c.used, { pro: 14, con: 9 });
  assert.equal(c.running, "pro");
  // 123 秒那句標的是反方三辯，但人工說換正方了：正方半亮，反方不亮
  const tl: Timeline = { schema: 1, format: "測試", speakersPerSide: 3, sideLabels: { pro: "正方", con: "反方" }, duration: 600, stages: [st] };
  assert.deepEqual(litLevels(tl, st, 123, TR), { pro: [0, 0.5, 0.5, 0.5], con: [0, 0, 0, 0] });
  // 和換邊同方的句子照樣照句子亮（101 秒是正方一辯）
  assert.deepEqual(litLevels(tl, st, 102, TR), { pro: [0, 1, 0, 0], con: [0, 0, 0, 0] });
});
