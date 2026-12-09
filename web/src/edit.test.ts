// node --test src/edit.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmStage, findReview, markTurn, moveStageStart, nearestStageIndex } from "./edit.ts";
import type { Timeline, TimelineStage } from "./types.ts";

function stage(id: string, start: number, end: number, type: TimelineStage["type"] = "speech"): TimelineStage {
  return { id, title: id, type, start, end, duration: 210, speakers: [], basis: "format", needsReview: true };
}

const TL: Timeline = {
  schema: 1, format: "測試", speakersPerSide: 3, sideLabels: { pro: "正方", con: "反方" }, duration: 1000,
  stages: [
    stage("a", 10, 220),
    stage("b", 240, 450),
    stage("free", 470, 830, "free"),
    stage("c", 850, 990),
  ],
};
TL.stages[2].turns = [
  { start: 470, side: "pro", basis: "voice" },
  { start: 500, side: "con", basis: "voice" },
  { start: 530, side: "pro", basis: "voice" },
];

test("nearestStageIndex 找起點最近的環節", () => {
  assert.equal(nearestStageIndex(TL, 250), 1);
  assert.equal(nearestStageIndex(TL, 200), 1);
  assert.equal(nearestStageIndex(TL, 100), 0);
});

test("moveStageStart 改起點、記人工、調整前一個的結尾", () => {
  const out = moveStageStart(TL, 1, 200);
  assert.equal(out.stages[1].start, 200);
  assert.equal(out.stages[1].basis, "manual");
  assert.equal(out.stages[1].needsReview, false);
  assert.equal(out.stages[0].end, 200);
  assert.equal(TL.stages[1].start, 240, "原本的不能被改到");
});

test("moveStageStart 不能越過前後環節的起點", () => {
  const out = moveStageStart(TL, 1, 5);
  assert.ok(out.stages[1].start > out.stages[0].start);
  const out2 = moveStageStart(TL, 1, 900);
  assert.ok(out2.stages[1].start < out2.stages[2].start);
});

test("confirmStage 只取消待確認", () => {
  const out = confirmStage(TL, 0);
  assert.equal(out.stages[0].needsReview, false);
  assert.equal(out.stages[0].basis, "format");
});

test("markTurn 取代附近的自動換邊，保留其他", () => {
  const out = markTurn(TL, 502, "con")!;
  const turns = out.stages[2].turns!;
  assert.deepEqual(turns.map((x) => [x.start, x.side, x.basis]), [
    [470, "pro", "voice"],
    [502, "con", "manual"],
    [530, "pro", "voice"],
  ]);
  assert.equal(markTurn(TL, 100, "pro"), undefined, "不在自由辯論裡");
});

test("findReview 往後、往前找待確認", () => {
  const tl = confirmStage(TL, 1);
  assert.equal(findReview(tl, 20)?.id, "free");
  assert.equal(findReview(tl, 480, -1)?.id, "a");
});
