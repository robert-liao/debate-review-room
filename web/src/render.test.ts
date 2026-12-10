// node --test src/render.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { freeClocks, freeDebateSpans } from "./render.ts";
import type { TimelineStage, Transcript } from "./types.ts";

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

test("有逐句發言者就照句子：同方停頓算該方，換方空檔與主席不算", () => {
  const tr: Transcript = {
    segments: [
      { start: 90, end: 99, text: "主席宣告", speaker: "chair" },
      { start: 101, end: 105, text: "a", speaker: "pro1" },
      { start: 106, end: 110, text: "b", speaker: "pro2" }, // 同方：105～106 的停頓算正方
      { start: 112, end: 118, text: "c", speaker: "con" }, // 換方：110～112 不算
      { start: 118, end: 120, text: "d", speaker: "chair" },
      { start: 121, end: 125, text: "e", speaker: "con3" }, // 主席隔開：120～121 不算
    ],
  };
  // 換邊資料被逐句發言者取代
  const st = free([{ start: 100, side: "pro", basis: "voice" }]);
  assert.deepEqual(freeDebateSpans(st, tr), [
    { start: 101, end: 110, side: "pro" },
    { start: 112, end: 118, side: "con" },
    { start: 121, end: 125, side: "con" },
  ]);
  const c = freeClocks(st, 123, tr)!;
  assert.deepEqual(c.used, { pro: 9, con: 8 });
  assert.equal(c.running, "con");
  assert.equal(freeClocks(st, 111, tr)!.running, undefined);
  // 雙方用時加起來不會超過經過的時間
  assert.ok(c.used.pro + c.used.con <= 123 - st.start);
});
