# 永山工程 App

| 檔案 | 用途 |
|---|---|
| `index.html` | 畫面與所有功能 |
| `sync.js` | 多裝置合併的核心規則（純函式） |
| `shim.js` | 登入、資料庫、檔案、雲端程式的連線 |
| `vendor/` | 固定版本的外部函式庫 |
| `supabase/functions/` | 雲端程式（`photo` 在 Supabase 上的名稱是 `clever-task`） |

- 網頁：推到 `main` 就會發佈。改了 `sync.js` 或 `shim.js`，要把 `index.html` 裡的 `?v=` 加 1。
- 雲端程式：推上 GitHub 不會自動更新，要到 Supabase 後台另外部署。
- 測試：`node --test tests/*.test.js`
