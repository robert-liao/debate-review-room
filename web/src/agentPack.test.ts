// node --test src/agentPack.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptAgent, applyDecisions, applyResult, buildPack, clearAgentSpeakers, extractResult, revertAgent, revertCorrections, similarity } from "./agentPack.ts";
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

test("buildPack 放整份逐字稿、每句有句號，依環節分段", () => {
  const md = buildPack("場次A", TL, TR, "## 你的任務\n規則");
  assert.match(md, /場次名稱：場次A/);
  assert.match(md, /2｜240\.0｜謝謝主席各位好/);
  assert.match(md, /3｜900\.0｜/, "第 2 版放整份逐字稿");
  assert.match(md, /### b：b（單方發言；正方一辯，\*\*起點待確認\*\*/);
  assert.match(md, /### 環節之間/);
});

test("extractResult 從整段回答裡找出最後一個 JSON 區塊", () => {
  const text = "我的判斷如下……\n```json\n{\"format\":\"drr-agent-result\",\"version\":2,\"match\":\"場次A\",\"corrections\":[{\"i\":1,\"text\":\"聽得到嗎？\"}],\"speakers\":[],\"decisions\":[{\"stageId\":\"b\",\"start\":236.5,\"sure\":true,\"note\":\"招呼語\"}]}\n```\n以上。";
  const r = extractResult(text);
  assert.equal(r.match, "場次A");
  assert.deepEqual(r.decisions, [{ stageId: "b", start: 236.5, sure: true, note: "招呼語" }]);
  assert.deepEqual(r.corrections, [{ i: 1, text: "聽得到嗎？" }]);
  assert.deepEqual(r.speakers, []);
});

test("extractResult 沒有程式碼區塊也找得到；找不到就報錯", () => {
  assert.equal(extractResult('結果：{"decisions":[{"stageId":"b","start":"241","sure":"true","note":"x"}]}').decisions[0].start, 241);
  assert.throws(() => extractResult("我看不出來"));
});

// 有質詢的範例：c 是反方三辯質詢正方一辯
const TL2: Timeline = JSON.parse(JSON.stringify(TL));
TL2.stages[2] = { ...TL2.stages[2], type: "cross", speakers: [{ side: "con", position: 3 }, { side: "pro", position: 1 }] };
const TR2: Transcript = {
  segments: [
    { start: 300, end: 305, text: "我方認為深論的重點是" },
    { start: 480, end: 484, text: "對方便宜你好先確認一下" },
    { start: 485, end: 488, text: "好的請問" },
    { start: 489, end: 492, text: "對" },
  ],
};

test("applyResult：校正字幕、拒絕改動太大的", () => {
  const r = applyResult(TL2, TR2, { decisions: [], speakers: [], corrections: [
    { i: 0, text: "我方認為申論的重點是" },
    { i: 1, text: "對方辯友你好，先確認一下" },
    { i: 2, text: "這是 AI 自己編的一整句完全不同的話" },
    { i: 99, text: "沒有這句" },
  ] });
  assert.equal(r.corrected, 2);
  assert.equal(r.transcript.segments[0].text, "我方認為申論的重點是");
  assert.equal(r.transcript.segments[0].asrText, "我方認為深論的重點是");
  assert.equal(r.transcript.segments[2].text, "好的請問", "改動太大的不採用");
  assert.equal(r.rejected.length, 2);
  assert.equal(TR2.segments[0].text, "我方認為深論的重點是", "原本的不能被改到");
  const back = revertCorrections(r.transcript);
  assert.equal(back.segments[0].text, "我方認為深論的重點是");
  assert.equal(back.segments[0].asrText, undefined);
});

test("applyResult：誰在講只標質詢與自由辯論，質詢只接受問方答方", () => {
  const r = applyResult(TL2, TR2, { decisions: [], corrections: [], speakers: [
    { from: 0, to: 0, speaker: "pro1" },   // 申論環節：不標
    { from: 1, to: 2, speaker: "con3" },   // 質詢的問方
    { from: 3, to: 3, speaker: "con2" },   // 不屬於這場質詢：拒絕
  ] });
  const s = r.transcript.segments;
  assert.equal(s[0].speaker, undefined);
  assert.equal(s[1].speaker, "con3");
  assert.equal(s[1].speakerBasis, "agent");
  assert.equal(s[3].speaker, undefined);
  assert.equal(r.labeled, 2);
  assert.ok(r.rejected.some((x) => x.includes("不屬於")));
  assert.equal(clearAgentSpeakers(r.transcript).segments[1].speaker, undefined);
});

test("similarity", () => {
  assert.equal(similarity("對方便宜", "對方辯友"), 0.5);
  assert.ok(similarity("我方認為深論的重點是", "我方認為申論的重點是") > 0.85);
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
