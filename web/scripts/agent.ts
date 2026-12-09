// AI 檢查的命令列版（D-031）：和檢討台共用同一份匯出與匯入程式。
//
//   node scripts/agent.ts pack <檢討包>                     → 印出匯出檔（Markdown）
//   node scripts/agent.ts import <檢討包> <回答檔> [--via 名稱] → 匯入 AI 的回答，寫回 timeline.json（先備份）
//   node scripts/agent.ts run <檢討包> --via claude|codex|agy      → 用該家的命令列工具（訂閱登入）跑完並匯入
//
// run 的做法見 docs/architecture.md「AI 檢查」：在空的暫存資料夾裡、只讓 AI 回答（不給讀寫檔案或執行指令的權限）。

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyDecisions, buildPack, extractResult } from "../src/agentPack.ts";
import type { Timeline, Transcript } from "../src/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(here, "../src/agent-skill.md"), "utf8");

const [cmd, pkg, answerFile] = process.argv.slice(2);
const viaIdx = process.argv.indexOf("--via");
const via = viaIdx > 0 ? process.argv[viaIdx + 1] : "AI";
if (!cmd || !pkg) {
  console.error("用法：node scripts/agent.ts pack <檢討包> | import <檢討包> <回答檔> [--via 名稱] | run <檢討包> --via codex|claude|agy");
  process.exit(1);
}
const tlPath = join(pkg, "timeline.json");
const timeline = JSON.parse(readFileSync(tlPath, "utf8")) as Timeline;

const PROMPT =
  "以下是使用者上傳的檔案內容。請完全照檔案裡的指示做，最後附上規定格式的 JSON。" +
  "不要讀寫任何檔案，也不要執行任何指令，只要回答。";
const TIMEOUT_MS = 6 * 60 * 1000;

/** 用各家的命令列工具跑：檔案內容從標準輸入送進去，回傳 AI 的回答文字 */
function runCLI(service: string, pack: string): string {
  const cwd = mkdtempSync(join(tmpdir(), "drr-ai-")); // 空資料夾：AI 就算想讀檔也沒東西可讀
  try {
    const opts = { cwd, input: pack, encoding: "utf8" as const, timeout: TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024 };
    let r;
    if (service === "claude") {
      // 題目要放在 --tools 前面，否則會被當成工具清單；--tools "" 表示不給任何工具
      r = spawnSync("claude", ["-p", PROMPT, "--tools", ""], opts);
    } else if (service === "codex") {
      const out = join(cwd, "answer.txt");
      r = spawnSync("codex", ["exec", "-s", "read-only", "--skip-git-repo-check", "--ephemeral", "--color", "never", "-o", out, PROMPT], opts);
      if (r.status === 0) return readFileSync(out, "utf8");
    } else if (service === "agy" || service === "gemini") {
      // Gemini：個人帳號已不能用 Gemini CLI，改用 Antigravity 的 agy。
      // agy 沒說明會讀標準輸入，所以把匯出檔接在題目後面；plan 模式唯讀，再加沙盒
      r = spawnSync("agy", ["-p", `${PROMPT}\n\n${pack}`, "--mode", "plan", "--sandbox", "--print-timeout", "360s"], {
        ...opts,
        input: "",
      });
    } else {
      throw new Error(`不支援的服務：${service}（可用 claude、codex、agy）`);
    }
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`${service} 結束碼 ${r.status}：${(r.stderr || "").slice(-500)}`);
    return r.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const SERVICE_NAMES: Record<string, string> = { claude: "Claude", codex: "ChatGPT（Codex）", agy: "Gemini（Antigravity）", gemini: "Gemini（Antigravity）" };

function report(r: ReturnType<typeof applyDecisions>) {
  for (const c of r.changed) console.log(`改  ${c.stageId.padEnd(12)} ${c.from.toFixed(1)} → ${c.to.toFixed(1)}  ${c.sure ? "有把握" : "待確認"}  ${c.note}`);
  for (const c of r.confirmed) console.log(`確認 ${c.stageId.padEnd(12)} ${c.sure ? "有把握" : "待確認"}  ${c.note}`);
  for (const c of r.rejected) console.log(`沒採用 ${c.stageId.padEnd(10)} ${c.reason}`);
}

if (cmd === "run") {
  const transcript = JSON.parse(readFileSync(join(pkg, "transcript.json"), "utf8")) as Transcript;
  const pack = buildPack(basename(pkg.replace(/\/$/, "")), timeline, transcript, skill);
  const service = via.toLowerCase();
  const started = Date.now();
  console.log(`送出匯出檔（${pack.length} 字元）給 ${service}…`);
  const answer = runCLI(service, pack);
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  mkdirSync(join(pkg, "work"), { recursive: true });
  const saved = join(pkg, "work", `ai-${service}-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`);
  writeFileSync(saved, answer);
  const result = extractResult(answer);
  const r = applyDecisions(timeline, result.decisions, SERVICE_NAMES[service] ?? service);
  copyFileSync(tlPath, `${tlPath}.before-ai`);
  writeFileSync(tlPath, JSON.stringify(r.timeline, null, 2) + "\n");
  report(r);
  console.log(`耗時 ${secs} 秒；回答存在 ${saved}；已寫回 ${tlPath}（原檔備份為 timeline.json.before-ai）`);
} else if (cmd === "pack") {
  const transcript = JSON.parse(readFileSync(join(pkg, "transcript.json"), "utf8")) as Transcript;
  process.stdout.write(buildPack(basename(pkg.replace(/\/$/, "")), timeline, transcript, skill));
} else if (cmd === "import") {
  const result = extractResult(readFileSync(answerFile, "utf8"));
  const r = applyDecisions(timeline, result.decisions, via);
  copyFileSync(tlPath, `${tlPath}.before-ai`);
  writeFileSync(tlPath, JSON.stringify(r.timeline, null, 2) + "\n");
  report(r);
  console.log(`已寫回 ${tlPath}（原檔備份為 timeline.json.before-ai）`);
} else {
  console.error(`不認得的指令：${cmd}`);
  process.exit(1);
}
