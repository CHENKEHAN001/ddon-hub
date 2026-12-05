# DDON 资料站（网页版）

整合 DDON（龙之信条 Online）三大私服的实时在线状态、官方公告、怪物图鉴、物品来源、地图坐标、合成强化与职业技能表，部署于 Cloudflare Workers。

线上地址：**https://ddon-hub.3605369480.workers.dev**

## 三服独立数据源

| 服务器 | 怪物生成与掉落 | 采集 / 商店 / 特殊兑换 | 实时状态与公告 |
|---|---|---|---|
| **DDON Revival** | `live.ddon.org/datas/EnemySpawn{,BR,Collab,Custom}.json`（4 玩法变体） | `live.ddon.org/datas/` 独立表 | Worker `/api/revival`、`/api/news` |
| **DDO Rising** | `edelarrow/map-spawns`（`Normal Channels` & `Channel 4`） | 两个频道各自的 `GatheringItem.csv` / `Shop.json` / `SpecialShops.json` | Worker `/api/rising` + Discord Live News 入口 |
| **LegacyDDON** | `legacyddon.com/api/enemyspawn` | `legacyddon.com/api/{gathering,shops,specialshops}` | Worker `/api/legacy`、`/api/news` |

* **合成与强化**：来自 Revival 官方数据（`CraftingRecipes` / `CraftingRecipesGradeUp`）；在 Rising / Legacy 视图下会明确标注为 `Revival 参考`。
* **地图坐标**：来自 `edelarrow/ddo-map-viewer-normal-channels`，含入口、地标、采集均值与游戏实测核对点。
* **中文字典**：精简内嵌于 `data/zh-dict.json`（无需本机 `gmd.csv` 或外部插件即可独立构建）。

## 本地一键更新与校验

纯 Node.js（20+）零第三方依赖：

```bash
npm run update       # 拉取三服最新数据 + 公告 -> 构建 dist/site -> 跑全量校验
```

也可以分步执行：

```bash
npm run sync:data    # 拉取三服数据到 src/servers/*.json
npm run sync:news    # 抓取官方公告快照到 src/news.js
npm run build        # 构建 dist/site/（index.html, robots.txt, _headers）
npm run check        # 反引号检查 + 数据隔离与结构完整性校验
```

## 自动同步与部署

* **GitHub Actions**：`.github/workflows/sync-servers.yml` 每天 UTC 04:00（北京时间 12:00）自动运行 `npm run update`，也可在 GitHub Actions 页面手动触发。仅当数据有变化且全部校验通过时才会自动提交。
* **Cloudflare Workers Builds**：仓库根目录 `wrangler.jsonc` 指向 `./dist/site` 与 `worker/index.js`（代理 `/api/revival`、`/api/legacy`、`/api/rising`、`/api/news`）。提交推送后由 Cloudflare 自动发布（Build command 留空，Deploy command 为 `npx wrangler deploy`）。

## 版权与声明

非官方粉丝资料站，与 Capcom 及任何私服运营方无关。技能表版权归 DDON-DPS研究所 Wiki* 作者，译名版权归原汉化组。仅供学习交流，请勿用于商业用途。
