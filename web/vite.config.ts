import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // 開發模式可以讀 repo 的 data/（本機測試資料，git 忽略），正式建置不含
  server: { port: 5173, fs: { allow: [".", "../data"] } },
});
