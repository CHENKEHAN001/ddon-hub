/**
 * Cloudflare Worker 边缘代理脚本：
 *   - GET /api/revival : 代理 DDON Revival 在线人数（绕过 CORS 限制，缓存 20s）
 *   - GET /api/legacy  : 代理 LegacyDDON 世界状态（GET only，缓存 20s）
 *   - GET /api/rising  : 代理 Dogma Rising 在线人数（缓存 20s）
 *   - GET /api/news    : 实时抓取 Revival 与 Legacy 官方公告（缓存 300s）
 *
 * 其余路径由静态资源 assets.directory 直接响应，不会进入此 Worker。
 */

const REVIVAL_STATUS_URL = 'https://api.ddon.org/api/channel-status'
const LEGACY_STATUS_URL = 'https://legacyddon.com/rpc/status'
const RISING_STATUS_URL = 'https://dogmarising.netlify.app/.netlify/functions/status'

const NEWS_SOURCES = [
  { id: 'revival', label: 'DDON Revival', url: 'https://live.ddon.org/' },
  { id: 'legacy', label: 'LegacyDDON', url: 'https://legacyddon.com/' },
]

const STATUS_CACHE_SECONDS = 20
const NEWS_CACHE_SECONDS = 300
const UA = 'Mozilla/5.0 (compatible; ddon-hub-worker/2.0)'

