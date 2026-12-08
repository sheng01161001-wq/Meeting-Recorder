# 會議錄音記錄

手機／電腦網頁 App：開會時錄音 → 自動轉成逐字稿（分辨誰在講話）→ 整理成會議記錄 → 匯出 Word、PDF、傳 LINE。

網址：https://sheng01161001-wq.github.io/Meeting-Recorder/

## 怎麼用
1. 用手機 Chrome（iPhone 用 Safari）打開網址，選「加到主畫面」就像 App 一樣。
2. 第一次按「⚙ 設定」貼上 Gemini 金鑰（免費，到 https://aistudio.google.com/apikey 建立，每個人用自己的）。
3. 選「工程會議」或「一般會議」→ 按「開始錄音」→ 開完按「結束」，等 2～5 分鐘就好。
4. 也可以按「用已經錄好的音檔」丟手機錄音 App 錄好的檔案（mp3、m4a、wav…）。
5. 會議記錄可以按「✏️ 修改」直接改字；逐字稿那頁可以把「發言人A」改成真名字。

## 注意
- 錄音、會議記錄只存在這支手機／這台電腦的瀏覽器裡，重要的請匯出 Word、下載錄音檔。
- 錄音時畫面會保持亮著；不要切到別的 App 或鎖螢幕（iPhone 一鎖螢幕就會停）。
- 錄音每 5 秒自動存一次，網頁當掉重開會問要不要救回來。
- 免費版 Gemini：錄音會傳到 Google 處理，處理完程式會刪掉雲端那份。

## 檔案
- `index.html`：畫面和樣式
- `app.js`：全部程式（錄音、Gemini、會議記錄排版、Word／PDF／LINE）
- `sw.js`：離線快取（改版要把 `CACHE` 版本 +1，`app.js` 的 `VERSION`、index.html 的 `app.js?v=` 也要一起改）
- `make_icon.py`：產生圖示
