# ddon-hub 项目共享记忆（Antigravity ↔ Codex）

> 最后同步：2026-12-05（commit `67534dd` 之后）

## 项目定位与当前形态
- **仓库**：`CHENKEHAN001/ddon-hub`（本地 `E:\gemini\ddon-hub`）
- **线上地址**：`https://ddon-hub.3605369480.workers.dev`
- **交付形态**：**仅保留 Cloudflare Workers 网页版**（用户已明确决定删除电脑版 exe 与手机离线单文件 HTML，切勿重新引入 `esbuild` / `postject` / `rcedit` 或多端分叉页面）。
- **零外部依赖**：纯 Node.js 20+ 运行，无第三方 npm 依赖。

## 关键目录与入口
- `scripts/sync-data.mjs` + `scripts/lib/sources.mjs`：自包含三服实时数据同步管线（默认每次直连拉最新，绝不使用永久 `%TEMP%` 缓存；支持 `--cache-dir` 仅限本地调试）。
- `data/zh-dict.json`：从本机 `gmd.csv` 提炼的 566 KB 精简中文字典（`enemy`, `spot`, `stage`, `item`, `npc` + 365 个繁转简 `charMap`），彻底摆脱 `~/Downloads/gmd.csv` 与 `~/.dsh/plugins/` 外部依赖。
- `build/web-page.js` + `build/make-web.js`：生成 `dist/site/{index.html, robots.txt, _headers}`。
- `build/backtick-check.js` + `build/web-check.js`：反引号检查 + 三服数据隔离/结构完整性/零本机路径泄漏校验。
- `worker/index.js`：Cloudflare Worker 边缘代理（`/api/revival`、`/api/legacy`、`/api/rising`、`/api/news`）。
- `.github/workflows/sync-servers.yml`：每日 UTC 04:00（北京时间 12:00）+ 手动触发自动运行 `npm run update`，仅在数据有变更且校验全过时自动 `git pull --rebase` 并提交推送（触发 Cloudflare Workers Builds 自动部署）。

## 三服真实数据源矩阵（已实测可用）
1. **DDON Revival** (`https://live.ddon.org/datas/`):
   - 4 个玩法变体：`EnemySpawn.json`（普通）、`EnemySpawnBR.json`（Boss Rush）、`EnemySpawnCollab.json`（联动）、`EnemySpawnCustom.json`（自定义）
   - 独立表：`GatheringItem.csv`（表头带 `#` 需剥离）、`Shop.json`、`SpecialShops.json`、`shops_function.json`、`CraftingRecipes.json`、`CraftingRecipesGradeUp.json`
   - 实时状态：`https://api.ddon.org/api/channel-status`（存在 CORS 限制，必须走 Worker `/api/revival`）
2. **DDO Rising** (`https://raw.githubusercontent.com/edelarrow/map-spawns/refs/heads/main/`):
   - 2 个频道变体：`Normal%20Channels/` 与 `Channel%204/`，**各自均有独立的** `EnemySpawn.json`、`GatheringItem.csv`、`Shop.json`、`SpecialShops.json`！
   - 实时状态：`https://dogmarising.netlify.app/.netlify/functions/status`（走 Worker `/api/rising`）
   - 公告：`discord-live-news` 是第三方 WidgetBot 嵌入，无静态 HTML 流，公告栏提供直达卡片。
3. **LegacyDDON** (`https://legacyddon.com/api/`):
   - 真实线上接口：`enemyspawn`、`gathering`（JSON `byStage`）、`shops`、`specialshops`（切勿退回旧 Arrowgene 开源仓库表！）。
   - 实时状态：`https://legacyddon.com/rpc/status`（**仅支持 GET，发 HEAD 会返回 404**，走 Worker `/api/legacy`）。
4. **合成与强化**：目前仅 Revival 公开，前端由 `craft.json` 动态合并到三服物品来源中，在 Rising / Legacy 视图下明确标注 `［Revival 参考］`。

## 已踩过的关键坑（严禁回归）
1. **Rising URL 禁止重复拼接 `Normal%20Channels/`**（老脚本曾拼成 `Normal%20Channels/Normal%20Channels/` 导致 404）。
2. **地点译名**：必须 `spot_name` 优先、`stage_list` 兜底，并保留 5 个开发期房间正式译名覆写（200/201/202/203/307）。
3. **商店归属**：`shops_function.json` 的外层 key 不是地点，商店标识以 NPC 名为准（`npc_id.json` -> `npc_names.csv` -> `zh-dict.npc`）。
4. **前端三服隔离**：`item-sources.json` 是 Schema v2（`servers.{revival,rising,legacy}`），`codexData()` 必须同时返回 `craft`（否则星级物品名丢失）和当前服务器的 `itemSources`。
5. **前端细节**：`web-page.js` 内联 `JS` 模板中**禁止出现任何反引号**（含注释）；掉率 `<=1` 为比例乘 100、`>1` 为百分数上限 100%；无怪地点不显示 `Lv0` 显示 `—`；选「全部频道」时需合并所有变体并准确统计 `monsters`/`locations`。
6. **Worker 严禁空数据误报 0 人**：`handleLegacy` 必须检查 `worlds.length === 0`，`handleRising` 必须防止 `Number(null) === 0` 误判。

## 常用验收命令
```powershell
npm run update   # 拉取三服最新数据 + 公告 -> 构建 dist/site -> 全量校验
npm run check    # 仅运行反引号 + 数据隔离与完整性校验
```
