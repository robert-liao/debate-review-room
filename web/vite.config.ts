import { defineConfig } from "vite";
import { exportApi } from "./server/exportApi.ts";

export default defineConfig({
  base: "./",
  // 「輸出影片」按鈕呼叫的本機端點（開發與預覽伺服器都有）
  plugins: [exportApi()],
  // 開發模式可以讀 repo 的 data/（本機測試資料，git 忽略），正式建置不含
  server: { port: 5173, fs: { allow: [".", "../data"] } },
});
