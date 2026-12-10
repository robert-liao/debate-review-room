// node --test server/exportApi.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareComments, packageDir } from "./exportApi.ts";

test("檢討包名稱只能是一層資料夾，而且要有 timeline.json", () => {
  const root = mkdtempSync(join(tmpdir(), "drr-pkgs-"));
  mkdirSync(join(root, "場次A"));
  writeFileSync(join(root, "場次A", "timeline.json"), "{}");
  mkdirSync(join(root, "空的"));
  assert.equal(packageDir(root, "場次A"), join(root, "場次A"));
  assert.equal(packageDir(root, "空的"), undefined);
  assert.equal(packageDir(root, "../場次A"), undefined);
  assert.equal(packageDir(root, ".."), undefined);
  assert.equal(packageDir(root, ""), undefined);
});

test("意見清單一樣才算同一份", () => {
  const a = [{ id: "c-1", file: "comments/c-1-1.webm", text: "有文字" }, { id: "c-2", file: "comments/c-2-2.webm" }];
  assert.equal(compareComments(a, a.map(({ id, file }) => ({ id, file }))), undefined);
  // 頁面多錄了一則（資料夾是另一份）
  assert.match(compareComments(a, [...a, { id: "c-3", file: "comments/c-3-3.webm" }])!, /1 則只在你開的那份/);
  // 重錄過：同 id 不同檔名
  assert.ok(compareComments(a, [a[0], { id: "c-2", file: "comments/c-2-9.webm" }]));
});
