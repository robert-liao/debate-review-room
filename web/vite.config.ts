import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { exportApi } from "./server/exportApi.ts";

// 首頁的截圖在 web/ 外面（docs/images/）：建置時 Vite 會自己收進去，開發伺服器要換成它讀得到的路徑
const devDocsImages: Plugin = {
  name: "dev-docs-images",
  apply: "serve",
  transformIndexHtml: (html) =>
    html.replaceAll('src="../docs/images/', `src="/@fs${fileURLToPath(new URL("../docs/images/", import.meta.url))}`),
};

export default defineConfig({
  base: "./",
  // 「輸出影片」按鈕呼叫的本機端點（開發與預覽伺服器都有）
  plugins: [exportApi(), devDocsImages],
  // 開發模式可以讀 repo 的 data/（本機測試資料，git 忽略，正式建置不含）與首頁用的截圖
  server: { port: 5173, fs: { allow: [".", "../data", "../docs/images"] } },
});
