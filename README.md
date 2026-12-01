# DDON 资料站

把 DDON（龙之信条 Online）三个私服的数据整合成一个能查阅的界面。同一份数据做成三种交付形态：

| 产物 | 形态 | 给谁用 |
|---|---|---|
| `dist\ddon-hub-portable.exe` | 单文件 Windows exe，约 89 MB；本地构建产物，不提交到 Git | 电脑上用，双击即开，不需要装任何东西 |
| `dist\DDON资料站-手机版.html` | 单个 HTML 文件；当前约 9.1 MiB，随数据快照变化 | 存进手机；技能、图鉴和公告快照可离线查，在线人数需要联网 |
| `dist\site\` | 静态网站资源（3 个部署文件） | 按根目录 wrangler.jsonc 部署；快照更新需要重新构建并部署 |

## 数据来源

| 内容 | 来源 | 更新方式 |
|---|---|---|
| 技能表（11 职业 / 307 行 / 275 张详表） | [DDON-DPS研究所 Wiki*](https://wikiwiki.jp/blacktea/) 作者整理 | 抓取后烘进产物，不自动更新 |
| 中文译名 | 私服汉化包的文本索引（`gmd.csv`） | 同上 |
| 在线人数 | `api.ddon.org`、`legacyddon.com/rpc/status`、`dogmarising.netlify.app/.netlify/functions/status` | 实时抓取 |
| 公告 | `live.ddon.org`、`legacyddon.com` 首页 | 电脑版运行时抓取并缓存 5 分钟；手机版和网站版构建时抓取，并显示抓取时间 |

**技能表是快照，不会自动刷新**。页面会标出抓取日期；需要核对最新数值时请打开原始 Wiki 检查。

**DDON Revival 的人数受 CORS 限制**：手机版的本地 HTML 没有服务端，无法读取。网站版通过同源的 `/api/revival` Worker 代理读取；只有部署了本项目 Worker 的网站才会显示这项数据。直接把 `dist/site` 当纯静态文件托管时没有代理，Revival 会显示取数失败。电脑版由本地服务端读取。

## 目录

```
src/          程序源码（三种形态共用）
  data.js          技能表快照（生成物，已提交）
  parsers.js       解析函数副本，与 DSH 插件逐字比对保持一致
  upstream.js      取数与缓存
  notes.js         备注覆盖的读写
  logger.js        日志、崩溃转储、诊断包
  zip.js           手写 ZIP 写入器（不依赖第三方库）
  page.js          桌面/网页版页面
build/        构建与检查脚本
  bake.js              把 wiki 快照烘进 src/data.js
  make-assets.js       图标转 base64 内嵌
  make-icon.py         生成透明底图标
  make-exe.js          打包 exe
  make-offline.js      生成手机版 HTML
  make-web.js          生成 dist/site
  sync-check.js        解析函数与插件是否同步
  selfcheck.js         自检数据、页面、路由和本地备注读写
  offline-check.js     上游全挂时的降级
  crash-check.js       崩溃报告是否落盘
  modes-check.js       手机版与网站版的差异
  offline-html-check.js 生成物内联脚本能否解析
  mobile-check.py      file:// 实测手机版交互
  site-check.py        HTTP 实测网站版
  render-check.py      CDP 截图与 DOM 计数
  e2e.js               对运行中的 exe 做编辑往返
  icon-check.js / verify-exe-icon.py / verify-icon-structure.py   图标相关
dist/         交付物
```

## 构建

```bash
# 数据（需要本机的 DSH 插件与 ddon-arc 管线，见「依赖」）
node build/bake.js

# 三种产物
python build/make-icon.py     # 图标（仅在换图标时需要）
node build/make-assets.js     # 图标内嵌
node build/make-offline.js    # 手机版 HTML
node build/make-web.js        # dist/site（上传用）
node build/make-exe.js        # exe（约 3 分钟）

# 检查
node build/selfcheck.js
node build/modes-check.js
python build/site-check.py
```

## 部署（Cloudflare Workers 静态资源）

线上地址：**https://ddon-hub.3605369480.workers.dev**

| 项 | 值 |
|---|---|
| 仓库 | `github.com/CHENKEHAN001/ddon-hub`（公开） |
| Cloudflare 侧 Build command | **留空** |
| Cloudflare 侧 Deploy command | `npx wrangler deploy`（默认） |
| 静态目录 | 由根目录的 `wrangler.jsonc` 指定为 `./dist/site` |

产物已经提交在仓库里，所以**不需要任何构建命令**。每次更新只需本地重新生成、`git commit`、`git push`，Cloudflare 自动发布，地址不变。

**注意这个流程不是老的 Pages 流程。** 新版 Workers Builds 的 Deploy command 是
`npx wrangler deploy`，它需要仓库里有 `wrangler.jsonc` 指定 `assets.directory`——
没有这个文件部署会失败。`_headers` 由 wrangler 当配置解析（因此它**不会**出现在
上传的资源列表里，这是正常的），实测线上 `x-robots-tag` 与 `referrer-policy` 都正确下发。

部署后验证：

```bash
node build/live-check.js                      # 默认查线上地址
node build/live-check.js https://别的地址      # 查指定地址
```

检查根路径、数据完整性、内联脚本可解析、响应头是否按 `_headers` 下发、
`robots.txt`、以及 LegacyDDON 和 Dogma Rising 两个浏览器直连接口。Revival 的 /api/revival Worker 路由不由这个脚本检查。

## 依赖（构建期，不是运行期）

- **Node 24**——打包 exe 用的是 SEA（单文件可执行），产出与构建机的架构绑定
- **Python 3 + Pillow**——只用于图标，不装也能构建其他产物
- **本机的 DSH 插件 `dsh-plugin-ddon-hub`**——`bake.js` 从它读技能表快照。**没有它就无法重新生成 `src/data.js`**，但仓库里已有提交好的版本，所以只克隆仓库仍能构建出 exe 和页面
- `esbuild`、`postject`、`rcedit` 是 npm 依赖，`npm install` 即可

## 版权

- 技能表来自 **DDON-DPS研究所 Wiki\*** 作者整理，版权归其所有
- 中文译名来自私服汉化包，版权归汉化组所有
- 本项目只是把这两份内容整合成一个便于查阅的界面

仓库和网站是公开的，但公开访问不代表原始资料获得了新的授权。`robots.txt` 允许一般搜索引擎访问，只拒绝列出的模型训练爬虫；这些规则不改变原资料的版权或再分发许可。

## 几个踩过的坑（改代码前值得看一眼）

1. **别在运行时引用项目外的路径。** 早期版本用绝对路径 `import` 本机 DSH 插件来复用解析函数，作者机上所有测试通过，收件人每个请求都报 `Cannot find module`。现在 `selfcheck.js` 会扫源码**和真正打进 exe 的 bundle**，发现外部依赖即失败。
2. **打包顺序：先写 PE 资源，再注入 SEA blob。** 反过来 rcedit 在注入过的 exe 上永不收敛（实测 13 分钟、800 秒 CPU 仍未结束）。
3. **内联脚本里不能出现反引号。** 页面脚本放在 `String.raw\`...\`` 里，正文或注释里一个反引号就会提前闭合，生成出来的文件标记正常、脚本全废。`make-offline.js` 会在写盘前解析一遍。
4. **排序按钮不能复用职业标签的类名。** 点击处理先判 `.job`，而排序按钮当时也带这个类，于是点排序被"切职业"分支接走——表现为"点一次就不灵了"。
