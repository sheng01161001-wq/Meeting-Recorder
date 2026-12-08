# 會議錄音記錄（meeting-recorder）

手機 PWA，純前端，GitHub Pages：`sheng01161001-wq/Meeting-Recorder`。說明見 README.md。

- 流程：MediaRecorder 錄音（每 5 秒片段存 IndexedDB `chunks`，可救回）→ Gemini File API 上傳 → `generateContent` 轉逐字稿（`[分:秒] 名字：內容`，被截斷會自動接著轉）→ 再用逐字稿出會議記錄 JSON → `renderReport` 排成 HTML。
- 型號自動挑最新的 `gemini-X-flash`（存在 localStorage `mr_model`）。金鑰每個使用者自己填，存 localStorage。
- Word 用 CDN 的 docx@9.5.1（按 Word 才載入）；PDF 用瀏覽器列印另存。
- **改版**：`app.js` 的 `VERSION`、index.html 的 `app.js?v=`、`sw.js` 的 `CACHE` 和 FILES 裡的 `?v=` 一起改。
- 本機預覽：launch.json 的 `meeting`（埠 8790）。

## 進度
- 2026-12-08 v1 上線；v2 自動帶入同網站 SONOVIA 存的金鑰（localStorage `mv.gkey`），也可從照片分類 `設定.json` 帶入。還沒用真金鑰、真手機測過。
