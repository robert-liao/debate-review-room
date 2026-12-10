// 檢討台的「輸出影片」：掛在本機的 Vite 伺服器（npm run dev 與 vite preview 都有），
// 按鈕呼叫這裡，依序跑教練意見轉文字（drr comments）、輸出精華版、輸出整場版。
// 網頁用資料夾選擇器開檢討包，拿不到路徑，所以用檢討包名稱到 data/packages/ 找，
// 再比對意見清單，對不上就拒絕，避免輸出到另一份。

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

interface CommentRef {
  id: string;
  file: string;
  text?: string;
}

/** 網頁送來的請求 */
export interface ExportRequest {
  name: string;
  comments: { id: string; file: string }[];
}

/** 回應是一行一個 JSON（NDJSON），邊做邊送 */
export type ExportEvent =
  | { type: "step"; msg: string }
  | { type: "progress"; msg: string }
  | { type: "done"; files: string[]; dir: string }
  | { type: "error"; msg: string };

let running = false;

/** 檢討包資料夾：名稱只能是一層資料夾名，不能有路徑 */
export function packageDir(root: string, name: string): string | undefined {
  if (!name || name === "." || name === ".." || /[/\\]/.test(name)) return undefined;
  const dir = resolve(root, name);
  return existsSync(join(dir, "timeline.json")) ? dir : undefined;
}

/** 找到的那份和網頁開的是不是同一份：意見的 id 與錄音檔名要完全一樣。回傳不一樣的說明，一樣就 undefined */
export function compareComments(disk: CommentRef[], page: { id: string; file: string }[]): string | undefined {
  const key = (c: { id: string; file: string }) => `${c.id}\t${c.file}`;
  const a = new Set(disk.map(key));
  const b = new Set(page.map(key));
  const onlyDisk = [...a].filter((x) => !b.has(x)).length;
  const onlyPage = [...b].filter((x) => !a.has(x)).length;
  if (!onlyDisk && !onlyPage) return undefined;
  return `資料夾裡有 ${disk.length} 則意見、你開的有 ${page.length} 則（${onlyPage} 則只在你開的那份、${onlyDisk} 則只在資料夾）`;
}

function readComments(dir: string): CommentRef[] {
  try {
    return JSON.parse(readFileSync(join(dir, "comments.json"), "utf8")).comments ?? [];
  } catch {
    return [];
  }
}

/** 跑一個指令，輸出逐行（\r 也算換行）交給 onLine；回傳結束碼 */
function run(cmd: string, args: string[], cwd: string, onLine: (line: string) => void): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const p = spawn(cmd, args, { cwd, env: process.env });
    const feed = (buf: Buffer) => {
      for (const line of String(buf).split(/[\r\n]+/)) if (line.trim()) onLine(line.trim());
    };
    p.stdout.on("data", feed);
    p.stderr.on("data", feed);
    p.on("error", reject);
    p.on("close", (code) => resolvePromise(code ?? 1));
  });
}

async function handleExport(webRoot: string, req: IncomingMessage, res: ServerResponse) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let input: ExportRequest;
  try {
    input = JSON.parse(body) as ExportRequest;
  } catch {
    res.statusCode = 400;
    res.end("請求格式不對");
    return;
  }
  const repo = resolve(webRoot, "..");
  const packagesRoot = join(repo, "data", "packages");
  const send = (ev: ExportEvent) => res.write(JSON.stringify(ev) + "\n");
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");

  const dir = packageDir(packagesRoot, input.name);
  if (!dir) {
    send({ type: "error", msg: `在 ${packagesRoot} 找不到檢討包「${input.name}」。輸出影片只能用放在這裡的檢討包。` });
    res.end();
    return;
  }
  const diff = compareComments(readComments(dir), input.comments ?? []);
  if (diff) {
    send({ type: "error", msg: `${dir} 和你開的不是同一份：${diff}。請開這個資料夾再輸出。` });
    res.end();
    return;
  }
  if (running) {
    send({ type: "error", msg: "已經在輸出了，等它做完再按。" });
    res.end();
    return;
  }

  running = true;
  const files: string[] = [];
  try {
    const comments = readComments(dir);
    if (comments.some((c) => !c.text)) {
      send({ type: "step", msg: "教練意見轉文字…" });
      const code = await run("uv", ["run", "drr", "comments", dir], join(repo, "processing"), (l) => {
        if (/轉了/.test(l)) send({ type: "progress", msg: l });
      }).catch((e: NodeJS.ErrnoException) => {
        throw new Error(e.code === "ENOENT" ? "找不到 uv：這台電腦要先裝處理工具（見 docs/guide-agent.md）" : String(e));
      });
      if (code !== 0) throw new Error("教練意見轉文字失敗");
    }
    const modes: ["highlight" | "full", string][] = comments.length
      ? [["highlight", "精華版"], ["full", "整場版"]]
      : [["full", "整場版"]];
    for (const [mode, label] of modes) {
      send({ type: "step", msg: `輸出${label}…` });
      let last = "";
      const code = await run(process.execPath, ["scripts/export.ts", dir, mode], webRoot, (l) => {
        last = l;
        send({ type: "progress", msg: /^\d+%$/.test(l) ? `${label} ${l}` : l });
      });
      if (code !== 0) throw new Error(`${label}輸出失敗：${last}`);
      files.push(`exports/${mode}.mp4`);
    }
    send({ type: "done", files, dir });
  } catch (e) {
    send({ type: "error", msg: e instanceof Error ? e.message : String(e) });
  } finally {
    running = false;
    res.end();
  }
}

/** Vite 外掛：開發伺服器與預覽伺服器都掛 /api/export */
export function exportApi(): Plugin {
  let webRoot = process.cwd();
  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? "").split("?")[0];
    if (url === "/api/export/ping" && req.method === "GET") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, packages: join(resolve(webRoot, ".."), "data", "packages"), running }));
      return;
    }
    if (url === "/api/export" && req.method === "POST") {
      // 只接受檢討台自己的頁面送來的請求，其他網站不能叫它跑
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) {
        res.statusCode = 403;
        res.end("只接受檢討台自己的頁面");
        return;
      }
      void handleExport(webRoot, req, res);
      return;
    }
    next();
  };
  return {
    name: "drr-export-api",
    configResolved(config) {
      webRoot = config.root;
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
