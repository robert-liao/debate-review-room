// AI 檢查：匯出一個 Markdown 檔給使用者自己的 AI，再把 AI 的回答匯入。
// 第 2 版：AI 讀整份逐字稿，做三件事：校正字幕、標出每句是誰講的、確認待確認環節的起點。
// 純函式：檢討台與命令列共用。判斷規則（skill）放在 agent-skill.md，由呼叫的一方讀進來傳入。

import { moveStageStart } from "./edit.ts";
import type { Timeline, TimelineStage, Transcript, TranscriptSegment } from "./types.ts";

export const PACK_VERSION = 2;

const TYPE_NAMES: Record<TimelineStage["type"], string> = {
  speech: "單方發言",
  cross: "質詢（一問一答）",
  free: "自由辯論（雙方輪流）",
  shared: "共用",
};

function mmss(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const POS = ["", "一辯", "二辯", "三辯", "四辯"];

function speakerText(tl: Timeline, st: TimelineStage): string {
  if (!st.speakers.length) return "雙方";
  return st.speakers.map((s) => `${tl.sideLabels[s.side]}${POS[s.position] ?? s.position}`).join("、");
}

/** 環節的發言者代號：質詢是 [問方, 答方]，單方發言是 [講者]，自由辯論是空的 */
export function stageCodes(st: TimelineStage): string[] {
  return st.speakers.map((s) => `${s.side}${s.position}`);
}

/** 每一句落在哪個環節（用句子開始的時間判斷）；在環節之間就是 -1 */
export function segmentStages(tl: Timeline, tr: Transcript): number[] {
  return tr.segments.map((seg) => tl.stages.findIndex((st) => seg.start >= st.start && seg.start < st.end));
}

/** 產生匯出檔：整份逐字稿依環節分段，每句有句號，加上待確認環節的資訊 */
export function buildPack(matchName: string, tl: Timeline, tr: Transcript, skill: string): string {
  const out: string[] = [];
  out.push(`# 練習賽檢討台：請 AI 校正字幕、標出誰在講、確認環節起點（格式第 ${PACK_VERSION} 版）`, "");
  out.push("請照下面「你的任務」做，最後附上規定格式的 JSON。", "");
  out.push(skill.trim(), "");
  out.push("## 這場比賽", "");
  out.push(`- 場次名稱：${matchName}`);
  out.push(`- 賽制：${tl.format}，每方 ${tl.speakersPerSide} 位辯士`);
  out.push(`- 紀錄長度：${mmss(tl.duration)}（${Math.round(tl.duration)} 秒），共 ${tr.segments.length} 句`);
  if (tl.notRecorded?.length) out.push(`- 不在紀錄裡的環節（比賽開始後才開始錄等）：${tl.notRecorded.join("、")}`);
  out.push("", "| 環節代號 | 名稱 | 類型 | 發言 | 發言者代號 | 目前起點（秒） | 規定時長 | 狀態 |", "|---|---|---|---|---|---|---|---|");
  for (const st of tl.stages) {
    const state = st.basis === "manual" ? "已人工確認" : st.needsReview ? "**待確認**" : "";
    const codes = st.type === "free" ? "pro／con（分得出到辯位）" : st.type === "cross" ? `問方 ${stageCodes(st)[0]}、答方 ${stageCodes(st)[1]}` : stageCodes(st).join("、");
    out.push(`| ${st.id} | ${st.title} | ${TYPE_NAMES[st.type]} | ${speakerText(tl, st)} | ${codes} | ${st.start.toFixed(1)} | ${mmss(st.duration)} | ${state} |`);
  }
  out.push("", "## 逐字稿", "", "每行：`句號｜秒數｜文字`。「⋯停 N 秒」是停頓。", "");
  const where = segmentStages(tl, tr);
  let cur = -2;
  let lastEnd: number | undefined;
  tr.segments.forEach((seg, i) => {
    if (where[i] !== cur) {
      if (cur !== -2) out.push("```", "");
      cur = where[i];
      if (cur < 0) {
        out.push("### 環節之間（主席、試音、閒聊等）", "", "```");
      } else {
        const st = tl.stages[cur];
        const tag = st.needsReview && st.basis !== "manual" ? `，**起點待確認**（目前 ${st.start.toFixed(1)} 秒）` : "";
        const who = st.type === "cross" ? `問方 ${stageCodes(st)[0]}、答方 ${stageCodes(st)[1]}` : st.type === "free" ? "雙方輪流，正方先" : speakerText(tl, st);
        out.push(`### ${st.id}：${st.title}（${TYPE_NAMES[st.type]}；${who}${tag}）`, "", "```");
      }
      lastEnd = undefined;
    }
    if (lastEnd !== undefined && seg.start - lastEnd >= 3) out.push(`      ⋯停 ${Math.round(seg.start - lastEnd)} 秒`);
    out.push(`${i}｜${seg.start.toFixed(1)}｜${seg.text}`);
    lastEnd = seg.end;
  });
  if (cur !== -2) out.push("```");
  out.push("", "---", "請記得：最後附上 ```json 包起來的回答（corrections、speakers、decisions 三個欄位都要有）。");
  return out.join("\n") + "\n";
}

export interface AgentDecision {
  stageId: string;
  start: number;
  sure: boolean;
  note: string;
}

export interface AgentCorrection {
  i: number;
  text: string;
}

export interface AgentSpeakerRun {
  from: number;
  to: number;
  speaker: string;
}

export interface AgentResult {
  match?: string;
  decisions: AgentDecision[];
  corrections: AgentCorrection[];
  speakers: AgentSpeakerRun[];
}

/** 從 AI 的回答裡找出 JSON：優先找 ```json 區塊（取最後一個能解析的），找不到就找最外層的大括號 */
export function extractResult(text: string): AgentResult {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) blocks.push(text.slice(first, last + 1));
  let parsed: Record<string, unknown> | undefined;
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b.trim());
      if (Array.isArray(v)) {
        parsed = { decisions: v };
        break;
      }
      if (v && typeof v === "object" && ["decisions", "corrections", "speakers"].some((k) => Array.isArray(v[k]))) {
        parsed = v;
        break;
      }
    } catch {
      /* 下一個 */
    }
  }
  if (!parsed) throw new Error("回答裡找不到格式正確的 JSON（要有 corrections、speakers 或 decisions 陣列）");
  const arr = (k: string) => (Array.isArray(parsed![k]) ? (parsed![k] as Record<string, unknown>[]) : []);
  return {
    match: typeof parsed.match === "string" ? parsed.match : undefined,
    decisions: arr("decisions").map((x) => ({
      stageId: String(x.stageId ?? x.stage ?? x.id ?? ""),
      start: Number(x.start),
      sure: x.sure === true || x.sure === "true",
      note: String(x.note ?? x.reason ?? ""),
    })),
    corrections: arr("corrections").map((x) => ({ i: Number(x.i ?? x.index), text: String(x.text ?? "") })),
    speakers: arr("speakers").map((x) => ({
      from: Number(x.from ?? x.i),
      to: Number(x.to ?? x.from ?? x.i),
      speaker: String(x.speaker ?? "").trim(),
    })),
  };
}

