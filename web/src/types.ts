// 檢討包的資料型別。欄位定義的正本在 docs/domain-model.md。

export type Side = "pro" | "con";

export interface Speaker {
  side: Side;
  position: number;
}

// agent：AI 檢查修正過
export type Basis = "announcement" | "format" | "voice" | "manual" | "agent";

export interface TimelineStage {
  id: string;
  title: string;
  type: "speech" | "cross" | "free" | "shared";
  start: number;
  end: number;
  /** 規定時長（秒） */
  duration: number;
  speakers: Speaker[];
  basis: Basis;
  needsReview: boolean;
  /** AI 檢查的理由 */
  agentNote?: string;
  /** AI 改起點前，規則原本給的起點與依據（還原用） */
  ruleStart?: number;
  ruleBasis?: Basis;
  /** 自由辯論的換邊：每段是哪一方（第 2 層或人工標記） */
  turns?: { start: number; side: Side; basis: Basis }[];
}

export interface Timeline {
  schema: number;
  format: string;
  speakersPerSide: number;
  sideLabels: Record<Side, string>;
  duration: number;
  stages: TimelineStage[];
  /** 不在紀錄裡的環節 */
  notRecorded?: string[];
}

/** 這句是誰講的：pro1～pro3、con1～con3（到辯位）、pro、con（只知道持方）、chair（主席、計時、旁人） */
export type SpeakerCode = string;

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  /** AI 校正過字幕時，語音辨識的原文（還原用） */
  asrText?: string;
  /** 這句是誰講的 */
  speaker?: SpeakerCode;
  speakerBasis?: Basis;
}

export interface Transcript {
  segments: TranscriptSegment[];
}

export interface CoachComment {
  id: string;
  /** 比賽中的時間點（秒） */
  time: number;
  /** 檢討包內的相對路徑，例如 comments/c-001.webm */
  file: string;
  /** 意見錄音長度（秒） */
  duration: number;
  /** 轉成的文字，處理流程補上 */
  text: string;
  createdAt: string;
}

export interface CommentsFile {
  schema: number;
  comments: CoachComment[];
}

export interface Match {
  schema: number;
  format: string;
  topic: string;
  teams: Record<Side, string>;
}