function jsonResponse(body, status, maxAge) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${maxAge}`,
    },
  })
}

function textOf(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeDate(label) {
  const raw = textOf(label)
  const iso = /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(raw)
  if (iso !== null) {
    return `${iso[1]}-${String(iso[2]).padStart(2, '0')}-${String(iso[3]).padStart(2, '0')}`
  }
  const dmy = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw)
  if (dmy !== null) {
    return `${dmy[3]}-${String(dmy[2]).padStart(2, '0')}-${String(dmy[1]).padStart(2, '0')}`
  }
  const months = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ]
  const en = /([A-Z][a-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(raw)
  if (en !== null) {
    const month = months.indexOf(en[1].toLowerCase())
    if (month >= 0) {
      return `${en[3]}-${String(month + 1).padStart(2, '0')}-${String(en[2]).padStart(2, '0')}`
    }
  }
  return ''
}

function parseNews(html, base, source) {
  const byUrl = new Map()
  const structured = new Set()
  const add = (raw) => {
    let url
    try {
      url = new URL(raw.href, base).toString()
    } catch {
      return
    }
    const previous = byUrl.get(url)
    if (previous === undefined || previous.title.length < raw.title.length) {
      byUrl.set(url, {
        source: source.id,
        sourceLabel: source.label,
        date: raw.date,
        title: raw.title,
        summary: raw.summary,
        url,
      })
    }
  }

  const card = /<a\b[^>]*class\s*=\s*["'][^"']*news-clipping[^"']*["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  const cardHrefFirst = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*class\s*=\s*["'][^"']*news-clipping[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi
  const scanCards = (pattern) => {
    let match
    while ((match = pattern.exec(html)) !== null) {
      const href = match[1]
      const body = match[2]
      const time = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/i.exec(body)
      const headline = /<h3\b[^>]*class\s*=\s*["'][^"']*news-headline[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i.exec(body)
      const summary = /<p\b[^>]*class\s*=\s*["'][^"']*news-body[^"']*["'][^>]*>([\s\S]*?)<\/p>/i.exec(body)
      const date = time !== null ? normalizeDate(time[1]) : normalizeDate(textOf(body))
      const title = headline !== null ? textOf(headline[1]) : ''
      try {
        structured.add(new URL(href, base).toString())
      } catch {
        continue
      }
      if (date === '' || title === '') continue
      add({ href, date, title, summary: summary === null ? '' : textOf(summary[1]) })
    }
  }
  scanCards(card)
  scanCards(cardHrefFirst)

  const anchor = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match
  while ((match = anchor.exec(html)) !== null) {
    const href = match[1].trim()
    if (href.startsWith('#')) continue
    if (!/\/news\/|[?&]news=/i.test(href)) continue
    let resolved
    try {
      resolved = new URL(href, base).toString()
    } catch {
      continue
    }
    if (structured.has(resolved)) continue
    const raw = textOf(match[2])
    const dateMatch = /(\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|[A-Z][a-z]+\s+\d{1,2},\s*\d{4})/.exec(raw)
    const date = normalizeDate(dateMatch === null ? '' : dateMatch[1])
    if (date === '') continue
    let title = raw.replace(textOf(dateMatch[1]), ' ').replace(/\s+/g, ' ').trim()
    if (title === '' || title.length > 220) continue
    const doubled = /^(.{8,}?)\s*\1$/.exec(title)
    if (doubled !== null) title = doubled[1].trim()
    add({ href, date, title, summary: doubled === null ? title : '' })
  }

  return [...byUrl.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

async function handleRevival() {
  try {
    const res = await fetch(REVIVAL_STATUS_URL, {
      headers: { accept: 'application/json', 'user-agent': UA },
      cf: { cacheTtl: STATUS_CACHE_SECONDS, cacheEverything: true },
    })
    if (!res.ok) return jsonResponse({ ok: false, error: `上游返回 HTTP ${res.status}` }, 502, STATUS_CACHE_SECONDS)
    const payload = await res.json()
    if (!Array.isArray(payload)) return jsonResponse({ ok: false, error: '上游返回的不是数组' }, 502, STATUS_CACHE_SECONDS)
    const channels = payload
      .map((row) => ({
        channel: Number.parseInt(String(row?.server_id ?? ''), 10),
        players: Number.parseInt(String(row?.players ?? ''), 10),
      }))
      .filter((row) => Number.isFinite(row.channel) && Number.isFinite(row.players) && row.players >= 0)
    if (channels.length === 0) return jsonResponse({ ok: false, error: '上游没有可用频道' }, 502, STATUS_CACHE_SECONDS)
    const online = channels.reduce((sum, row) => sum + row.players, 0)
    return jsonResponse({ ok: true, online, channels, fetchedAt: new Date().toISOString() }, 200, STATUS_CACHE_SECONDS)
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err?.message || err) }, 502, STATUS_CACHE_SECONDS)
  }
}

async function handleLegacy() {
  try {
    const res = await fetch(LEGACY_STATUS_URL, {
      headers: { accept: 'application/json', 'user-agent': UA },
      cf: { cacheTtl: STATUS_CACHE_SECONDS, cacheEverything: true },
    })
    if (!res.ok) return jsonResponse({ ok: false, error: `上游返回 HTTP ${res.status}` }, 502, STATUS_CACHE_SECONDS)
    const payload = await res.json()
    if (!Array.isArray(payload)) return jsonResponse({ ok: false, error: '上游返回的不是数组' }, 502, STATUS_CACHE_SECONDS)
    const worlds = payload
      .map((row) => ({
        id: Number.parseInt(String(row?.Id ?? ''), 10),
        name: typeof row?.Name === 'string' ? row.Name : 'World',
        brief: typeof row?.Brief === 'string' ? row.Brief.trim() : '',
        players: Number.parseInt(String(row?.LoginNum ?? ''), 10),
        capacity: Number.parseInt(String(row?.MaxLoginNum ?? ''), 10),
        traffic: typeof row?.TrafficName === 'string' ? row.TrafficName.trim() : '',
        address: typeof row?.Addr === 'string' ? row.Addr : '',
        port: Number.parseInt(String(row?.Port ?? ''), 10) || 0,
      }))
      .filter((row) => Number.isFinite(row.players) && row.players >= 0)
    if (worlds.length === 0) return jsonResponse({ ok: false, error: '上游没有可用世界' }, 502, STATUS_CACHE_SECONDS)
    const online = worlds.reduce((sum, row) => sum + row.players, 0)
    const capacity = worlds.reduce((sum, row) => sum + (Number.isFinite(row.capacity) ? row.capacity : 0), 0)
    return jsonResponse({ ok: true, online, capacity, worlds, fetchedAt: new Date().toISOString() }, 200, STATUS_CACHE_SECONDS)
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err?.message || err) }, 502, STATUS_CACHE_SECONDS)
  }
}

async function handleRising() {
  try {
    const res = await fetch(RISING_STATUS_URL, {
      headers: { accept: 'application/json', 'user-agent': UA },
      cf: { cacheTtl: STATUS_CACHE_SECONDS, cacheEverything: true },
    })
    if (!res.ok) return jsonResponse({ ok: false, error: `上游返回 HTTP ${res.status}` }, 502, STATUS_CACHE_SECONDS)
    const payload = await res.json()
    const rawOnline = payload?.online
    const hasOnline = typeof rawOnline === 'number' || (typeof rawOnline === 'string' && rawOnline.trim() !== '')
    const online = hasOnline ? Number(rawOnline) : Number.NaN
    if (!Number.isFinite(online) || online < 0) {
      return jsonResponse({ ok: false, error: '上游返回缺少有效 online 字段' }, 502, STATUS_CACHE_SECONDS)
    }
    return jsonResponse(
      { ok: true, online, updated: payload?.updated || '', fetchedAt: new Date().toISOString() },
      200,
      STATUS_CACHE_SECONDS,
    )
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err?.message || err) }, 502, STATUS_CACHE_SECONDS)
  }
}

async function handleNews() {
  const results = await Promise.all(
    NEWS_SOURCES.map(async (source) => {
      try {
        const res = await fetch(source.url, {
          headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': UA },
          cf: { cacheTtl: NEWS_CACHE_SECONDS, cacheEverything: true },
        })
        if (!res.ok) return { entries: [], error: `${source.label}: HTTP ${res.status}` }
        const html = await res.text()
        return { entries: parseNews(html, source.url, source), error: null }
      } catch (err) {
        return { entries: [], error: `${source.label}: ${String(err?.message || err)}` }
      }
    }),
  )

  const entries = []
  const errors = []
  for (const row of results) {
    for (const e of row.entries) entries.push(e)
    if (row.error) errors.push(row.error)
  }
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)))

  return jsonResponse(
    { ok: true, fetchedAt: new Date().toISOString(), entries: entries.slice(0, 12), errors },
    200,
    NEWS_CACHE_SECONDS,
  )
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/api/revival') return handleRevival()
    if (url.pathname === '/api/legacy') return handleLegacy()
    if (url.pathname === '/api/rising') return handleRising()
    if (url.pathname === '/api/news') return handleNews()
    return new Response('not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  },
}
