// AI 檢查（D-031）：匯出一個 Markdown 檔給使用者自己的 AI，再把 AI 的回答匯入。
// 純函式：檢討台與命令列共用。判斷規則（skill）放在 agent-skill.md，由呼叫的一方讀進來傳入。

import { moveStageStart } from "./edit.ts";
import type { Timeline, TimelineStage, Transcript } from "./types.ts";

export const PACK_VERSION = 1;
const BEFORE = 90; // 起點前給幾秒逐字稿
const AFTER = 45; // 起點後給幾秒
const GAP_MARK = 3; // 停頓幾秒以上標出來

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

function speakerText(tl: Timeline, st: TimelineStage): string {
  if (!st.speakers.length) return "雙方";
  const pos = ["", "一辯", "二辯", "三辯", "四辯"];
  return st.speakers.map((s) => `${tl.sideLabels[s.side]}${pos[s.position] ?? s.position}`).join("、");
}

/** 產生匯出檔。只放待確認環節前後的逐字稿片段，不放整份逐字稿。 */
export function buildPack(matchName: string, tl: Timeline, tr: Transcript, skill: string): string {
  const out: string[] = [];
  out.push(`# 練習賽檢討台：請 AI 檢查環節起點（格式第 ${PACK_VERSION} 版）`, "");
  out.push("請照下面「你的任務」做，最後附上規定格式的 JSON。", "");
  out.push(skill.trim(), "");
  out.push("## 這場比賽", "");
  out.push(`- 場次名稱：${matchName}`);
  out.push(`- 賽制：${tl.format}，每方 ${tl.speakersPerSide} 位辯士`);
  out.push(`- 紀錄長度：${mmss(tl.duration)}（${Math.round(tl.duration)} 秒）`);
  if (tl.notRecorded?.length) out.push(`- 不在紀錄裡的環節（比賽開始後才開始錄等）：${tl.notRecorded.join("、")}`);
  out.push("", "| 環節代號 | 名稱 | 類型 | 發言 | 目前起點（秒） | 規定時長 | 狀態 |", "|---|---|---|---|---|---|---|");
  for (const st of tl.stages) {
    const state = st.basis === "manual" ? "已人工確認，不用檢查" : st.needsReview ? "**待確認**" : "";
    out.push(`| ${st.id} | ${st.title} | ${TYPE_NAMES[st.type]} | ${speakerText(tl, st)} | ${st.start.toFixed(1)} | ${mmss(st.duration)} | ${state} |`);
  }
  const targets = tl.stages.filter((s) => s.needsReview && s.basis !== "manual");
  out.push("", `## 待確認的環節（共 ${targets.length} 個）`);
  if (!targets.length) out.push("", "這場沒有待確認的環節，回答 decisions 給空陣列即可。");
  for (const st of targets) {
    const i = tl.stages.indexOf(st);
    const prev = tl.stages[i - 1];
    const next = tl.stages[i + 1];
    out.push("", `### ${st.id}（${st.title}）`, "");
    out.push(`- 目前起點：${st.start.toFixed(1)} 秒（${mmss(st.start)}），規定時長 ${mmss(st.duration)}，發言：${speakerText(tl, st)}`);
    if (prev) out.push(`- 前一個環節：${prev.title}，${prev.start.toFixed(1)}～${prev.end.toFixed(1)} 秒`);
    if (next) out.push(`- 後一個環節：${next.title}，起點 ${next.start.toFixed(1)} 秒`);
    out.push(`- 逐字稿（${(st.start - BEFORE).toFixed(0)}～${(st.start + AFTER).toFixed(0)} 秒；每行開頭是秒數；「⋯停 N 秒」是停頓）：`, "", "```");
    let lastEnd: number | undefined;
    for (const seg of tr.segments) {
      if (seg.start < st.start - BEFORE || seg.start > st.start + AFTER) continue;
      if (lastEnd !== undefined && seg.start - lastEnd >= GAP_MARK) out.push(`      ⋯停 ${Math.round(seg.start - lastEnd)} 秒`);
      const mark = Math.abs(seg.start - st.start) < 0.05 ? "   ◀ 目前起點" : "";
      out.push(`${seg.start.toFixed(1).padStart(7)} ${seg.text}${mark}`);
      lastEnd = seg.end;
    }
    out.push("```");
  }
  out.push("", "---", "請記得：最後附上 ```json 包起來的回答。");
  return out.join("\n") + "\n";
}

export interface AgentDecision {
  stageId: string;
  start: number;
  sure: boolean;
  note: string;
}

/** 從 AI 的回答裡找出 JSON：優先找 ```json 區塊（取最後一個能解析的），找不到就找最外層的大括號 */
export function extractResult(text: string): { decisions: AgentDecision[]; match?: string } {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) blocks.push(text.slice(first, last + 1));
  let parsed: unknown;
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b.trim());
      if (v && (Array.isArray(v) || Array.isArray((v as { decisions?: unknown }).decisions))) {
        parsed = v;
        break;
      }
    } catch {
      /* 下一個 */
    }
  }
  if (!parsed) throw new Error("回答裡找不到格式正確的 JSON（要有 decisions 陣列）");
  const obj: { decisions: unknown[]; match?: string } = Array.isArray(parsed)
    ? { decisions: parsed }
    : (parsed as { decisions: unknown[]; match?: string });
  const decisions = obj.decisions.map((d) => {
    const x = d as Record<string, unknown>;
    return {
      stageId: String(x.stageId ?? x.stage ?? x.id ?? ""),
      start: Number(x.start),
      sure: x.sure === true || x.sure === "true",
      note: String(x.note ?? x.reason ?? ""),
    };
  });
  return { decisions, match: obj.match };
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
