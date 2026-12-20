# 台灣即時航班時刻與航線追蹤網站（Taiwan Flight Tracker）

以台灣地圖為核心，標示 **桃園國際機場 (TPE)** 與 **高雄小港機場 (KHH)**，點擊機場即可展開未來 2 小時的出發／抵達登機證清單，並支援航線曲線動畫與 OpenSky 即時高度、速度與已飛行軌跡追蹤。

## 主要功能

- **雙模式航線視覺化**：未起飛或未追蹤航班顯示貝茲曲線與小飛機動畫；成功配對 OpenSky 即時雷達訊號時，自動切換為綠色已飛行軌跡與即時遙測面板（高度、速度、航向、垂直速率）。
- **擬真紙質登機證**：依航空公司套用主題色帶、倒數時間提醒、航廈登機門與本機機型實景底圖（8 種常見客機）。
- **搜尋與過濾**：支援航空公司下拉篩選、航班／機場／城市關鍵字即時搜尋，以及「僅顯示有提供機型」過濾共掛班號。
- **自動補齊機場與離線保底**：遇未收錄航點自動從 OpenFlights 補齊座標；若無 TDX 金鑰或遇限流斷線，自動切換為 `data/flights.json` 本地時刻表。
- **安全性設計**：由 Python 後端代理外部 API 保護金鑰，靜態檔案白名單封鎖 `.env`、`.py`、`data/tdx_cache.json` 與隱藏檔（回傳 `403`），前端外部欄位皆經 `escapeHTML()` 跳脫。

## 本機啟動方式

本專案僅使用 Python 3 內建標準函式庫，無需額外安裝套件。

```bash
# （選填）複製設定範本並填入 TDX API 金鑰
cp .env.example .env

# 啟動伺服器
python server.py
```

開啟瀏覽器前往 `http://localhost:8080`。

## 部署至 Render（產生公開展示連結）

1. 將專案推送至 GitHub（`.gitignore` 已自動排除 `.env` 與快取檔）。
2. 前往 [Render](https://render.com/) 建立 **New → Web Service**（或使用 **Blueprint** 自動讀取 `render.yaml`）。
3. 填入環境變數：
   - `TDX_CLIENT_ID`
   - `TDX_CLIENT_SECRET`
4. `Start Command` 設為 `python3 server.py`（`server.py` 偵測到 `RENDER` 環境變數時會自動綁定 `0.0.0.0:$PORT` 並使用台灣時區 `UTC+8`）。
