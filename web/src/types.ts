// 檢討包的資料型別。欄位定義的正本在 docs/domain-model.md。

export type Side = "pro" | "con";

export interface Speaker {
  side: Side;
  position: number;
}

export type Basis = "announcement" | "format" | "voice" | "manual";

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
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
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
