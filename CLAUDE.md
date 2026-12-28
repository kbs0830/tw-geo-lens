# CLAUDE.md
## 專案目標：`tw-geo-lens`

打造 **零後端伺服器的台灣雲端原生空間資料分析台**（PMTiles ＋ Hilbert 排序 GeoParquet ＋ WebGPU 渲染）。

### 資料與架構紅線
- 僅收錄具備**明確政府開放資料授權（OGDL / CC BY）**之台灣公開空間資料，所有轉換腳本須 100% 可重現且附來源網址、日期與 SHA-256 校驗；**嚴禁把上百 MB 原始檔直接 commit 進 git**（git 僅保留程式碼、schema 與小型測試 fixture）。
- Phase 0 須實測空間查詢（如 500m 半徑框選）實際下載的 HTTP Range 位元組數與延遲，確認不需把整份檔案抓下來即可完成查詢。

## 開發原則（必守）

1. **公開倉庫零個資紅線**：本倉庫為公開開源專案，嚴禁提交任何本機電腦路徑、個人真實姓名、私人 Email、內網 IP、API 金鑰或未授權商業資料。
2. **證據優先與 Phase 0 閘門**：每項演算法、物理或資料集實作皆須先通過對應 Issue 的 Phase 0 可行性與精準度檢核；若實證未達門檻，誠實記錄數據並縮減或止損，絕不捏造參數或硬湊結論。
3. **2027 工程基準**：
   - Rust 一律採用 **Edition 2024**，並配 `deny.toml`（`cargo-deny`）檢查授權與漏洞；
   - 前端與工具鏈採用 **Node 24 LTS**、嚴格 TypeScript、零 `unsafe-inline` 腳本之 CSP（含 Trusted Types 規劃）、`@view-transition`、`forced-colors: active` 與 WCAG 2.2 AA / 320px 無溢出；
   - GitHub Actions 一律使用 Node 24 版 Action、鎖定完整 **40 碼 commit SHA**、設定最小 `permissions` 與 `timeout-minutes`；
   - 公開互動頁提供中英雙語（`zh-TW` + `en`）與清楚的模型假設／限制揭露。