export interface ApplyReport {
  timeline: Timeline;
  changed: { stageId: string; from: number; to: number; sure: boolean; note: string }[];
  confirmed: { stageId: string; sure: boolean; note: string }[];
  rejected: { stageId: string; reason: string }[];
}

const SAME = 0.3; // 秒：差距在這以內算「起點不變」

/** 套用 AI 的判斷：逐筆檢查，不合理的不採用。改了起點的依據記為 agent，並保留規則原本的起點以便還原 */
export function applyDecisions(tl: Timeline, decisions: AgentDecision[], via = "AI"): ApplyReport {
  let cur: Timeline = JSON.parse(JSON.stringify(tl));
  const report: ApplyReport = { timeline: cur, changed: [], confirmed: [], rejected: [] };
  const order = new Map(cur.stages.map((s, i) => [s.id, i]));
  const sorted = [...decisions].sort((a, b) => (order.get(a.stageId) ?? 0) - (order.get(b.stageId) ?? 0));
  for (const d of sorted) {
    const i = order.get(d.stageId);
    if (i === undefined) {
      report.rejected.push({ stageId: d.stageId, reason: "沒有這個環節代號" });
      continue;
    }
    const st = cur.stages[i];
    if (st.basis === "manual") {
      report.rejected.push({ stageId: d.stageId, reason: "已人工修正過，不讓 AI 改" });
      continue;
    }
    if (!Number.isFinite(d.start)) {
      report.rejected.push({ stageId: d.stageId, reason: "起點不是數字" });
      continue;
    }
    const prev = cur.stages[i - 1];
    const next = cur.stages[i + 1];
    if ((prev && d.start <= prev.start + 1) || (next && d.start >= next.start - 1) || d.start < 0 || d.start > cur.duration) {
      report.rejected.push({ stageId: d.stageId, reason: `起點 ${d.start} 秒超出前後環節的範圍` });
      continue;
    }
    const note = `${d.note}（${via}）`;
    if (Math.abs(d.start - st.start) <= SAME) {
      st.needsReview = !d.sure;
      st.agentNote = note;
      report.confirmed.push({ stageId: d.stageId, sure: d.sure, note });
      continue;
    }
    const ruleStart = st.ruleStart ?? st.start;
    const ruleBasis = st.ruleBasis ?? st.basis;
    const from = st.start;
    cur = moveStageStart(cur, i, d.start);
    const moved = cur.stages[i];
    moved.basis = "agent";
    moved.needsReview = !d.sure;
    moved.agentNote = note;
    moved.ruleStart = ruleStart;
    moved.ruleBasis = ruleBasis;
    report.changed.push({ stageId: d.stageId, from, to: moved.start, sure: d.sure, note });
  }
  report.timeline = cur;
  return report;
}

