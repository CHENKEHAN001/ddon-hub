/**
 * Build step: the deployable website.
 *
 * Same page as the phone build, with three differences that only matter once it
 * lives on a public origin:
 *
 *   1. It is `index.html` in a folder ready to deploy, not a file to carry around.
 *   2. `robots.txt` allows general indexing and blocks selected AI-training bots;
 *      `_headers` sets the referrer policy.
 *   3. The site is served at a URL, but its skill, codex, and news snapshots only
 *      change when the author rebuilds and deploys them.
 *
 * The hosted page requests Revival through the same-origin `/api/revival` route.
 * The repository's Worker serves that route; a static-only host does not.
 *
 * Run with: node build/make-web.js
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const { buildPage, checkPage } = require('./make-offline.js')
const manifest = require(path.join(__dirname, '..', 'src', 'manifest.js'))

const ROOT = path.join(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'dist', 'site')

/**
 * 爬虫策略：欢迎收录，只挡 AI 训练爬虫。
 *
 * 这份 `robots.txt` 会和 Cloudflare 的「AI Crawl Control」托管段落合并下发——
 * 实测线上是 Cloudflare 那段在前、这段在后。两段的意图必须一致，否则同一个
 * `User-agent: *` 出现两条相反规则，行为不确定。
 *
 * 曾经这里写的是 `Disallow: /`（整站不收录），理由是"技能表是别人的、译名是汉化组的，
 * 不该被索引"。用户否掉了这个判断，并且是对的：**这些原始资料本来就是公开的**——
 * DDON-DPS研究所 wiki 是公开站点，汉化包的译名也早已在流传。把公开内容私有化没有根据，
 * 而整合与翻译恰恰是应该被检索到的。
 *
 * 所以现在的立场是：搜索引擎随便收，AI 训练爬虫拒绝（`ai-train=no`，与 Cloudflare 的
 * 默认策略同向，那一段还会顺手挡掉 Amazonbot / Bytespider / ClaudeBot 等）。
 */
const ROBOTS = `# 欢迎搜索引擎收录：本站只是把公开资料整合成一个便于查阅的界面。
# 技能表来自 DDON-DPS研究所 Wiki*（公开站点），译名来自流传中的汉化包。
User-agent: *
Allow: /

# 唯一拒绝的是拿内容去训练模型的爬虫。
# 说明：Cloudflare 的 AI Crawl Control 会在本文件前面追加一段托管内容，
# 同样声明 ai-train=no，两者一致。
User-agent: GPTBot
Disallow: /

User-agent: CCBot
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: Bytespider
Disallow: /

User-agent: ClaudeBot
Disallow: /
`

/**
 * 自定义响应头。
 *
 * 曾经这里下发 `X-Robots-Tag: noindex, nofollow, noarchive`，用来强制不收录。
 * 那个策略已按用户要求推翻（理由见上面 ROBOTS 的注释），所以这一条去掉了——
 * 留着它会和 `Allow: /` 直接矛盾，而且响应头优先级高于 robots.txt。
 *
 * `Referrer-Policy` 保留：它只影响跳转到第三方站点时带不带来源页地址，
 * 与收录无关，属于纯粹的隐私最小化。
 */
const HEADERS = `/*
  Referrer-Policy: no-referrer
`

/** Deployment guide emitted beside the three static assets. */
const README = "# DDON 资料站 · 网站版\n\n这个目录包含三个网站资源文件和这份说明：\n\n- `index.html` —— 页面、样式、技能数据、图鉴和公告快照\n- `robots.txt` —— 允许搜索引擎访问，并拒绝指定的 AI 训练爬虫\n- `_headers` —— 对支持该格式的主机下发 `Referrer-Policy`\n\n## 推荐部署：Cloudflare Workers\n\n根目录的 `wrangler.jsonc` 将静态资源指向 `dist/site`，并使用 `worker/index.js` 提供 `/api/revival` 代理。\n\n从仓库根目录运行 `npm install`，然后运行 `npx wrangler deploy`。如果修改了页面源码或公告快照，先运行 `node build/make-web.js` 重新生成网站文件，再部署。\n\n## 纯静态托管\n\n也可以把 `index.html`、`robots.txt` 和 `_headers` 部署到静态主机。LegacyDDON 和 Dogma Rising 由浏览器直连读取；DDON Revival 需要 `/api/revival` Worker 路由，纯静态托管没有该路由时会显示取数失败。部分主机不识别 `_headers`，此时它只是不应用该文件里的响应头。\n\n## 数据更新时间\n\n- 技能表和图鉴是内嵌快照；技能表抓取日期显示在页面顶部。重新烘焙技能数据需要本机的 DSH 插件和 ddon-arc 管线。\n- 公告是构建快照，抓取时间显示在公告卡片中。运行 `node build/fetch-news.js` 更新快照，再运行 `node build/make-web.js` 生成网站文件。\n- 在线人数在页面运行时读取；Revival 经 Worker 代理，另外两台由浏览器读取。\n\n每个人的备注改动只保存在各自浏览器里，不会上传。\n\n## 出处\n\n技能数据来自 DDON-DPS研究所 Wiki* 作者整理，中文译名来自私服汉化包索引。`robots.txt` 的爬虫规则不改变原始资料的版权或再分发许可。\n"

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const html = buildPage({ hosted: true })
  const boot = checkPage(html, 'web')

  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, 'robots.txt'), ROBOTS, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, '_headers'), HEADERS, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, '部署说明.md'), README, 'utf8')

  const kb = (Buffer.byteLength(html) / 1024).toFixed(0)
  console.log(`  index.html  ${kb} KB   (技能表 ${manifest.capturedAt})`)
  console.log(`  robots.txt / _headers / 部署说明.md`)
  console.log(`  jobs ${boot.jobs.length}, links ${Object.keys(boot.links).length}, hosted=${boot.hosted}`)
  console.log('  -> ' + OUT_DIR)
}

try {
  main()
} catch (error) {
  console.error('make-web failed:', error && error.stack ? error.stack : error)
  process.exit(1)
}
