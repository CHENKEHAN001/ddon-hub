/**
 * Automated quality checks for the web build (`dist/site/index.html`) and Worker.
 *
 * Run with: node build/web-check.js
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const INDEX_HTML = path.join(ROOT, 'dist', 'site', 'index.html')
const WORKER_FILE = path.join(ROOT, 'worker', 'index.js')

function assert(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg)
}

function main() {
  assert(fs.existsSync(INDEX_HTML), 'dist/site/index.html does not exist; run npm run build first')
  const html = fs.readFileSync(INDEX_HTML, 'utf8')

  // 1. Parse all inline scripts
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert(scripts.length >= 2, `expected >= 2 script tags, got ${scripts.length}`)
  const boot = JSON.parse(scripts[0])
  new vm.Script(scripts[1], { filename: 'site-inline.js' })
  console.log('  ok  inline boot JSON & client script parse cleanly')

  // 2. Verify all 3 servers present and non-empty
  const codex = boot.codex
  assert(codex && codex.servers, 'boot.codex.servers missing')
  for (const sk of ['revival', 'rising', 'legacy']) {
    const s = codex.servers[sk]
    assert(s, `missing server: ${sk}`)
    assert(s.stats && s.stats.monsters >= 100 && s.stats.spots >= 1000, `server ${sk} stats too small`)
  }
  assert(codex.servers.revival.variants && Object.keys(codex.servers.revival.variants).length === 4, 'revival should have 4 variants')
  assert(codex.servers.rising.variants && Object.keys(codex.servers.rising.variants).length === 2, 'rising should have 2 variants')
  assert(String(codex.servers.rising.source || '').includes('Normal%20Channels/EnemySpawn.json') &&
         !String(codex.servers.rising.source || '').includes('Normal%20Channels/Normal%20Channels'),
         'rising source URL still has duplicate Normal%20Channels')
  assert(String(codex.servers.legacy.source || '').includes('legacyddon.com/api/enemyspawn'),
         'legacy should use live legacyddon.com/api/enemyspawn')
  console.log('  ok  all 3 servers present with live source URLs & variant coverage')

  // 3. Verify Schema v2 per-server item sources isolation
  const isrc = codex.itemSources
  assert(isrc && isrc.schemaVersion === 2 && isrc.servers, 'itemSources must be Schema v2 with per-server buckets')
  for (const sk of ['revival', 'rising', 'legacy']) {
    const bucket = isrc.servers[sk]
    assert(bucket && bucket.items && Object.keys(bucket.items).length > 1000, `itemSources.${sk} missing or too small`)
    assert(bucket.stats.drop > 100 && bucket.stats.gather > 100 && bucket.stats.shop > 100 && bucket.stats.exchange > 100,
           `itemSources.${sk} missing source kinds: ${JSON.stringify(bucket.stats)}`)
  }
  // Cross-check Healing Potion (34) shop prices differ between Rising and Legacy (proves real per-server data)
  const ris34 = (isrc.servers.rising.items['34'] || []).find((e) => e.k === 'shop' && e.id === 42)
  const leg34 = (isrc.servers.legacy.items['34'] || []).find((e) => e.k === 'shop' && e.id === 42)
  assert(ris34 && leg34 && ris34.p !== leg34.p, 'expected Rising and Legacy shop #42 item 34 prices to differ')
  console.log(`  ok  per-server itemSources isolated (e.g. item 34 shop#42: Rising=${ris34.p} vs Legacy=${leg34.p})`)

  // 4. Verify charMap, craft, coords
  assert(codex.charMap && Object.keys(codex.charMap).length > 100, 'charMap missing or too small')
  assert(codex.craft && codex.craft.craft.length > 1000 && Object.keys(codex.craft.starOf).length > 5000, 'craft data incomplete')
  assert(codex.coords && Object.keys(codex.coords.coords || {}).length >= 180, 'coords data incomplete')
  console.log(`  ok  charMap (${Object.keys(codex.charMap).length}), craft (${codex.craft.craft.length}), coords (${Object.keys(codex.coords.coords).length})`)

  // 5. Verify worker endpoints & no leaked local absolute paths
  const workerCode = fs.readFileSync(WORKER_FILE, 'utf8')
  for (const ep of ['/api/revival', '/api/legacy', '/api/rising', '/api/news']) {
    assert(workerCode.includes(ep), `worker/index.js missing endpoint ${ep}`)
  }
  const filesToScan = [
    path.join(ROOT, 'scripts', 'sync-data.mjs'),
    path.join(ROOT, 'scripts', 'lib', 'sources.mjs'),
    path.join(ROOT, 'build', 'web-page.js'),
    path.join(ROOT, 'build', 'make-web.js'),
    WORKER_FILE,
  ]
  for (const f of filesToScan) {
    const text = fs.readFileSync(f, 'utf8')
    assert(!/C:\\Users\\|\.dsh\\plugins/i.test(text), `external machine path leaked in ${path.basename(f)}`)
  }
  console.log('  ok  worker endpoints present & zero machine-local path dependencies')
}

try {
  main()
} catch (error) {
  console.error(error && error.message ? error.message : error)
  process.exit(1)
}
