/**
 * Build step: generate the deployable Cloudflare Workers static site in `dist/site/`.
 *
 * Run with: node build/make-web.js
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const { buildPage, checkPage } = require('./web-page.js')
const manifest = require(path.join(__dirname, '..', 'src', 'manifest.js'))

const ROOT = path.join(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'dist', 'site')

const ROBOTS = `# 欢迎搜索引擎收录：本站只是把公开资料整合成一个便于查阅的界面。
User-agent: *
Allow: /

# 拒绝 AI 训练爬虫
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

const HEADERS = `/*
  Referrer-Policy: no-referrer
`

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const html = buildPage()
  const boot = checkPage(html, 'web')

  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, 'robots.txt'), ROBOTS, 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, '_headers'), HEADERS, 'utf8')

  const kb = (Buffer.byteLength(html) / 1024).toFixed(0)
  const serverKeys = Object.keys(boot.codex.servers || {})
  console.log(`  index.html  ${kb} KB   (三服图鉴 ${boot.codex.capturedAt} / 技能表 ${manifest.capturedAt})`)
  console.log(`  robots.txt / _headers`)
  console.log(`  servers: ${serverKeys.join(', ')} | jobs: ${boot.jobs.length} | links: ${Object.keys(boot.links).length}`)
  console.log('  -> ' + OUT_DIR)
}

try {
  main()
} catch (error) {
  console.error('make-web failed:', error && error.stack ? error.stack : error)
  process.exit(1)
}