/** 接受 AI 的修改：取消待確認 */
export function acceptAgent(tl: Timeline, i: number): Timeline {
  const out: Timeline = JSON.parse(JSON.stringify(tl));
  out.stages[i].needsReview = false;
  return out;
}

/** 還原 AI 的修改：回到規則原本的起點與依據，重新標待確認 */
export function revertAgent(tl: Timeline, i: number): Timeline {
  const st = tl.stages[i];
  let out: Timeline = JSON.parse(JSON.stringify(tl));
  if (st.ruleStart !== undefined && Math.abs(st.ruleStart - st.start) > 0.01) out = moveStageStart(out, i, st.ruleStart);
  const s = out.stages[i];
  s.basis = st.ruleBasis ?? (st.basis === "agent" ? "format" : st.basis);
  s.needsReview = true;
  delete s.agentNote;
  delete s.ruleStart;
  delete s.ruleBasis;
  return out;
}

/** 兩段文字有多像（0～1）：1 減掉「編輯距離 ÷ 較長的長度」 */
export function similarity(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  if (!x.length && !y.length) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

const MIN_SIMILARITY = 0.5; // 校正後和原文至少要這麼像，太不像就不採用（避免 AI 改寫內容）
const SPEAKER_CODE = /^(?:(pro|con)([1-9])?|chair)$/;

export interface ResultReport {
  timeline: Timeline;
  transcript: Transcript;
  stages: ApplyReport;
  corrected: number;
  labeled: number;
  rejected: string[];
}

/** 套用 AI 的整份回答：環節起點、字幕校正、誰在講。逐筆檢查，不合理的不採用並說明原因 */
export function applyResult(tl: Timeline, tr: Transcript, result: AgentResult, via = "AI"): ResultReport {
  const stages = applyDecisions(tl, result.decisions, via);
  const timeline = stages.timeline;
  const transcript: Transcript = JSON.parse(JSON.stringify(tr));
  const segs = transcript.segments;
  const rejected: string[] = stages.rejected.map((r) => `環節 ${r.stageId}：${r.reason}`);
  let corrected = 0;
  for (const c of result.corrections) {
    const seg: TranscriptSegment | undefined = Number.isInteger(c.i) ? segs[c.i] : undefined;
    const text = c.text.trim();
    if (!seg) {
      rejected.push(`校正第 ${c.i} 句：沒有這一句`);
      continue;
    }
    if (!text) {
      rejected.push(`校正第 ${c.i} 句：改成空白`);
      continue;
    }
    const original = seg.asrText ?? seg.text;
    if (text === seg.text) continue;
    if (similarity(original, text) < MIN_SIMILARITY) {
      rejected.push(`校正第 ${c.i} 句：改動太大（「${original}」→「${text}」）`);
      continue;
    }
    if (seg.asrText === undefined) seg.asrText = seg.text;
    seg.text = text;
    corrected++;
  }
  // 誰在講：只標質詢與自由辯論；質詢只能是問方、答方或主席
  const where = segmentStages(timeline, transcript);
  let labeled = 0;
  for (const run of result.speakers) {
    const m = SPEAKER_CODE.exec(run.speaker);
    if (!m || !Number.isInteger(run.from) || !Number.isInteger(run.to) || run.from > run.to || run.from < 0 || run.to >= segs.length) {
      rejected.push(`誰在講 ${run.from}～${run.to}：格式不對（${run.speaker}）`);
      continue;
    }
    let bad = 0;
    for (let i = run.from; i <= run.to; i++) {
      const k = where[i];
      const st = k >= 0 ? timeline.stages[k] : undefined;
      if (!st || (st.type !== "cross" && st.type !== "free")) continue; // 只標質詢與自由辯論
      if (segs[i].speakerBasis === "manual") continue;
      if (st.type === "cross" && run.speaker !== "chair" && !stageCodes(st).includes(run.speaker)) {
        bad++;
        continue;
      }
      if (m[2] && Number(m[2]) > timeline.speakersPerSide) {
        bad++;
        continue;
      }
      segs[i].speaker = run.speaker;
      segs[i].speakerBasis = "agent";
      labeled++;
    }
    if (bad) rejected.push(`誰在講 ${run.from}～${run.to}：${bad} 句的發言者不屬於這個環節（${run.speaker}）`);
  }
  return { timeline, transcript, stages, corrected, labeled, rejected };
}

/** 還原 AI 的字幕校正 */
export function revertCorrections(tr: Transcript): Transcript {
  const out: Transcript = JSON.parse(JSON.stringify(tr));
  for (const s of out.segments) {
    if (s.asrText !== undefined) {
      s.text = s.asrText;
      delete s.asrText;
    }
  }
  return out;
}

/** 清掉 AI 標的「誰在講」（人工標的保留） */
export function clearAgentSpeakers(tr: Transcript): Transcript {
  const out: Transcript = JSON.parse(JSON.stringify(tr));
  for (const s of out.segments) {
    if (s.speakerBasis === "agent") {
      delete s.speaker;
      delete s.speakerBasis;
    }
  }
  return out;
}
