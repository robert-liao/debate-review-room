// node --test src/agentPack.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptAgent, applyDecisions, buildPack, extractResult, revertAgent } from "./agentPack.ts";
import type { Timeline, TimelineStage, Transcript } from "./types.ts";

function stage(id: string, start: number, end: number, needsReview = true): TimelineStage {
  return { id, title: id, type: "speech", start, end, duration: 210, speakers: [{ side: "pro", position: 1 }], basis: "format", needsReview };
}

const TL: Timeline = {
  schema: 1, format: "測試", speakersPerSide: 3, sideLabels: { pro: "正方", con: "反方" }, duration: 1000,
  stages: [stage("a", 10, 220, false), stage("b", 240, 450), stage("c", 470, 700)],
};
const TR: Transcript = {
  segments: [
    { start: 200, end: 210, text: "謝謝" },
    { start: 230, end: 232, text: "聽得到嗎" },
    { start: 240, end: 245, text: "謝謝主席各位好" },
    { start: 900, end: 905, text: "不該出現在片段裡" },
  ],
};

test("buildPack 只放待確認環節附近的逐字稿", () => {
  const md = buildPack("場次A", TL, TR, "## 你的任務\n規則");
  assert.match(md, /場次名稱：場次A/);
  assert.match(md, /### b（b）/);
  assert.match(md, /240\.0 謝謝主席各位好   ◀ 目前起點/);
  assert.match(md, /⋯停 \d+ 秒/);
  assert.doesNotMatch(md, /不該出現在片段裡/);
  assert.doesNotMatch(md, /### a（a）/, "不是待確認的不列");
});

test("extractResult 從整段回答裡找出最後一個 JSON 區塊", () => {
  const text = "我的判斷如下……\n```json\n{\"format\":\"drr-agent-result\",\"version\":1,\"match\":\"場次A\",\"decisions\":[{\"stageId\":\"b\",\"start\":236.5,\"sure\":true,\"note\":\"招呼語\"}]}\n```\n以上。";
  const r = extractResult(text);
  assert.equal(r.match, "場次A");
  assert.deepEqual(r.decisions, [{ stageId: "b", start: 236.5, sure: true, note: "招呼語" }]);
});

test("extractResult 沒有程式碼區塊也找得到；找不到就報錯", () => {
  assert.equal(extractResult('結果：{"decisions":[{"stageId":"b","start":"241","sure":"true","note":"x"}]}').decisions[0].start, 241);
  assert.throws(() => extractResult("我看不出來"));
});

test("applyDecisions 改起點、確認、拒絕不合理的", () => {
  const r = applyDecisions(TL, [
    { stageId: "b", start: 236, sure: true, note: "招呼語在前" },
    { stageId: "c", start: 470.1, sure: false, note: "看起來沒錯" },
    { stageId: "x", start: 1, sure: true, note: "" },
    { stageId: "a", start: 999, sure: true, note: "" },
  ], "Claude");
  const b = r.timeline.stages[1];
  assert.equal(b.start, 236);
  assert.equal(b.basis, "agent");
  assert.equal(b.needsReview, false);
  assert.equal(b.ruleStart, 240);
  assert.equal(b.agentNote, "招呼語在前（Claude）");
  assert.equal(r.timeline.stages[0].end, 220, "前一個環節沒重疊就不用調");
  assert.equal(r.timeline.stages[2].needsReview, true, "沒把握的仍待確認");
  assert.equal(r.confirmed.length, 1);
  assert.deepEqual(r.rejected.map((x) => x.stageId), ["x", "a"]);
  assert.equal(TL.stages[1].start, 240, "原本的不能被改到");
});

test("還原回到規則的起點；接受取消待確認", () => {
  const r = applyDecisions(TL, [{ stageId: "b", start: 236, sure: false, note: "n" }]);
  const back = revertAgent(r.timeline, 1);
  assert.equal(back.stages[1].start, 240);
  assert.equal(back.stages[1].basis, "format");
  assert.equal(back.stages[1].agentNote, undefined);
  assert.equal(acceptAgent(r.timeline, 1).stages[1].needsReview, false);
});

test("人工修正過的不讓 AI 改", () => {
  const tl: Timeline = JSON.parse(JSON.stringify(TL));
  tl.stages[1].basis = "manual";
  const r = applyDecisions(tl, [{ stageId: "b", start: 236, sure: true, note: "" }]);
  assert.equal(r.rejected[0].stageId, "b");
});
