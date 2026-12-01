/**
 * Build step: one self-contained HTML file for a phone.
 *
 * The exe needs a PC. This produces a single file that runs in a phone browser
 * with no server, no install and no network for the skill tables — everything is
 * inlined, exactly like the exe bakes its data in.
 *
 * What it can and cannot do is decided by the upstreams' CORS headers, measured:
 *
 *   LegacyDDON      ACAO: *                  -> fetchable from the page
 *   Dogma Rising    ACAO: *                  -> fetchable from the page
 *   DDON Revival    ACAO: https://live.ddon.org  -> blocked by the browser
 *
 * So Revival shows as "要用电脑版" instead of a wrong number. Skill data,
 * the codex, search, sorting, and note editing work offline; online counts still
 * need a network connection.
 *
 * Run with: node build/make-offline.js
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, 'dist', 'DDON资料站-手机版.html')

/* Reuse the desktop page's stylesheet so the two can't drift; the mobile overrides
   are appended below it. The desktop client script is not reused: that one renders
   for a mouse (hover tooltips, a five-column table, a polled payload). */
const desktop = require(path.join(ROOT, 'src', 'page.js'))
const { SNAPSHOT, LEGEND } = require(path.join(ROOT, 'src', 'data.js'))
const manifest = require(path.join(ROOT, 'src', 'manifest.js'))
const ASSETS = require(path.join(ROOT, 'src', 'assets-inline.js'))
/* The link table is the same one the desktop build uses, so an address change
   only has to be made in one place. */
const { LINKS } = require(path.join(ROOT, 'src', 'upstream.js'))
/* 网站版与手机版使用 build/fetch-news.js 抓取的公告快照；电脑版与插件运行时抓取。
   四种形态使用同一解析器，但快照会比运行时结果旧，页面显示抓取时间。 */
const NEWS = require(path.join(ROOT, 'src', 'news.js'))

/**
 * 怪物图鉴快照。
 *
 * `src/monsters.js` 是生成物（ddon-arc/build-monsters-module.py 产出），写成 ESM
 * 是为了让插件半边 `import`；这个构建脚本是 CommonJS，所以按文本取那一个 JSON
 * 字面量再解析，而不是 require 它。
 *
 * 之所以不用正则「配平括号」而是走 JSON.parse：`export const MONSTERS = ` 后面就是
 * 一个完整的 JSON 值，取到末尾分号即可。JSON.parse 自己会把括号配平，正则做这件事
 * 才是真正脆弱的地方。解析失败直接抛错——一份坏数据烘进页面，比构建失败更糟。
 */
const MONSTERS_SOURCE = path.join(ROOT, 'src', 'monsters.js')
const SERVERS_SOURCE = path.join(ROOT, 'src', 'servers', 'index.json')

/**
 * 图鉴数据：按服务器分开。
 *
 * 每个服务器的互动地图在自己脚本里声明了数据源（见 ddon-arc/build-servers-snapshot.py
 * 的 SERVERS 表），所以生成点与掉落天然是「该服务器的」，不需要按内容猜归属。
 *
 * 名称字典（怪物/地点/物品）三个服务器共用：同一套游戏数据、同一套译名，按服各存
 * 一份纯属浪费——整包 1270 KB 里字典只占 93 KB，其余是各服的生成点与掉落表。
 */
const SERVERS_FILE = fs.existsSync(SERVERS_SOURCE)
  ? JSON.parse(fs.readFileSync(SERVERS_SOURCE, 'utf8'))
  : null

/**
 * 物品来源（掉落之外的采集/商店/兑换）。
 *
 * 掉落只是物品来源之一：Revival 的 datas 目录里还有 GatheringItem（采集）、
 * Shop（普通商店）、SpecialShops（兑换）。三者加起来 gzip 约 30 KB，一并内联，
 * 省掉异步加载的复杂度。
 */
const ITEM_SOURCES_SOURCE = path.join(ROOT, 'src', 'servers', 'item-sources.json')
const ITEM_SOURCES = fs.existsSync(ITEM_SOURCES_SOURCE)
  ? JSON.parse(fs.readFileSync(ITEM_SOURCES_SOURCE, 'utf8'))
  : null

/**
 * 合成与强化配方（Revival 的 CraftingRecipes / CraftingRecipesGradeUp）。
 *
 * 强化那部分带 starBase/starOf：星级物品在数据里跟基础物品同名、没有独立译名，
 * 界面用「基础名 + ★」拼出来（星星个数就是星级，★★★★ 是满强）。
 */
const CRAFT_SOURCE = path.join(ROOT, 'src', 'servers', 'craft.json')
const CRAFT = fs.existsSync(CRAFT_SOURCE)
  ? JSON.parse(fs.readFileSync(CRAFT_SOURCE, 'utf8'))
  : null

/**
 * 地点的游戏坐标（地图右下角那种 XY）。
 *
 * 由 build-coords.py 生成：从 edelarrow 地图项目的 map_params/connections/gatherPoints
 * 按公式 gx=floor((center_x+worldX*scale)/10) 算出来。各大陆有各自的 center/scale，
 * 所以两个大陆的数字不会串。只有能定位的地点才有（314 个），其余前端不显示、不瞎编。
 */
const COORDS_SOURCE = path.join(ROOT, 'src', 'servers', 'coords.json')
const COORDS = fs.existsSync(COORDS_SOURCE)
  ? JSON.parse(fs.readFileSync(COORDS_SOURCE, 'utf8'))
  : null

const CODEX = (() => {
  if (SERVERS_FILE !== null) {
    const shared = {
      capturedAt: SERVERS_FILE.capturedAt,
      charMap: SERVERS_FILE.charMap,
      legend: SERVERS_FILE.legend,
      monsters: SERVERS_FILE.monsters,
      stages: SERVERS_FILE.stages,
      itemNames: SERVERS_FILE.itemNames,
    }
    const servers = {}
    for (const [key, value] of Object.entries(SERVERS_FILE.servers)) {
      servers[key] = {
        label: value.label,
        declaredIn: value.declaredIn,
        source: value.source,
        spots: value.spots,
        drops: value.drops,
        stats: value.stats,
        /* 一个服务器可能有多份生成点数据（Revival 的普通/BR/联动/自定义），漏了这行
           前端就拿不到，玩法切换行会是空的 */
        variants: value.variants,
        defaultVariant: value.defaultVariant,
      }
    }
    const first = Object.keys(servers)[0]
    return { ...shared, servers, defaultServer: first, ...servers[first],
             itemSources: ITEM_SOURCES, craft: CRAFT, coords: COORDS }
  }
  /* 还没有多服务器数据时退回单份快照，保证老流程仍能构建 */
  const text = fs.readFileSync(MONSTERS_SOURCE, 'utf8')
  const marker = 'export const MONSTERS = '
  const start = text.indexOf(marker)
  if (start < 0) throw new Error(`monsters.js: 找不到 "${marker}"`)
  const from = start + marker.length
  const end = text.lastIndexOf(';')
  if (end < from) throw new Error('monsters.js: 找不到导出行末尾的分号')
  return JSON.parse(text.slice(from, end))
})()
if (CODEX.monsters === undefined || CODEX.spots === undefined) {
  throw new Error('monsters.js: 快照里没有 monsters/spots，生成器是不是改了结构？')
}

/* --------------------------------------------------------------------- styles */

/** Narrow-screen overrides: touch targets, one column, no hover-only affordances. */
const MOBILE_CSS = `
/* ---- 手机版覆盖：单列、可点区域加大、去掉只在悬停时才有的提示 ---- */
body{font-size:14px;-webkit-text-size-adjust:100%}
.wrap{padding:10px 10px 40px;max-width:720px}
header{gap:8px;margin-bottom:8px}
h1{font-size:15px}
.crest{width:26px;height:26px}
.tag{font-size:10.5px}
.grid{grid-template-columns:1fr;gap:8px}
.card{padding:10px 11px;border-radius:10px}
.big{font-size:22px}
button{padding:7px 12px;min-height:34px}
input{min-height:34px;padding:6px 10px}
#search{width:100%!important;box-sizing:border-box;margin-top:6px}
/* 怪物图鉴：和技能表同一套卡片，手机上单列、宽屏切表格 */
#codexSearch{width:100%!important;box-sizing:border-box;margin:6px 0}
.codexCard{margin-bottom:7px}
/* 物品卡片可以展开（看全部来源），保留手型光标 */
.codexItemCard{cursor:default}
.codexItemCard:hover{background:transparent}
.codexPlaces{max-width:38ch;white-space:normal;line-height:1.5}
/* 详情行是展开行的附属内容，不是可点行；要盖掉 tbody tr 的 cursor:pointer */
.codexDetailRow{cursor:default}
.codexDetailRow:hover{background:transparent}
/* 地点与掉落左右对齐：每个地点一行，右边是该地点的掉落。窄屏自动变上下两行 */
.dropTable{display:flex;flex-direction:column;gap:4px;margin-top:2px}
.dropRow{display:grid;grid-template-columns:minmax(160px,220px) 1fr;gap:2px 12px;padding:4px 0;border-top:1px solid var(--line)}
.dropRow:first-child{border-top:0}
.dropPlace{font-weight:600;word-break:break-word}
.dropLv{color:var(--dim);font-weight:400;font-size:11.5px;font-variant-numeric:tabular-nums}
.dropItems{display:flex;flex-wrap:wrap;gap:5px}
/* 服务器切换：三个服的数据分开取，切换时把数据源写清楚 */
.codexServerLabel{color:var(--dim);font-size:12px;align-self:center}
.codexServerSource{color:var(--dim);font-size:11.5px;align-self:center;word-break:break-word}
#codexServers{border-bottom:1px solid var(--line);padding-bottom:7px}
#codexVariants{padding-top:2px}
/* 玩法按钮上带一份生成点数，方便一眼看出这玩法有多大 */
.codexVariantCount{color:var(--dim);font-size:10.5px;margin-left:5px;font-variant-numeric:tabular-nums}
/* 物品来源：按类型分组，每条来源一个小胶囊 */
.codexFilterLabel{color:var(--dim);font-size:12px;align-self:center;margin-left:6px}
.itemSources{display:flex;flex-direction:column;gap:5px;margin-top:7px}
.itemSourceGroup{display:grid;grid-template-columns:52px 1fr;gap:8px;align-items:start}
.itemSourceKind{color:var(--dim);font-size:12px;padding-top:3px}
.itemSourceList{display:flex;flex-wrap:wrap;gap:5px}
.codexItemCard{cursor:pointer}
.codexItemCard:hover{background:var(--panel)}
.moreRow{display:flex;justify-content:center;padding:10px 0 2px}
.moreRow button{padding:8px 16px;min-height:34px}
@media (max-width:720px){
  .dropRow{grid-template-columns:1fr;gap:3px}
}
.jobs{gap:6px;margin:8px 0}
.job{padding:6px 13px;font-size:13.5px;min-height:32px;display:inline-flex;align-items:center}
/* 技能详情内联在行下面（和图鉴一致）；这一行本身不是点击目标，可点的是里面的详情块 */
.skillDetailRow{cursor:default}
.skillDetailRow:hover{background:transparent}
.skillDetailRow>td{padding:0 0 10px;border-top:0}
.skillDetailBody{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--panel)}
/* 强化那节的说明：讲清星级是怎么来的（Wiki 没标星级，看着像原地升级） */
.craftNote{margin:2px 0 8px;font-size:12.5px;line-height:1.6;color:var(--dim)}
.craftNote b{color:var(--fg)}
/* 地点的游戏坐标（游戏地图右下角那种 XY），跟在名字后面，别抢主名字的注意力 */
.codexCoord{color:var(--dim);font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
/*
 * 详情区域整体可点 = 收起（不用按钮）。
 * 里面的可编辑值要排除掉，否则点它想改中文会变成把详情关掉。
 */
.codexDetailRow .detail,.skillDetailBody{cursor:pointer}
.codexDetailRow .detail .editable,.codexDetailRow .detail [data-cell],
.skillDetailBody .editable,.skillDetailBody [data-cell]{cursor:text}
/*
 * 详情自带滚动框，标题吸在它顶部。
 *
 * 以前详情直接撑开表格行：骷髏騎士 173 个地点 = 6721px，是滚动框的十几倍，滚一次要
 * 穿过十几个屏幕，滚到中间标题早没了、满屏掉落数据却不知道是谁的。
 * 试过让标题吸在表头下面（top:33px），但 sticky 元素在 <td> 里包含块不按预期算，
 * 滚深了就失效；所以改成详情自己限高、自己滚，标题吸自己的顶。
 */
@media (min-width:900px){
  .codexDetailRow .detail{
    max-height:62vh;
    overflow:auto;
    scrollbar-width:thin;
  }
  .codexDetailRow .detailTitle{
    position:sticky;
    top:0;
    z-index:2;
    background:var(--panel);
    padding:6px 0;
    border-bottom:1px solid var(--line);
  }
}
.toolbar{gap:6px}
/* 技能列表改成卡片：五列表格在手机上没法看，横向滚动更没法用 */
.skill{border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin-bottom:7px;background:var(--panel);cursor:pointer}
.skill.on{border-color:var(--accent)}
.skillName{font-weight:600;line-height:1.45}
.skillName .ja{display:block;color:var(--dim);font-size:12px;font-weight:400;margin-top:1px}
.skillNums{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.numChip{font-size:12px;color:var(--dim);background:var(--panel2);border-radius:6px;padding:2px 7px;font-variant-numeric:tabular-nums}
.numChip b{color:var(--fg);font-weight:600}
.skillNote{margin-top:6px;font-size:12.5px;color:var(--dim);line-height:1.5}
.skillNote.pending{color:var(--dim);opacity:.8}
.noteHint{font-size:11px;color:var(--dim);margin-top:3px;opacity:.75}
.detail{margin-top:10px;padding:11px 12px;border-radius:10px}
.detailGrid{grid-template-columns:1fr}
.kv{grid-template-columns:1fr;gap:1px 0;padding:5px 0;border-top:1px solid var(--line)}
.kv:first-child{border-top:0}
.kvKey{font-size:11.5px}
.kvVal{font-size:13px;line-height:1.55}
.kvVal.editable{padding:3px 5px;margin:-3px -5px;border-radius:6px;background:rgba(127,127,127,.10)}
.foot{font-size:11px}
.footRow{display:block}
.footRow>span:first-child{color:var(--fg);font-weight:600;margin-right:6px}
.toast{left:10px;right:10px;bottom:10px}
.toast div{font-size:13px}
.editing{display:flex;gap:6px;align-items:center;margin-top:5px}
.editing input{flex:1 1 auto}
.editing button{flex:none}
/* 旧的独立入口区块样式，已由卡片内的 a.chip 取代；留着以防有页面还在用 .links */
.links{display:flex;flex-direction:column;gap:2px;margin-top:2px}
.links a{display:block;padding:7px 2px;border-top:1px solid var(--line);font-size:13.5px}
.links a:first-child{border-top:0}
/* 公告条目：日期 + 来源 + 标题，手机上竖排，宽屏上分三列 */
.newsList{display:flex;flex-direction:column}
.newsItem{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;padding:7px 0;border-top:1px solid var(--line);color:inherit;text-decoration:none}
.newsItem:first-child{border-top:0}
.newsItem:hover b{color:var(--accent)}
.newsDate{color:var(--dim);font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.newsSrc{color:var(--dim);font-size:11px;text-align:right;white-space:nowrap}
.newsBody2{grid-column:1 / -1;font-size:13px;line-height:1.5}
.newsSum{display:block;color:var(--dim);font-size:11.5px;margin-top:1px}

/* ---------------------------------------------------------------------------
   卡片内的频道条、元信息行与链接行，版式对齐电脑版与插件面板：
   服务器卡片自己带副标题与全部入口，不再有独立的「官网入口」区块。
   --------------------------------------------------------------------------- */
.chipRow{display:flex;flex-wrap:wrap;gap:6px}
.barChip{display:inline-flex;align-items:baseline;gap:4px;padding:2px 8px;border-radius:6px;background:var(--panel2);font-size:11.5px;font-variant-numeric:tabular-nums}
.barChip b{font-weight:600}
.meta{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;font-size:12px;color:var(--dim)}
.meta>span:last-child{color:var(--fg)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
.cardSub.title{font-size:11.5px}
/* 卡片链接：胶囊按钮，一行一个在窄屏、自动换行在宽屏 */
a.chip{box-sizing:border-box;display:inline-flex;align-items:center;height:26px;padding:0 10px;border:1px solid var(--line);border-radius:999px;color:var(--dim);font-size:11.5px;text-decoration:none;white-space:nowrap}
a.chip:hover{border-color:var(--dim);color:var(--fg)}

/* ---------------------------------------------------------------------------
   宽屏：换成表格，卡片隐藏。
   手机上卡片好点，307 行五个数值列在电脑上还是表格好扫。两边用同一份数据、
   同一套排序，所以只有显示形式不同，不会一边有一边没有。
   --------------------------------------------------------------------------- */
.wideWrap{display:none}
/* 宽度手柄只在宽屏出现（窄屏整页就是满宽，没有可拖的余地） */
#widthGripL,#widthGripR{display:none}
#widthTip{display:none}
@media (min-width:900px){
  /* 宽度交给可拖动的手柄（--wrap-max），默认 1500 */
  .wrap{max-width:var(--wrap-max,1500px);padding:14px 20px 60px;position:relative}
  /*
   * 页面宽度的手柄：左右各一条，**平时是隐形的**，鼠标移上去才浮出一条竖线。
   *
   * 和 DSH 那个分割线一个意思——不占视觉、但要能拖。所以手柄本身是一块透明区域
   * （14px 宽，比线宽得多，好抓），竖线用 ::after 画，默认 opacity:0。
   * .wrap 是居中的，所以拖左边和拖右边等价，两边都放是为了顺手。
   */
  #widthGripL,#widthGripR{
    display:block;
    position:absolute;top:0;width:14px;height:100%;
    cursor:ew-resize;z-index:5;touch-action:none;
  }
  #widthGripL{left:-7px}
  #widthGripR{right:-7px}
  #widthGripL::after,#widthGripR::after{
    content:'';position:absolute;top:50%;left:6px;width:2px;height:56px;margin-top:-28px;
    border-radius:2px;background:var(--fg);opacity:0;
    transition:opacity .15s,height .15s,margin-top .15s;
  }
  #widthGripL:hover::after,#widthGripR:hover::after{opacity:.5;height:84px;margin-top:-42px}
  #widthGripL.on::after,#widthGripR.on::after{opacity:.85;height:100px;margin-top:-50px}
  #widthTip{
    display:block;
    position:fixed;top:14px;left:50%;transform:translateX(-50%);
    padding:4px 12px;border-radius:8px;font-size:12.5px;
    background:var(--panel2);border:1px solid var(--line);color:var(--fg);
    pointer-events:none;opacity:0;transition:opacity .12s;z-index:20;
  }
  #widthTip.on{opacity:1}
  #skills{display:none}
  #codexList{display:none}
  /* 合成/强化的卡片版也要在这里关掉，否则宽屏下卡片和表格会同时出现（两份） */
  #craftList{display:none}
  #upList{display:none}
  .wideWrap{display:block}
  /*
   * 图鉴与技能各自在自己的框里滚动，页面本身不再被拉到几万像素。
   *
   * 以前两个列表是直接铺在页面里，332 种怪物 + 39 行技能连在一起要滚很久，想看
   * 图鉴就得先滑过整个技能表。现在每个列表一个框，框内滚（表头是 sticky，跟着框）。
   * 只在宽屏这么做：手机上给列表套滚动框会变成"滚动陷阱"——手指在框里滑不动页面，
   * 所以手机仍按整页滚动（卡片列表本来就是竖向长列表，那样更好用）。
   */
  .wideWrap{
    max-height:70vh;
    overflow:auto;
    overscroll-behavior:contain;
    scrollbar-width:thin;
  }
  .jobs{gap:5px;margin:6px 0 10px}
  .job{padding:3px 12px;min-height:26px;font-size:12.5px}
  #search{width:240px!important;margin-top:0}
  #codexSearch{width:340px!important;margin:6px 0}
  .toolbar{margin-bottom:8px}
  table.wide{border-collapse:separate;border-spacing:0;width:100%;font-size:12.5px}
  table.wide thead th{position:sticky;top:0;z-index:1;background:var(--panel);border-bottom:1px solid var(--line);padding:8px 10px;text-align:left;font-weight:600;white-space:nowrap;color:var(--dim)}
  table.wide thead th.num{text-align:right}
  table.wide thead th.sortable{cursor:pointer;user-select:none}
  table.wide thead th.sortable:hover{color:var(--fg)}
  table.wide thead th .caret{font-size:9px}
  table.wide tbody td{padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
  table.wide tbody td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  table.wide tbody tr{cursor:pointer}
  table.wide tbody tr:hover{background:var(--panel2)}
  table.wide tbody tr.on{background:var(--panel2)}
  table.wide td.skillName{white-space:nowrap}
  table.wide td.skillName .ja{color:var(--dim);font-size:11.5px;margin-left:8px}
  table.wide td.skillNote{color:var(--dim);font-size:11.5px;min-width:220px;word-break:break-word}
  table.wide td.skillNote:hover{color:var(--fg)}
  /* 详表在宽屏上用两列排，读起来比一长条舒服 */
  .detailGrid{grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:6px 24px}
  .kv{grid-template-columns:max-content minmax(0,1fr);gap:2px 12px;border-top:0;padding:2px 0}
  .kvKey{font-size:11.5px}
  .kvVal{font-size:12px}
  .kvVal.editable{padding:0;margin:0;background:transparent}
  .kvVal.editable:hover{background:rgba(127,127,127,.14);border-radius:4px}
  .footRow{display:flex}
  .footRow>span:first-child{font-weight:400;color:var(--dim);margin-right:8px;flex:none;min-width:64px}
}`

/* ------------------------------------------------------------------ client JS */

/**
 * The page logic.
 *
 * Written separately from the desktop client rather than shared: the desktop one
 * renders for a mouse (hover tooltips, a five-column table, a footer built from a
 * polled payload) and this one for a thumb. What is shared is the data and the
 * stylesheet.
 */
const JS = String.raw`
(function(){
  'use strict'
  var boot = JSON.parse(document.getElementById('boot').textContent)
  var KEY_NOTES = 'ddon-hub-notes-v1'
  var state = { job: boot.defaultJob, query: '', sort: 'dps', selected: null, hub: null, editing: null,
    codexView: 'monster', codexSort: 'spots', codexQuery: '', codexOpen: null, codexIndex: null,
    codexServer: null, codexItemKind: 'all', codexItemLimit: 300, codexVariant: null }

  function el(id){ return document.getElementById(id) }
  function esc(v){ return String(v === null || v === undefined ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;') }
  var KANA = /[\u3040-\u30fa\u30fc-\u30ff]/
  function hasKana(v){ return KANA.test(String(v === undefined || v === null ? '' : v)) }
  function cellText(c){ var zh = (c && c.zhValue) || ''; return zh !== '' && !hasKana(zh) ? zh : '' }
  function cellSource(c){ if(!c) return ''; var raw = c.value === '-' ? '—' : c.value; return raw === undefined || raw === null ? '' : String(raw) }
  function noteText(row){ var zh = (row && row.zhNote) || ''; return hasKana(zh) ? '' : zh }
  function firstNumber(t){ var m = String(t === undefined || t === null ? '' : t).match(/-?\d+(?:\.\d+)?/); return m === null ? null : Number(m[0]) }
  function fmt(v, d){ return v === null || v === undefined ? '—' : Number(v).toFixed(d === undefined ? 0 : d) }

  /* ---- 本地存储：手机上没有服务端，改动就存在浏览器里 ---- */
  var store = { notes: {}, cells: {} }
  function loadStore(){
    try {
      var raw = localStorage.getItem(KEY_NOTES)
      if (raw){ var p = JSON.parse(raw); store.notes = p.notes || {}; store.cells = p.cells || {} }
    } catch(e){ /* 隐私模式下 localStorage 可能不可用，静默降级为只读 */ }
  }
  function saveStore(){
    try { localStorage.setItem(KEY_NOTES, JSON.stringify(store)) } catch(e){ toast('浏览器不允许保存，改动只在本次会话有效', true) }
  }
  function cellKey(job, skill, label, source){ return [job, skill, label, source].join('\u0001') }
  function editedCount(){ return Object.keys(store.notes).length + Object.keys(store.cells).length }

  function toast(msg, isErr){
    var box = el('toast')
    var node = document.createElement('div')
    if (isErr) node.className = 'err'
    node.textContent = msg
    box.appendChild(node)
    setTimeout(function(){ if (node.parentNode) node.parentNode.removeChild(node) }, isErr ? 6000 : 2600)
  }

  /* ---- 备注覆盖：按原文匹配，与电脑版同一套键 ---- */
  function applyOverrides(jobs){
    return jobs.map(function(job){
      var rows = (job.summaryRows || []).map(function(row){
        var src = String(row.note || '').trim()
        var custom = src === '' ? undefined : store.notes[src]
        return custom === undefined ? row : Object.assign({}, row, { zhNote: custom, noteEdited: true })
      })
      function localize(cells){
        return (cells || []).map(function(c){
          var custom = store.cells[cellKey(job.ja, c.skill || '', c.label, c.value)]
          return custom === undefined ? c : Object.assign({}, c, { zhValue: custom, valueEdited: true })
        })
      }
      var details = (job.details || []).map(function(d){
        return Object.assign({}, d, {
          cells: localize(d.cells), attributes: localize(d.attributes), detail: localize(d.detail),
        })
      })
      return Object.assign({}, job, { summaryRows: rows, details: details })
    })
  }

  function jobs(){ return applyOverrides(boot.jobs) }
  function currentJob(){
    var list = jobs()
    for (var i = 0; i < list.length; i++) if (list[i].zh === state.job) return list[i]
    return list.length > 0 ? list[0] : null
  }

  /* ------------------------------------------------------------ 渲染 */

  /* ---- 怪物图鉴 ----
   * 和插件面板同一份数据、同一个问题：一只怪物出现在哪些地点、多少级；
   * 反过来的「这个地点有什么」也走同一张表。索引只建一次，因为每次按键都扫
   * 2000 条生成记录正是让手机输入法看起来像坏了的原因。
   * 手机上用卡片、宽屏用表格，和技能表一样由 CSS 媒体查询切换。
   */
  /*
   * 当前服务器的图鉴数据。
   *
   * 每个服务器的互动地图自己声明了数据源，所以生成点与掉落是「该服务器的」；
   * 名称字典（怪物/地点/物品）三家共用一份，所以这里拼成同一形状给上层用。
   * 切换服务器时只换 spots/drops/stats，字典不动。
   */
  function codexServers(){
    return boot.codex && boot.codex.servers ? boot.codex.servers : null
  }

  function codexServerKey(){
    var servers = codexServers()
    if (!servers) return null
    if (state.codexServer && servers[state.codexServer]) return state.codexServer
    return boot.codex.defaultServer || codexKeys(servers)[0]
  }

  /*
   * 一个服务器可能有多份生成点数据（Revival 有四份：普通 / Boss Rush / 联动 / 自定义）。
   * 它们不是"频道"，是四种玩法变体，各自的怪物与掉落都不同，所以要能分别看。
   */
  function codexVariants(){
    var servers = codexServers()
    if (!servers) return null
    var pick = servers[codexServerKey()]
    return pick && pick.variants ? pick.variants : null
  }

  function codexVariantKey(){
    var variants = codexVariants()
    if (!variants) return null
    if (state.codexVariant && variants[state.codexVariant]) return state.codexVariant
    var servers = codexServers()
    var pick = servers[codexServerKey()]
    return pick.defaultVariant || codexKeys(variants)[0]
  }

  /**
   * 物品来源用的频道：'all' 表示所有频道（不过滤），否则就是当前频道。
   *
   * 物品来源走的是另一套数据（item-sources.json，每条掉落自带 v 字段记录它在哪些
   * 频道成立），它的筛选独立于图鉴数据的频道选取——图鉴数据选频道是换整份生成点，
   * 这里只是过滤掉不属于当前频道的那些掉落。v 为空表示普通频道。
   */
  function sourceVariantKey(){
    if (state.codexVariant === 'all') return null
    return codexVariantKey()
  }

  /** 某条掉落是否属于当前频道（v 为空按普通频道算）。 */
  function dropInVariant(src, key){
    if (!key) return true
    var vs = (src.v && src.v.length) ? src.v : ['normal']
    return vs.indexOf(key) >= 0
  }

  /** 频道变体的显示名（normal -> 普通频道）。掉落来源里要标出只在某个频道才掉的。 */
  function variantLabel(key){
    var variants = codexVariants()
    var v = variants && variants[key]
    return (v && (v.label || v.slug)) || key
  }

  /*
   * 生成点存成紧凑数组（[m, s, min, max, n, exp, [掉落表id...]]）——三套数据一起内联，
   * 字段名重复上万次太浪费。这里解包回上层用的对象形状，其余代码一行都不用改。
   *
   * 解包结果按服务器缓存：codexData() 每次渲染都会被调用，而上万条的重复解包
   * 会让切服务器明显卡顿（切服务器时清掉，见 onCodexClick）。
   */
  var unpacked = {}

  function codexSpots(list, key){
    if (key && unpacked[key] && unpacked[key].length === list.length) return unpacked[key]
    var out = new Array(list.length)
    for (var i = 0; i < list.length; i++){
      var row = list[i]
      out[i] = { m: row[0], s: row[1], min: row[2], max: row[3], n: row[4], exp: row[5], d: row[6] }
    }
    if (key) unpacked[key] = out
    return out
  }

  function codexData(){
    var codex = boot.codex
    if (!codex) return null
    var servers = codexServers()
    if (!servers) return codex
    var key = codexServerKey()
    var pick = servers[key]
    if (!pick) return codex
    /* 有变体就用变体的生成点与掉落；解包缓存按「服务器:变体」分键，切频道要分开 */
    var vkey = codexVariantKey()
    var data = vkey ? (pick.variants || {})[vkey] : null
    if (!data) data = pick
    return {
      capturedAt: codex.capturedAt,
      charMap: codex.charMap,
      legend: codex.legend,
      monsters: codex.monsters,
      stages: codex.stages,
      itemNames: codex.itemNames,
      itemSources: codex.itemSources,
      /* 地点游戏坐标也要带出来——codexData() 返回的是逐字段新建的对象，
         漏一个字段下面就拿不到（早先 coordText 一直返回空串就是漏了这行）。 */
      coords: codex.coords,
      label: pick.label,
      declaredIn: pick.declaredIn,
      source: data.source || pick.source,
      variantLabel: data.label || '',
      spots: codexSpots(data.spots, key + (vkey ? ':' + vkey : '')),
      drops: data.drops,
      stats: data.stats,
    }
  }

  function codexName(dict, id, fallback){
    var row = dict ? dict[id] : null
    if (!row) return fallback === undefined ? '' : fallback
    return row.zh || row.ja || row.en || (fallback === undefined ? '' : fallback)
  }

  /** 星级物品的名字后缀：1 星 ★，4 星 ★★★★（满强）。 */
  function starMarks(n){
    var s = ''
    for (var i = 0; i < (n || 0); i++) s += '★'
    return s
  }

  /**
   * 物品名（带星级）的纯函数版：把字典和星级映射直接传进来。
   *
   * itemLabel 走 codexData()，而建索引时要算上万次物品名——每次都重建一遍
   * codexData 那个对象会明显卡（实测索引构建会从几十毫秒涨到秒级）。
   */
  function labelFrom(names, starOf, starBase, id){
    var row = names[id] || {}
    var name = row.zh || row.ja || row.en || ''
    var star = starOf[id]
    if (star){
      var brow = names[starBase[id]] || {}
      var bname = brow.zh || brow.ja || brow.en || name
      if (bname) return bname + starMarks(star)
    }
    return name || id
  }

  function itemLabel(id){
    var codex = codexData()
    var craft = (codex && codex.craft) || {}
    return labelFrom((codex && codex.itemNames) || {},
                     craft.starOf || {}, craft.starBase || {}, id)
  }

  /*
   * 中文 + 日文原文：「法拉納平原 ファーラナ平原」。
   *
   * 图鉴要回答的就是「游戏里看到的那串日文对应什么」，只给中文等于只答一半。
   * 两者相同（没有中文译名的条目）时只显示一个，免得出现「モロー樹林 モロー樹林」。
   * 注意：这段注释也在这个 String.raw 模板里，正文里不能出现反引号——见文件头说明。
   */
  function namePair(dict, id, fallback){
    var zh = codexName(dict, id, fallback)
    var row = dict ? dict[id] : null
    var ja = row ? (row.ja || '') : ''
    if (ja === '' || ja === zh) return zh
    return zh + ' ' + ja
  }

  function codexKeys(map){
    var out = []
    for (var key in map) if (Object.prototype.hasOwnProperty.call(map, key)) out.push(key)
    return out
  }

  function codexIndex(){
    if (state.codexIndex) return state.codexIndex
    var codex = codexData()
    var byMonster = {}, byStage = {}
    if (codex){
      for (var i = 0; i < codex.spots.length; i++){
        var spot = codex.spots[i]
        var monster = codex.monsters[spot.m]
        var stage = codex.stages[spot.s]
        if (!monster || !stage) continue
        var m = byMonster[spot.m]
        if (!m){ m = { id: spot.m, row: monster, places: {}, n: 0, min: spot.min, max: spot.max, rows: [] }; byMonster[spot.m] = m }
        m.n += spot.n
        m.places[spot.s] = 1
        if (spot.min < m.min) m.min = spot.min
        if (spot.max > m.max) m.max = spot.max
        m.rows.push(spot)
        var s = byStage[spot.s]
        if (!s){ s = { id: spot.s, row: stage, kinds: {}, n: 0, min: spot.min, max: spot.max, rows: [] }; byStage[spot.s] = s }
        s.n += spot.n
        s.kinds[spot.m] = 1
        if (spot.min < s.min) s.min = spot.min
        if (spot.max > s.max) s.max = spot.max
        s.rows.push(spot)
      }
    }
    var out = { byMonster: [], byStage: [] }
    /*
     * 有些地点没有怪物生成点（副本入口、据点），但它们在地图上有坐标。
     * 不补进来的话，坐标算出来了却在「按地点」里查不到——用户拿着 XY 没法在站上核对。
     * 所以用坐标表里有余、byStage 里没有的补上；这类条目怪物数为 0。
     */
    var coordMap = (codex && codex.coords && codex.coords.coords) || null
    if (coordMap){
      for (var csid in coordMap){
        if (!Object.prototype.hasOwnProperty.call(coordMap, csid)) continue
        if (byStage[csid]) continue
        var crow = codex.stages[csid]
        if (!crow) continue
        byStage[csid] = { id: csid, row: crow, kinds: {}, n: 0, min: 0, max: 0, rows: [] }
      }
    }
    for (var key in byMonster) if (Object.prototype.hasOwnProperty.call(byMonster, key)) out.byMonster.push(byMonster[key])
    for (var key2 in byStage) if (Object.prototype.hasOwnProperty.call(byStage, key2)) out.byStage.push(byStage[key2])

    /*
     * 每个条目附带一份「掉落物名称」的合并文本，供搜索用。
     *
     * 玩家常拿着一个素材找"去哪刷"（搜「抗侵薬」「裂縫水晶的碎片」），所以掉落物
     * 也要能搜。搜索时如果每条都遍历掉落表，300 多条 × 每次按键会有点浪费；
     * 索引本来就只建一次，在这里顺手合并成字符串最省事。
     */
    var collectItems = function (entry){
      var seen = {}
      var parts = []
      for (var i = 0; i < entry.rows.length; i++){
        var tables = entry.rows[i].d || []
        for (var j = 0; j < tables.length; j++){
          var table = codex.drops[String(tables[j])]
          if (!table) continue
          for (var k = 0; k < table.items.length; k++){
            var iid = table.items[k][0]
            if (seen[iid]) continue
            seen[iid] = 1
            var named = codex.itemNames ? codex.itemNames[iid] : null
            if (named){
              if (named.zh) parts.push(named.zh)
              if (named.ja) parts.push(named.ja)
              if (named.en) parts.push(named.en)
            }
          }
        }
      }
      entry.itemText = parts.join(' ')
    }
    for (var a = 0; a < out.byMonster.length; a++) collectItems(out.byMonster[a])
    for (var b = 0; b < out.byStage.length; b++) collectItems(out.byStage[b])

    /*
     * 「按物品」视图：一个物品一行，来源**不止掉落**——还有采集、商店、兑换。
     *
     * 掉落表是「一张表被多个生成点共用」的结构，所以这里先建「掉落表 id -> 用到它的
     * 生成点」再反查；采集/商店/兑换直接用文件里已经聚合好的来源条目。
     */
    var usersByTable = {}
    for (var c = 0; c < codex.spots.length; c++){
      var sp = codex.spots[c]
      if (!codex.monsters[sp.m] || !codex.stages[sp.s]) continue
      var ids = sp.d || []
      for (var e = 0; e < ids.length; e++){
        if (!(ids[e] > 0)) continue
        if (!usersByTable[ids[e]]) usersByTable[ids[e]] = []
        usersByTable[ids[e]].push(sp)
      }
    }

    /** 把「某个物品有哪些来源」转成可读文本（一行一条），供筛选与显示。 */
    function buildItemEntries(){
      var data = codex.itemSources
      var list = []
      if (!data || !data.items) return list
      /* 建索引要走上万次物品名，所以这里取一次字典与星级映射，用纯函数版算 */
      var names = codex.itemNames || {}
      var craftMeta = codex.craft || {}
      var starOf = craftMeta.starOf || {}
      var starBase = craftMeta.starBase || {}
      var nameOf = function(id){ return labelFrom(names, starOf, starBase, id) }
      for (var iid in data.items){
        if (!Object.prototype.hasOwnProperty.call(data.items, iid)) continue
        var raw = data.items[iid]
        var rec = { drop: [], gather: [], shop: [], exchange: [], craft: [], gradeup: [] }
        for (var i = 0; i < raw.length; i++){
          var src = raw[i]
          if (src.k === 'drop') rec.drop.push(src)
          else if (src.k === 'gather') rec.gather.push(src)
          else if (src.k === 'shop') rec.shop.push(src)
          else if (src.k === 'exchange') rec.exchange.push(src)
          else if (src.k === 'craft') rec.craft.push(src)
          else if (src.k === 'gradeup') rec.gradeup.push(src)
        }
        var lines = { drop: [], gather: [], shop: [], exchange: [], craft: [], gradeup: [] }
        /*
         * 先把不属于当前频道的掉落剔掉，再统计——否则卡片上的「来源 N」和频道标签
         * 还是全量数字，跟下面列出来的对不上。
         */
        var srcVar = sourceVariantKey()
        if (srcVar){
          rec.drop = rec.drop.filter(function (s){ return dropInVariant(s, srcVar) })
        }
        var mons = {}
        var monsVariant = {}
        for (var d = 0; d < rec.drop.length; d++){
          var m = rec.drop[d]
          mons[m.m] = (mons[m.m] || 0) + 1
          monsVariant[m.m] = monsVariant[m.m] || []
          /*
           * 每只怪都标出它在哪个频道掉——包括普通频道。
           *
           * 早先只在非默认频道时才标，于是「林德沃姆｜自定义 频道」旁边站着光秃秃的
           * 「盾牌哥布林」，看着像漏标了（用户就是这么问的）。数据里 v 为空就是普通
           * 频道，那就明写「普通 频道」，别让人猜。
           */
          if (m.v && m.v.length){
            for (var vi = 0; vi < m.v.length; vi++){
              var vn = variantLabel(m.v[vi])
              if (monsVariant[m.m].indexOf(vn) < 0) monsVariant[m.m].push(vn)
            }
          } else if (monsVariant[m.m].indexOf('普通') < 0){
            monsVariant[m.m].push('普通')
          }
        }
        for (var mid in mons){
          if (!Object.prototype.hasOwnProperty.call(mons, mid)) continue
          var vtag = monsVariant[mid].length ? '｜' + monsVariant[mid].join('/') + ' 频道' : ''
          /*
           * 掉落这一行列的是**怪物**（哪只怪掉了它），所以只写怪物名。
           * 以前跟一个「（N 个地点）」，本意是"这只怪在 N 个地点出现"，但读起来
           * 像在说这只怪是个地点（用户就当成"大地魔像写成地点"了）。
           * 地点数对这个物品没有意义——要查那只怪在哪，点「按怪物」看它就行。
           */
          lines.drop.push(codexName(codex.monsters, mid, mid) + vtag)
        }
        for (var g2 = 0; g2 < rec.gather.length; g2++){
          var ga = rec.gather[g2]
          var qty = ga.q ? (ga.q[0] === ga.q[1] ? '×' + ga.q[0] : '×' + ga.q[0] + '-' + ga.q[1]) : ''
          lines.gather.push(placeText(ga.s, ga.s) + ' ' + qty)
        }
        for (var s2 = 0; s2 < rec.shop.length; s2++){
          var sh = rec.shop[s2]
          /*
           * 商店显示成「哪里的谁开的店」。
           *
           * Shop.json 只给 ShopId 与价格，玩家看到「商店 #100」毫无意义；归属来自
           * shops_function.json（StageId -> NpcId -> ShopId）与 npc_names.csv。
           */
          var where = ''
          var owners = sh.o || []
          if (owners.length > 0){
            var bits = []
            var seenPlace = {}
            for (var oi = 0; oi < owners.length; oi++){
              var own = owners[oi]
              /*
               * 商店的标识是 **NPC**，不是地点。
               *
               * shops_function 里 key 底下挂的 NPC 散落在大陆各处（key=100 挂了 8 个，
               * x 跨度 28 万），所以 key 不是"商店所在地"——早先拿它当地点，才出现
               * 「斷崖的坑道·區塊」这种把副本当商店的错。NPC 名要与 Wiki 商店页一致
               * （Rick / Rosa / Chunk …）。
               *
               * 坐标暂不显示：NPC 大多站在城内小地图上，那些块没有 quest_area_id，
               * 我按世界坐标反推地块会把它标到别的大陆去（实测 Vicelot 被算成魔赤島）。
               * 与其标错，不如只给名字——玩家认 NPC 名比认坐标管用。
               */
              var label = own.npc || ''
              if (!label) continue
              if (seenPlace[label]) continue
              seenPlace[label] = 1
              bits.push(label)
            }
            if (bits.length > 0){
              where = bits.join(' / ')
              if (sh.on && sh.on > bits.length) where += ' 等 ' + sh.on + ' 处'
            }
          }
          var parts = []
          if (sh.p != null) parts.push(sh.p + ' ' + walletLabel(sh.w))
          parts.push('库存 ' + (sh.st ? String(sh.st) : '不限'))
          if (sh.sn) parts.push('全店 ' + sh.sn + ' 种')
          lines.shop.push((where ? where + '：' : '商店 ' + sh.id + '：') + parts.join(' · '))
        }
        for (var x2 = 0; x2 < rec.exchange.length; x2++){
          var ex = rec.exchange[x2]
          var cost = []
          for (var c2 = 0; c2 < (ex.cost || []).length; c2++){
            cost.push(codexName(codex.itemNames, ex.cost[c2].id, ex.cost[c2].id) + '×' + ex.cost[c2].n)
          }
          lines.exchange.push('【' + (ex.t || '') + '】' + (ex.r || '') +
                              (cost.length ? ' ← ' + cost.join(' + ') : ''))
        }
        /*
         * 合成：这个物品是造出来的，材料是什么。
         * 强化：星级物品（★…★★★★）是由低一星强化上来的。
         */
        for (var cr = 0; cr < rec.craft.length; cr++){
          var rc = rec.craft[cr]
          var need = []
          for (var cm = 0; cm < (rc.m || []).length; cm++){
            need.push(nameOf(rc.m[cm][0]) + '×' + rc.m[cm][1])
          }
          var extra = []
          if (rc.n && rc.n > 1) extra.push('产出×' + rc.n)
          if (rc.t) extra.push('耗时 ' + rc.t + ' 秒')
          if (rc.cost) extra.push(rc.cost + ' 金币')
          if (rc.r) extra.push('需等级 ' + rc.r)
          lines.craft.push((need.length ? need.join(' + ') : '无材料') +
                           (extra.length ? '（' + extra.join('，') + '）' : ''))
        }
        for (var gu = 0; gu < rec.gradeup.length; gu++){
          var rg = rec.gradeup[gu]
          var gneed = []
          for (var gm = 0; gm < (rg.m || []).length; gm++){
            gneed.push(nameOf(rg.m[gm][0]) + '×' + rg.m[gm][1])
          }
          lines.gradeup.push('由 ' + nameOf(rg.f) + ' 强化而来' +
                             (gneed.length ? ' ← ' + gneed.join(' + ') : '') +
                             (rg.cost ? '（' + rg.cost + ' 金币）' : ''))
        }
        var text = []
        var kinds = []
        for (var kk in lines){
          if (!Object.prototype.hasOwnProperty.call(lines, kk)) continue
          if (lines[kk].length === 0) continue
          kinds.push(kk)
          /* 搜索用的合并文本：物品名之外的来源地名/怪名也能搜到 */
          for (var t2 = 0; t2 < lines[kk].length; t2++) text.push(lines[kk][t2])
        }
        var row = codex.itemNames[iid] || {}
        list.push({
          id: iid,
          row: row,
          /* 星级物品（★…）在字典里没有独立条目，名字靠 label 拼 */
          label: nameOf(iid),
          kinds: kinds,
          counts: { drop: rec.drop.length, gather: rec.gather.length,
                    shop: rec.shop.length, exchange: rec.exchange.length,
                    craft: rec.craft.length, gradeup: rec.gradeup.length },
          lines: lines,
          sourceCount: rec.drop.length + rec.gather.length + rec.shop.length +
                       rec.exchange.length + rec.craft.length + rec.gradeup.length,
          itemText: [row.zh || '', row.ja || '', row.en || '', nameOf(iid)].concat(text).join(' '),
        })
      }
      return list
    }
    out.byItem = buildItemEntries()

    state.codexIndex = out
    return out
  }

  function codexLevel(min, max){ return min === max ? 'Lv' + min : 'Lv' + min + '-' + max }

  /*
   * 把繁体字换成简体，好让简体键盘也能搜到。
   *
   * 汉化包用的是繁体（戰士 / 骷髏騎士 / 獵人），而大多数人用简体输入。
   * 快照自带 charMap（由生成器按数据里出现过的字生成），这里把「用户输入」和
   * 「数据里的名字」都规范化到简体再比。方向只做繁 -> 简：查得到的字必然在
   * 表里，反过来把简体变成繁体反而会碰到一对多（干 <- 乾/幹）。
   */
  function codexFold(text){
    if (!text) return ''
    var codex = codexData()
    var map = codex && codex.charMap
    if (!map) return String(text).toLowerCase()
    var out = ''
    for (var i = 0; i < text.length; i++){
      var ch = text.charAt(i)
      out += (map[ch] || ch)
    }
    return out.toLowerCase()
  }

  /*
   * 当前视图下过滤结果。
   *
   * 搜索跨视图：搜的是地名而当前在「按怪物」，或者反过来，都会自动切过去。
   * 早先只在当前视图里过滤，于是搜「黑咒迷宫」在按怪物视图下是空的——用户看到
   * 的就是"搜不到"，而他并不知道要先切视图。查询词本身就能说明该看哪一边。
   * 掉落物名称也参与匹配（见 codexIndex 里的 itemText）。
   */
  function matchesItemName(text, needle){
    if (!needle || !text) return false
    return codexFold(text).indexOf(needle) >= 0
  }

  /** 掉落物名称显示成「中文 日文」；没译文时退回日文。 */
  function itemPair(named, fallbackId){
    if (!named) return fallbackId
    var zh = named.zh || ''
    var ja = named.ja || ''
    if (zh === '') return ja || named.en || fallbackId
    return ja === '' || ja === zh ? zh : zh + ' ' + ja
  }

  /** 一张掉落表的小胶囊，例如「優質白骨 上質の白骨 80% ×1-3」。 */
  function dropChipsHtml(table, codex){
    var html = ''
    for (var i = 0; i < table.items.length; i++){
      var item = table.items[i]
      var named = codex.itemNames ? codex.itemNames[item[0]] : null
      html += '<span class="numChip">' + esc(itemPair(named, item[0])) + ' <b>' + esc(chanceText(item[3])) + '</b>'
      if (item[1] !== item[2]) html += ' ×' + esc(item[1]) + '-' + esc(item[2])
      html += '</span>'
    }
    return html
  }

  function codexRows(){
    var codex = codexData()
    if (!codex) return []
    var index = codexIndex()
    var needle = codexFold(state.codexQuery.trim())

    function matches(entries, itemsOnly){
      if (needle === '') return entries.slice()
      return entries.filter(function(entry){
        var row = entry.row
        if (entry.id.toLowerCase().indexOf(needle) >= 0) return true
        if (row.zh && codexFold(row.zh).indexOf(needle) >= 0) return true
        if (row.ja && row.ja.toLowerCase().indexOf(needle) >= 0) return true
        if (row.en && row.en.toLowerCase().indexOf(needle) >= 0) return true
        /* 掉落物也算命中：玩家常常是拿着一个素材找"去哪刷"。
           但在「按物品」视图里，条目本身就是物品，上面几句已经覆盖，
           不该再拿 itemText 去匹配（那是另一套含义）。 */
        if (!itemsOnly && matchesItemName(entry.itemText, needle)) return true
        return false
      })
    }

    var isItemView = state.codexView === 'item'
    var pool = isItemView ? index.byItem : (state.codexView === 'stage' ? index.byStage : index.byMonster)
    var rows = matches(pool, isItemView)
    /* 跨视图只在「按怪物 ↔ 按地点」之间做：「按物品」是一个独立入口，
       而且它只按物品名匹配，自动切过去或切出来都会让人莫名其妙。 */
    if (!isItemView && needle !== '' && rows.length === 0){
      var otherView = state.codexView === 'stage' ? 'monster' : 'stage'
      var otherHits = matches(otherView === 'stage' ? index.byStage : index.byMonster, false)
      if (otherHits.length > 0){
        state.codexView = otherView
        renderCodexTabs()
        rows = otherHits
      }
    }

    var sort = state.codexSort
    if (isItemView){
      var itemRows = rows
      /* 来源类型筛选：掉落 / 采集 / 商店 / 兑换 */
      var wantKind = state.codexItemKind
      if (wantKind && wantKind !== 'all'){
        itemRows = itemRows.filter(function (entry){
          return entry.kinds.indexOf(wantKind) >= 0
        })
      }
      itemRows.sort(function(a, b){
        var an = a.row.zh || a.row.ja || a.row.en || a.id
        var bn = b.row.zh || b.row.ja || b.row.en || b.id
        if (sort === 'name') return an.localeCompare(bn, 'zh')
        if (sort === 'level') return String(a.id).localeCompare(String(b.id), 'zh')
        return (b.sourceCount - a.sourceCount) || an.localeCompare(bn, 'zh')
      })
      return itemRows
    }
    var dict = state.codexView === 'stage' ? codex.stages : codex.monsters
    rows.sort(function(a, b){
      if (sort === 'name') return codexName(dict, a.id, a.id).localeCompare(codexName(dict, b.id, b.id), 'zh')
      if (sort === 'level') return (b.max - a.max) || (a.min - b.min)
      return (b.n - a.n) || 0
    })
    return rows
  }

  /* 掉落率：上游这一列多数是 0..1 的小数（含 1，即 100%），少数直接是 100
     （已是百分比）。单位必须推断而不是假定——一律乘 100 会让 100 变 10000%，
     而把 1 当百分比又会把 100% 读成 1%。分界取 1.5，上游没有落在这中间的取值。 */
  function chanceText(value){
    var chance = Number(value)
    if (!isFinite(chance) || chance <= 0) return '0%'
    return chance <= 1.5 ? String(Math.round(chance * 1000) / 10) + '%' : String(chance) + '%'
  }

  /**
   * 掉落，**按地点对齐**。
   *
   * 掉落表本身是按地点区分的（同一只怪在不同地点可能是不同的表：骷髅骑士 36 个地点
   * 对应 6 种组合），所以把掉落摊成一大坨会丢掉"在哪掉什么"。详情里每个地点一行、
   * 右边就是该地点的掉落——玩家要回答的正是"去哪个点刷这样东西"。
   * 具体拼装在 codexDetailHtml 里（它是唯一调用方）。
   */

  /**
   * 服务器切换行。
   *
   * 三个服务器的互动地图各自声明了数据源，所以它们的内容是分开取的；这里让玩家
   * 明确选择看哪一份，并把「数据源」写出来——否则同一个怪物在两个服掉的东西不同，
   * 会以为是数据错了。
   */
  /**
   * 频道（玩法变体）切换行。
   *
   * 一个服务器的互动地图可能提供多份生成点数据（Revival 有普通 / Boss Rush / 联动 /
   * 自定义四份），它们不是服务器频道，而是四种玩法，怪物与掉落都不同。只有多于一份时
   * 才显示这一行。
   */
  function renderCodexVariants(){
    var host = el('codexVariants')
    if (!host) return
    var variants = codexVariants()
    if (!variants || codexKeys(variants).length < 2){ host.innerHTML = ''; host.style.display = 'none'; return }
    host.style.display = ''
    var current = codexVariantKey()
    var html = '<span class="codexServerLabel">玩法</span>'
    /* 「全部频道」放在最前面：不选它就只能看到一个频道的东西，而物品来源里的
       Boss Rush / 联动 / 自定义掉落是按频道过滤的，玩家需要能一眼看全。 */
    html += '<div class="job' + (state.codexVariant === 'all' ? ' on' : '') +
            '" data-variant="all">全部频道</div>'
    for (var key in variants){
      if (!Object.prototype.hasOwnProperty.call(variants, key)) continue
      var v = variants[key]
      html += '<div class="job' + (key === current ? ' on' : '') + '" data-variant="' + esc(key) + '">' +
              esc(v.label) + '<span class="codexVariantCount">' + v.stats.spots + '</span></div>'
    }
    host.innerHTML = html
  }

  function renderCodexServers(){
    var host = el('codexServers')
    if (!host) return
    var servers = codexServers()
    if (!servers) { host.innerHTML = ''; return }
    var current = codexServerKey()
    var html = '<span class="codexServerLabel">服务器</span>'
    for (var key in servers){
      if (!Object.prototype.hasOwnProperty.call(servers, key)) continue
      html += '<div class="job' + (key === current ? ' on' : '') + '" data-server="' + esc(key) + '">' +
              esc(servers[key].label) + '</div>'
    }
    html += '<span class="codexServerSource">' + esc((servers[current] && servers[current].declaredIn) || '') + '</span>'
    host.innerHTML = html
  }

  function renderCodexTabs(){
    var host = el('codexTabs')
    if (!host) return
    renderCodexServers()
    renderCodexVariants()
    var views = [['monster', '按怪物'], ['stage', '按地点'], ['item', '按物品']]
    /* 排序项随视图变：「生成点」「等级」对物品没有意义，物品按「来源数 / 名称」排。 */
    var sorts = state.codexView === 'item'
      ? [['spots', '来源数'], ['name', '名称']]
      : [['spots', '生成点'], ['level', '等级'], ['name', '名称']]
    /* 切换视图后当前排序可能已经不存在（物品视图没有「等级」），归一化到一个
       有效值，否则标签栏会没有任何高亮、排序也退化成默认行为。 */
    var sortOk = false
    for (var s = 0; s < sorts.length; s++) if (sorts[s][0] === state.codexSort) sortOk = true
    if (!sortOk) state.codexSort = 'spots'
    var html = ''
    for (var i = 0; i < views.length; i++){
      html += '<div class="job' + (state.codexView === views[i][0] ? ' on' : '') + '" data-view="' + views[i][0] + '">' + views[i][1] + '</div>'
    }
    for (var j = 0; j < sorts.length; j++){
      html += '<div class="job' + (state.codexSort === sorts[j][0] ? ' on' : '') + '" data-csort="' + sorts[j][0] + '">' + sorts[j][1] + '</div>'
    }
    /* 物品视图再加一行来源筛选：掉落只是来源之一，采集/商店/兑换/合成/强化各自可单独看 */
    if (state.codexView === 'item'){
      var kinds = [['all', '全部来源'], ['drop', '掉落'], ['gather', '采集'],
                   ['shop', '商店'], ['exchange', '兑换'],
                   ['craft', '合成'], ['gradeup', '强化']]
      html += '<span class="codexFilterLabel">来源</span>'
      for (var f = 0; f < kinds.length; f++){
        html += '<div class="job' + (state.codexItemKind === kinds[f][0] ? ' on' : '') +
                '" data-ikind="' + kinds[f][0] + '">' + kinds[f][1] + '</div>'
      }
    }
    host.innerHTML = html
  }

  /** 掉落率区间文本：同一个物品在不同来源可能不同，取最小-最大。 */
  function chanceRange(values){
    var min = null
    var max = null
    for (var i = 0; i < values.length; i++){
      var value = Number(values[i])
      if (!isFinite(value) || value <= 0) continue
      if (min === null || value < min) min = value
      if (max === null || value > max) max = value
    }
    if (min === null) return '—'
    return min === max ? chanceText(min) : chanceText(min) + '-' + chanceText(max)
  }

  /**
   * 「按物品」视图：一个物品一行，来源分四类（掉落/采集/商店/兑换）。
   *
   * 这里不复用怪物/地点的行结构：那一套是「一个实体 + 它关联的实体」，而这里
   * 主体是物品、关联有两类（怪物和地点），而且没有等级概念。
   */
  /** 来源类型的显示名。 */
  var ITEM_KIND_LABEL = { drop: '掉落', gather: '采集', shop: '商店', exchange: '兑换',
                          craft: '合成', gradeup: '强化' }

  /*
   * 商店结算用的货币。
   *
   * 数值取自 Arrowgene 服务端的 WalletType 枚举（Arrowgene.Ddon.Shared/Model/WalletType.cs）。
   * Shop.json 只给一个数字，不给名字，所以 #100 那种编号对玩家没有意义——至少要把
   * 「用什么买」和「这家店有多少商品」说清楚。
   */
  var WALLET_LABEL = {
    0: '无', 1: '金币', 2: '裂隙点数', 3: '血之宝珠', 4: '银票',
    5: '黄金宝石', 6: '租赁点', 7: 'JP 重置', 8: 'CP 重置', 9: '高阶宝珠',
    10: '领地点数', 11: '冒险通行证', 12: '定制服务票', 13: '黑咒迷宫重置券',
    14: '金龙印', 15: '银龙印', 16: '红龙印',
  }

  function walletLabel(code){
    if (code === null || code === undefined) return ''
    return WALLET_LABEL[code] || ('货币 #' + code)
  }

  /**
   * 当前筛选下这个物品有哪些来源类型。
   *
   * 选了「商店」就只返回 ['shop']——列表卡片、表格行、展开详情**全都**要走这里，
   * 否则点了商店，卡片上还是「掉落 1 采集 2 商店 1」并排显示，筛选等于没做。
   */
  function activeKinds(entry){
    var want = state.codexItemKind
    var out = []
    for (var k in ITEM_KIND_LABEL){
      if (!Object.prototype.hasOwnProperty.call(ITEM_KIND_LABEL, k)) continue
      if (want && want !== 'all' && k !== want) continue
      if ((entry.counts[k] || 0) > 0) out.push(k)
    }
    return out
  }

  /** 当前筛选下的来源条数（全部来源时就是 sourceCount）。 */
  function activeSourceCount(entry){
    var ks = activeKinds(entry)
    var n = 0
    for (var i = 0; i < ks.length; i++) n += entry.counts[ks[i]] || 0
    return n
  }

  /** 当前筛选下的来源行文本，按 ITEM_KIND_LABEL 的顺序拼。 */
  function activeLines(entry, limit){
    var ks = activeKinds(entry)
    var out = []
    for (var i = 0; i < ks.length; i++){
      var ls = entry.lines[ks[i]] || []
      for (var j = 0; j < ls.length; j++){
        out.push(ls[j])
        if (limit && out.length >= limit) return out
      }
    }
    return out
  }

  function itemKindChips(entry){
    var html = ''
    var ks = activeKinds(entry)
    for (var i = 0; i < ks.length; i++){
      html += '<span class="numChip">' + ITEM_KIND_LABEL[ks[i]] + ' <b>' + entry.counts[ks[i]] + '</b></span>'
    }
    return html
  }

  /**
   * 一个物品的展开内容：按来源类型分组，最多列 40 条。
   *
   * 跟随顶部的来源筛选：选了「商店」就只列商店，不然筛选等于没做——用户点了商店，
   * 展开还是掉落+采集+商店全都有。
   */
  function itemSourcesHtml(entry){
    var html = '<div class="itemSources">'
    var total = 0
    var want = state.codexItemKind
    for (var k in ITEM_KIND_LABEL){
      if (!Object.prototype.hasOwnProperty.call(ITEM_KIND_LABEL, k)) continue
      if (want && want !== 'all' && k !== want) continue
      var list = entry.lines[k] || []
      if (list.length === 0) continue
      html += '<div class="itemSourceGroup"><span class="itemSourceKind">' + ITEM_KIND_LABEL[k] +
              '</span><span class="itemSourceList">'
      for (var i = 0; i < list.length && i < 40; i++) html += '<span class="numChip">' + esc(list[i]) + '</span>'
      if (list.length > 40) html += '<span class="tag">…还有 ' + (list.length - 40) + ' 条</span>'
      html += '</span></div>'
      total += list.length
    }
    if (total === 0) html += '<span class="tag">没有记录到来源</span>'
    html += '</div>'
    return html
  }

  /*
   * 「按物品」视图：一个物品一行，来源**不止掉落**——还有采集、商店、兑换。
   *
   * 不复用怪物/地点的行结构：那一套是「一个实体 + 它关联的实体」，而这里主体是物品、
   * 来源分四类，也没有等级概念。来源多的时候行里放不下，所以做成可展开。
   */
  function renderCodexItems(rows){
    var codex = codexData()
    var cardHtml = ''
    var table = '<table class="wide"><thead><tr>'
    table += '<th>物品</th><th>日文原名</th><th class="num">来源数</th>'
    table += '<th>来源类型</th><th>主要来源</th>'
    table += '</tr></thead><tbody>'
    for (var i = 0; i < rows.length; i++){
      var entry = rows[i]
      var row = entry.row || {}
      var open = state.codexOpen === ('item:' + entry.id)
      /* 卡片视图 */
      cardHtml += '<div class="skill codexCard codexItemCard' + (open ? ' on' : '') + '" data-codex="item:' + esc(entry.id) + '">'
      cardHtml += '<div class="skillName">' + esc(entry.label || itemPair(row, entry.id)) + '</div>'
      cardHtml += '<div class="skillNums">' + itemKindChips(entry) +
                  '<span class="numChip">来源 <b>' + activeSourceCount(entry) + '</b></span></div>'
      cardHtml += '<div class="skillNote">' + esc(activeLines(entry, 3).join('、')) + '</div>'
      if (open) cardHtml += itemSourcesHtml(entry)
      cardHtml += '</div>'
      /* 表格视图 */
      var kinds = []
      var aks = activeKinds(entry)
      for (var ka = 0; ka < aks.length; ka++) kinds.push(ITEM_KIND_LABEL[aks[ka]] + ' ' + entry.counts[aks[ka]])
      var firstLines = activeLines(entry, 1)
      var first = firstLines.length ? firstLines[0] : ''
      table += '<tr class="' + (open ? 'on' : '') + '" data-codex="item:' + esc(entry.id) + '">'
      /* 行里只放第一条来源，容易让人以为只有这一个；全部来源挂 title，悬停可见 */
      var allLines = activeLines(entry, 0)
      for (var k3 in ITEM_KIND_LABEL){
        if (!Object.prototype.hasOwnProperty.call(ITEM_KIND_LABEL, k3)) continue
        var ls = entry.lines[k3] || []
        for (var li = 0; li < ls.length; li++) allLines.push(ITEM_KIND_LABEL[k3] + '：' + ls[li])
      }
      table += '<td title="' + esc(allLines.join('\n')) + '">' +
               esc(entry.label || row.zh || row.ja || row.en || entry.id) + '</td>'
      table += '<td>' + esc(row.ja || '') + '</td>'
      table += '<td class="num">' + entry.sourceCount + '</td>'
      table += '<td>' + esc(kinds.join(' · ')) + '</td>'
      table += '<td class="codexPlaces">' + esc(first) + '</td>'
      table += '</tr>'
      if (open){
        table += '<tr class="codexDetailRow" data-codex-close="item:' + esc(entry.id) +
                 '"><td colspan="5">' + itemSourcesHtml(entry) + '</td></tr>'
      }
    }
    table += '</tbody></table>'
    el('codexList').innerHTML = rows.length === 0 ? '<div class="empty">没有匹配的物品</div>' : cardHtml
    var host = el('codexTable')
    if (host) host.innerHTML = rows.length === 0 ? '' : table
  }

  function renderCodex(){
    if (!codexData()) return
    renderCodexTabs()
    var codex = codexData()
    var rows = codexRows()
    if (state.codexView === 'item'){
      /*
       * 物品有 1694 种，一次渲染全部在手机上会明显卡（每次按键都重建上千行），
       * 所以和技能表一样分块：先给 300 条，要更多自己点。
       */
      var shown = rows.slice(0, state.codexItemLimit)
      renderCodexItems(shown)
      if (rows.length > shown.length){
        var more = document.createElement('div')
        more.className = 'moreRow'
        more.innerHTML = '<button type="button" data-imore="1">显示更多（已列 ' +
          shown.length + ' / ' + rows.length + '）</button>'
        el('codexList').appendChild(more)
      }
      var stats2 = codex.stats || {}
      /* 「共 N 种」要用来源数据的总数：itemNames 那份只有掉落表涉及的 429 种，
         拿它当总数会把 1694 说成 429。 */
      var allItems = (codex.itemSources && codex.itemSources.items)
        ? codexKeys(codex.itemSources.items).length
        : rows.length
      if (el('codexMeta')) el('codexMeta').textContent =
        '筛出 ' + rows.length + ' 种 / 有来源记录 ' + allItems + ' 种 · ' +
        (stats2.drops || 0) + ' 张掉落表 · ' + (stats2.spots || 0) + ' 条生成记录 · 来源含掉落/采集/商店/兑换'
      return
    }
    var isMonster = state.codexView !== 'stage'
    var html = ''
    for (var i = 0; i < rows.length; i++){
      var entry = rows[i]
      var label = isMonster ? codexName(codex.monsters, entry.id, entry.id) : codexName(codex.stages, entry.id, entry.id)
      var ids = isMonster ? codexKeys(entry.places) : codexKeys(entry.kinds)
      var others = []
      for (var k = 0; k < ids.length; k++){
        /* 出现地点带日文原文；按地点看时列的是怪物，怪物名已有独立列，不重复贴 */
        others.push(isMonster ? placeText(ids[k], ids[k]) : codexName(codex.monsters, ids[k], ids[k]))
      }
      var open = state.codexOpen === (state.codexView + ':' + entry.id)
      html += '<div class="skill codexCard' + (open ? ' on' : '') + '" data-codex="' + esc(state.codexView + ':' + entry.id) + '">'
      html += '<div class="skillName">' + esc(label) + '<span class="ja">' + esc(entry.row.ja || '') + '</span></div>'
      html += '<div class="skillNums">'
      html += '<span class="numChip">等级 <b>' + esc(codexLevel(entry.min, entry.max)) + '</b></span>'
      html += '<span class="numChip">' + (isMonster ? '地点' : '怪物') + ' <b>' + ids.length + '</b></span>'
      html += '<span class="numChip">生成点 <b>' + entry.n + '</b></span>'
      html += '</div>'
      html += '<div class="skillNote">' + (isMonster ? '出现地点：' : '出现怪物：') + esc(others.join('、')) + '</div>'
      /* 展开内容就长在这张卡片里；早先写到页面底部的独立面板再 scrollIntoView，
         实测点第一行会把视口甩出 19471 px。 */
      if (open) html += codexDetailHtml(state.codexView + ':' + entry.id)
      html += '</div>'
    }
    el('codexList').innerHTML = rows.length === 0 ? '<div class="empty">没有匹配的怪物或地点</div>' : html

    var host = el('codexTable')
    if (host){
      var table = '<table class="wide"><thead><tr>'
      table += '<th>' + (isMonster ? '怪物' : '地点') + '</th><th>日文原名</th>'
      table += '<th>' + (isMonster ? '出现地点' : '出现怪物') + '</th>'
      table += '<th class="num">等级</th><th class="num">' + (isMonster ? '地点数' : '怪物数') + '</th><th class="num">生成点</th>'
      table += '</tr></thead><tbody>'
      for (var t = 0; t < rows.length; t++){
        var item = rows[t]
        var name = isMonster ? codexName(codex.monsters, item.id, item.id) : codexName(codex.stages, item.id, item.id)
        var refs = isMonster ? codexKeys(item.places) : codexKeys(item.kinds)
        var refNames = []
        for (var r = 0; r < refs.length; r++){
          refNames.push(isMonster ? placeText(refs[r], refs[r]) : codexName(codex.monsters, refs[r], refs[r]))
        }
        var isOpen = state.codexOpen === (state.codexView + ':' + item.id)
        /* 「按地点」时把游戏坐标跟在名字后面（怪物/物品没有坐标）。 */
        var coord = !isMonster ? coordText(item.id) : ''
        table += '<tr class="' + (isOpen ? 'on' : '') + '" data-codex="' + esc(state.codexView + ':' + item.id) + '">'
        table += '<td>' + esc(name) +
                 (coord ? ' <span class="codexCoord">' + esc(coord) + '</span>' : '') + '</td>'
        table += '<td>' + esc(item.row.ja || '') + '</td>'
        table += '<td class="codexPlaces">' + esc(refNames.join('、')) + '</td>'
        table += '<td class="num">' + esc(codexLevel(item.min, item.max)) + '</td>'
        table += '<td class="num">' + refs.length + '</td><td class="num">' + item.n + '</td>'
        table += '</tr>'
        /* 详情紧跟在那一行下面，不跳到页面别处 */
        if (isOpen){
          table += '<tr class="codexDetailRow" data-codex-close="' + esc(state.codexView + ':' + item.id) +
                   '"><td colspan="6">' + codexDetailHtml(state.codexView + ':' + item.id) + '</td></tr>'
        }
      }
      table += '</tbody></table>'
      host.innerHTML = rows.length === 0 ? '' : table
    }

    var stats = codex.stats || {}
    if (el('codexMeta')) el('codexMeta').textContent = rows.length + ' 行 · ' + (stats.monsters || 0) + ' 种怪物 · ' + (stats.locations || 0) + ' 个地点 · ' + (stats.spots || 0) + ' 条生成记录 · 译名来自汉化包'
  }

  /**
   * 地点的游戏坐标，形如「亞克謝蘭大陸 X:268 Y:751」。
   *
   * 就是游戏地图右下角显示的那两个数（前面加所在大陆）。数据由 build-coords.py 从
   * edelarrow 地图项目的 map_params/connections/gatherPoints 按 map.js 的公式算出来，
   * 314 个地点有；没有的返回空串——宁可空着，不猜。
   */
  function coordText(id){
    var codex = codexData()
    var c = (codex && codex.coords) || null
    if (!c || !c.coords) return ''
    var xy = c.coords[String(id)]
    if (!xy) return ''
    var conti = (c.continent || {})[String(id)] || ''
    return (conti ? conti + ' ' : '') + 'X:' + xy[0] + ' Y:' + xy[1]
  }

  /**
   * 地点名 + 游戏坐标。用在所有「出现地点」的地方（怪物列表、详情里的掉落表等），
   * 不只「按地点」那张表——否则同一个地名在别处看到就没有坐标，等于没做。
   * 不带坐标的地点原样返回名字。
   */
  function placeText(id, fallback){
    var name = codexName((codexData() || {}).stages, id, fallback == null ? id : fallback)
    var coord = coordText(id)
    return coord ? name + '（' + coord + '）' : name
  }

  /** 一行的展开内容；返回空串表示这一行没有可展开的东西。 */
  function codexDetailHtml(key){
    if (!codexData() || !key) return ''
    var codex = codexData()
    var parts = key.split(':')
    /* 物品的展开内容由 itemSourcesHtml 负责，这里没有通用详情 */
    if (parts[0] === 'item') return ''
    var isMonster = parts[0] !== 'stage'
    var id = parts.slice(1).join(':')
    var index = codexIndex()
    var list = isMonster ? index.byMonster : index.byStage
    var entry = null
    for (var i = 0; i < list.length; i++) if (list[i].id === id){ entry = list[i]; break }
    if (entry === null) return ''

    /*
     * 整个详情区域都是"收起"的点击目标（data-codex-close 挂在这一层）。
     *
     * 详情可能比滚动框还高（骷髏騎士 173 个地点），滚到哪都能随手一点就关掉，
     * 不用再滚回原来那一行。这里不用按钮：点哪儿都算，和点原行收起是一回事。
     */
    var html = '<div class="detail" data-codex-close="' + esc(key) + '">'
    /*
     * 这一格是「怪物 X · N 个地点」，给它 detailTitle 让它吸在表头下面。
     * 详情可能有几百行（骷髏騎士 173 个地点），滚到中间时标题早就滚走了，
     * 光看掉落数据根本不知道这是谁的详情。
     */
    html += '<div class="detailGrid detailTitle">'
    html += '<div class="kv"><span class="kvKey">' + (isMonster ? '怪物' : '地点') + '</span><span class="kvVal">'
    html += esc(isMonster ? codexName(codex.monsters, id, id) : codexName(codex.stages, id, id))
    html += ' <span class="tag">' + esc(entry.row.ja || '') + '</span>'
    /*
     * 同一地点会有多条生成记录（不同的生成点、经验值、掉落表 ID），直接逐条画
     * 出来就是一屏的重复行（骷髏騎士 的 雷斯塔尼亞 连着出现两三次）。
     *
     * 按**渲染后的那一行**去重，而不是按字段：有的记录掉落表 ID 不同、内容却
     * 一模一样，按字段判会留下看着重复的行。玩家眼里一样的东西就只该出现一次。
     */
    var dropRowHtml = function (spot){
      var where = isMonster ? placeText(spot.s, spot.s) : namePair(codex.monsters, spot.m, spot.m)
      var tables = (spot.d || []).filter(function (tid){ return tid > 0 && codex.drops[String(tid)] })
      var h = '<div class="dropRow">'
      h += '<span class="dropPlace">' + esc(where) + ' <span class="dropLv">' + esc(codexLevel(spot.min, spot.max)) + '</span></span>'
      h += '<span class="dropItems">'
      if (tables.length === 0){
        h += '<span class="tag">无掉落表</span>'
      } else {
        for (var k = 0; k < tables.length; k++) h += dropChipsHtml(codex.drops[String(tables[k])], codex)
      }
      h += '</span></div>'
      return h
    }

    var uniq = []
    var seenRow = {}
    var sortedSpots = entry.rows.slice().sort(function(a, b){ return (a.min - b.min) || 0 })
    for (var si = 0; si < sortedSpots.length; si++){
      var sp = sortedSpots[si]
      var rowH = dropRowHtml(sp)
      if (seenRow[rowH]) continue
      seenRow[rowH] = 1
      uniq.push({ spot: sp, html: rowH })
    }

    html += '<span class="tag">' + String(uniq.length) + ' 个地点</span></span></div>'
    /* 地点的话把游戏坐标也列出来（地图右下角那种），有就显示、没有就不显示 */
    if (!isMonster){
      var coord = coordText(id)
      if (coord){
        html += '<div class="kv"><span class="kvKey">坐标</span><span class="kvVal codexCoord">' +
                esc(coord) + '</span></div>'
      }
    }
    html += '</div>'
    /*
     * 地点与掉落同一行、左右对齐：掉落表本来就是按地点分的，分开两栏会丢掉
     * "这个点掉什么"。行已经在上面渲染并去重过了。
     */
    html += '<div class="dropTable">'
    for (var j = 0; j < uniq.length; j++) html += uniq[j].html
    html += '</div>'
    html += '<div class="foot" style="margin-top:8px"><div class="footRow"><span>数据来源</span><span>' + esc(codex.legend || '') + '</span></div></div>'
    html += '</div>'
    return html
  }

  function onCodexClick(event){
    var target = event.target
    if (!target || !target.closest) return
    /*
     * 点详情区域 = 收起（整个详情块都挂 data-codex-close）。
     * 详情里的可编辑值除外——点它是想改中文，不该把详情关掉。
     */
    var closeNode = target.closest('[data-codex-close]')
    if (closeNode && !target.closest('[data-cell]') && !target.closest('.editable')){
      var closeKey = closeNode.getAttribute('data-codex-close')
      var closeRow = findCodexRow(closeKey)
      /* reveal：从详情里收起时把那一行带回视口，不然用户不知道自己被带到哪了 */
      if (closeRow) toggleCodexRow(closeRow, true)
      else { state.codexOpen = null; renderCodex() }
      return
    }
    var viewNode = target.closest('[data-view]')
    if (viewNode){
      state.codexView = viewNode.getAttribute('data-view')
      state.codexOpen = null
      renderCodex()
      return
    }
    /* 切玩法变体：生成点/掉落表整套换掉，索引也要重建 */
    var variantNode = target.closest('[data-variant]')
    if (variantNode){
      var nextVariant = variantNode.getAttribute('data-variant')
      if (nextVariant !== state.codexVariant){
        state.codexVariant = nextVariant
        state.codexIndex = null
        state.codexOpen = null
      }
      renderCodex()
      return
    }
    /* 切服务器：生成点/掉落表整套换掉，索引必须重建（缓存的 id 只对上一个服有效） */
    var serverNode = target.closest('[data-server]')
    if (serverNode){
      var nextServer = serverNode.getAttribute('data-server')
      if (nextServer !== state.codexServer){
        state.codexServer = nextServer
        state.codexVariant = null
        state.codexIndex = null
        state.codexOpen = null
      }
      renderCodex()
      return
    }
    var sortNode = target.closest('[data-csort]')
    if (sortNode){
      state.codexSort = sortNode.getAttribute('data-csort')
      renderCodex()
      return
    }
    /* 来源类型筛选（物品视图） */
    var kindNode = target.closest('[data-ikind]')
    if (kindNode){
      state.codexItemKind = kindNode.getAttribute('data-ikind')
      state.codexOpen = null
      state.codexItemLimit = 300
      renderCodex()
      return
    }
    /* 物品视图的「显示更多」 */
    if (target.closest('[data-imore]')){
      state.codexItemLimit += 300
      renderCodex()
      return
    }
    var rowNode = target.closest('[data-codex]')
    if (rowNode){
      toggleCodexRow(rowNode)
    }
  }

  /*
   * 展开/收起一行，同时保持这一行在屏幕上的位置不变。
   *
   * 展开的内容长在被点行的下面，把这一行自己往下挤——实测同一行在视口里会下滑
   * 38~300px，看起来就像"点一下页面跳到下面去了"。页面本身其实没有被滚走。
   *
   * 两个坑：
   *   1. 必须选主行 tr[data-codex]；只写 [data-codex] 会匹配到详情行，算出来的
   *      基准点直接偏掉。
   *   2. 不能只靠 scrollBy——浏览器的滚动锚定会在 innerHTML 重建时自己调滚动，
   *      实测请求 -495 却只移动了一部分还被反向拉。所以先临时关掉 overflow-anchor，
   *      再用 scrollTo 精确落位。
   */
  /**
   * 某个元素所在的内滚动框（没有就返回 null）。
   *
   * 图鉴与技能的列表现在是 overflow:auto 的滚动框，所以"内容变高变矮"时被撑动的
   * 是框，不是页面。
   */
  function scrollBoxOf(node){
    var p = node ? node.parentElement : null
    while (p && p !== document.body && p !== document.documentElement){
      var cs = getComputedStyle(p)
      if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) return p
      p = p.parentElement
    }
    return null
  }

  /**
   * 把元素滚回它原来的视口位置（补偿它上方内容的高度变化）。
   *
   * 关键是找对滚动对象：行在滚动框里时要调**框的 scrollTop**。早先这里一律调
   * window.scrollTo，框内的位移根本没被抵消，反而把整页推走——表现就是"展开一个
   * 再点另一个，页面被顶上去"。
   */
  function scrollBack(node, anchorTop){
    if (!node || anchorTop === null || anchorTop === undefined) return
    var delta = node.getBoundingClientRect().top - anchorTop
    if (Math.abs(delta) <= 1) return
    var box = scrollBoxOf(node)
    if (box) box.scrollTop += delta
    else window.scrollTo(0, window.scrollY + delta)
  }

  /**
   * 展开/收起一行。
   *
   * reveal=true 用于「从详情里点收起」：那时主行可能已经滚到视口外（详情自己是个
   * 滚动框，用户在里面翻到一半就点收起），按"保持主行原位"补偿只会把列表甩到一个
   * 用户不认识的位置。这种情况改成把那一行带进视口——他知道自己收的是哪一行。
   */
  function toggleCodexRow(node, reveal){
    var key = node.getAttribute('data-codex')
    if (key === null) return
    var mainRow = findCodexRow(key)
    if (!mainRow) return
    /*
     * 锚点取「该行的顶边」。用 bottom 是错的：行高随展开/收起变化，bottom 会跟着
     * 变，于是补偿量里混进了行高差——实测关闭时该行被往上顶 56~169px，行越高偏得
     * 越多。保持 top 不动才符合视觉直觉：点开的行留在原地，只在它下面长内容。
     */
    var anchorTop = mainRow.getBoundingClientRect().top
    var next = state.codexOpen === key ? null : key
    var root = document.documentElement
    var previousAnchor = root.style.overflowAnchor
    root.style.overflowAnchor = 'none'
    state.codexOpen = next
    renderCodex()
    requestAnimationFrame(function(){
      if (reveal){
        var shown = findCodexRow(key)
        /* 最小移动：行在视口外才滚，滚到刚好进来 */
        if (shown && shown.scrollIntoView) shown.scrollIntoView({ block: 'nearest' })
      } else {
        /* 补两次：第一次修主位移，第二次收掉布局在该帧之后才定型的残余 */
        scrollBack(findCodexRow(key), anchorTop)
      }
      requestAnimationFrame(function(){
        if (!reveal) scrollBack(findCodexRow(key), anchorTop)
        root.style.overflowAnchor = previousAnchor
      })
    })
  }

  /*
   * 找一行图鉴元素。
   *
   * 同一个 key 在 DOM 里有两个元素：宽屏的表格行和窄屏的卡片，其中一个
   * display:none。直接 querySelector 会撞上隐藏的那个，getBoundingClientRect()
   * 全返回 0——早先就是拿这个 0 当锚点，于是"补偿"补了个寂寞，用户看到的跳动
   * 一直没被修掉。所以挑第一个真正可见的。
   */
  function findCodexRow(key){
    var nodes = document.querySelectorAll('[data-codex="' + key + '"]')
    for (var i = 0; i < nodes.length; i++){
      var rect = nodes[i].getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) return nodes[i]
    }
    return nodes.length > 0 ? nodes[0] : null
  }

  function mountCodex(){
    if (!codexData()) return
    renderCodex()
    var box = el('codexSearch')
    if (box) box.addEventListener('input', function(event){
      state.codexQuery = event.target.value
      /* 换了搜索词就回到第一屏：否则上个词翻到 900 条，新词只剩 3 条会看着像空的 */
      state.codexItemLimit = 300
      renderCodex()
    })
    var host = el('codexList')
    if (host) host.addEventListener('click', onCodexClick)
    var wide = el('codexTable')
    if (wide) wide.addEventListener('click', onCodexClick)
    var tabs = el('codexTabs')
    if (tabs) tabs.addEventListener('click', onCodexClick)
    /* 服务器与玩法切换各自独立一行，都要单独绑（漏绑就是"点了没反应"） */
    var servers = el('codexServers')
    if (servers) servers.addEventListener('click', onCodexClick)
    var variants = el('codexVariants')
    if (variants) variants.addEventListener('click', onCodexClick)
  }

  function renderJobs(){
    var list = boot.jobs
    var html = ''
    for (var i = 0; i < list.length; i++){
      html += '<div class="job' + (list[i].zh === state.job ? ' on' : '') + '" data-job="' + esc(list[i].zh) + '">' + esc(list[i].zh) + '</div>'
    }
    el('jobs').innerHTML = html
  }

  /** 当前职业、按搜索词过滤、按当前排序键排好的行。两种视图共用。 */
  function visibleRows(){
    var job = currentJob()
    if (job === null) return null
    var rows = (job.summaryRows || []).slice()
    var needle = state.query.trim().toLowerCase()
    if (needle !== ''){
      rows = rows.filter(function(r){
        return (r.ja || '').toLowerCase().indexOf(needle) >= 0
          || (r.zh || '').toLowerCase().indexOf(needle) >= 0
          || noteText(r).toLowerCase().indexOf(needle) >= 0
          || (r.note || '').toLowerCase().indexOf(needle) >= 0
      })
    }
    if (state.sort === 'name'){
      rows.sort(function(a, b){ return String(a.ja || '').localeCompare(String(b.ja || ''), 'ja') })
    } else {
      rows.sort(function(a, b){
        var av = firstNumber(a[state.sort]), bv = firstNumber(b[state.sort])
        var aok = av !== null && isFinite(av), bok = bv !== null && isFinite(bv)
        if (!aok && !bok) return 0
        if (!aok) return 1
        if (!bok) return -1
        return bv - av
      })
    }
    return { job: job, rows: rows }
  }

  /** 备注单元格的内容，卡片和表格共用。 */
  function noteHtml(r){
    var shown = noteText(r)
    if (shown !== '') return esc(shown) + (r.noteEdited ? ' <span class="tag ok">改</span>' : '')
    if ((r.note || '') !== '') return '<span class="pending">待译</span>'
    return ''
  }

  /** 技时间：能取出数字就统一成「1.08s」这种形式。注释里也不能用反引号，见文件头说明。 */
  function castText(r){
    var secs = firstNumber(r.cast)
    return secs === null ? esc(r.cast || '—') : fmt(secs, 2) + 's'
  }

  function renderSkills(){
    var view = visibleRows()
    if (view === null){ el('skills').innerHTML = '<div class="empty">没有职业数据</div>'; return }
    var rows = view.rows

    var html = ''
    for (var i = 0; i < rows.length; i++){
      var r = rows[i]
      var isOpen = state.selected !== null && (state.selected.ja === r.ja || state.selected.zh === r.zh)
      var note = noteHtml(r)
      html += '<div class="skill' + (isOpen ? ' on' : '') + '" data-ja="' + esc(r.ja) + '" data-zh="' + esc(r.zh) + '" data-note="' + esc(r.note || '') + '">'
      html += '<div class="skillName">' + esc(r.zh || r.ja) + '<span class="ja">' + esc(r.ja) + '</span></div>'
      html += '<div class="skillNums">'
      html += '<span class="numChip">DPS <b>' + esc(r.dps || '—') + '</b></span>'
      html += '<span class="numChip">倍率 <b>' + esc(r.mult || '—') + '</b></span>'
      html += '<span class="numChip">技时间 <b>' + castText(r) + '</b></span>'
      html += '</div>'
      if (note !== '') html += '<div class="skillNote">' + note + '</div>'
      if ((r.note || '') !== '') html += '<div class="noteHint">点这里可改备注</div>'
      /* 详情内联在这张卡片里，不再写到页面底部（和图鉴一个做法） */
      if (isOpen) html += detailHtml()
      html += '</div>'
    }
    el('skills').innerHTML = rows.length === 0 ? '<div class="empty">没有匹配的技能</div>' : html
    el('jobMeta').textContent = view.job.zh + ' · ' + rows.length + ' 行 · 详表 ' + (view.job.details || []).length + ' 张'
  }

  /**
   * 宽屏表格。
   *
   * 手机上卡片好用，307 行、五个数值列在电脑上还是表格好扫。两边用同一份
   * 数据与同一套排序，靠 CSS 媒体查询决定显示哪个——所以不存在"某一边没更新"。
   */
  function renderTable(){
    var view = visibleRows()
    var host = el('skillsTable')
    if (host === null) return
    if (view === null){ host.innerHTML = ''; return }
    var rows = view.rows

    var caret = function(key){ return state.sort === key ? ' <span class="caret">▼</span>' : '' }
    var html = '<table class="wide"><thead><tr>'
    html += '<th class="sortable" data-sort="name">技能' + caret('name') + '</th>'
    html += '<th class="sortable num" data-sort="mult">倍率合计' + caret('mult') + '</th>'
    html += '<th class="sortable num" data-sort="cast">技时间' + caret('cast') + '</th>'
    html += '<th class="sortable num" data-sort="dps">DPS 性能' + caret('dps') + '</th>'
    html += '<th>备注（点一下可改）</th>'
    html += '</tr></thead><tbody>'
    for (var i = 0; i < rows.length; i++){
      var r = rows[i]
      var isOpen = state.selected !== null && (state.selected.ja === r.ja || state.selected.zh === r.zh)
      html += '<tr class="' + (isOpen ? 'on' : '') + '" data-ja="' + esc(r.ja) + '" data-zh="' + esc(r.zh) + '" data-note="' + esc(r.note || '') + '">'
      html += '<td class="skillName">' + esc(r.zh || r.ja)
      if (r.zh && r.zh !== r.ja) html += '<span class="ja">' + esc(r.ja) + '</span>'
      html += '</td>'
      html += '<td class="num">' + esc(r.mult || '—') + '</td>'
      html += '<td class="num">' + castText(r) + '</td>'
      html += '<td class="num">' + esc(r.dps || '—') + '</td>'
      html += '<td class="skillNote">' + noteHtml(r) + '</td>'
      html += '</tr>'
      /* 详情紧跟在那一行下面（和图鉴一样），不跳到页面底部 */
      if (isOpen) html += '<tr class="skillDetailRow"><td colspan="5">' + detailHtml() + '</td></tr>'
    }
    html += '</tbody></table>'
    host.innerHTML = rows.length === 0 ? '<div class="empty">没有匹配的技能</div>' : html
  }

  /** 两种视图一起刷新，避免只更新一个导致切屏时看到旧数据。 */
  function renderList(){
    renderSkills()
    renderTable()
  }

  function blockHtml(cells){
    var html = ''
    for (var i = 0; i < cells.length; i++){
      var c = cells[i]
      var label = c.zhLabel || c.label || ''
      var shown = cellText(c)
      var raw = cellSource(c)
      if (shown === '' && raw === '') continue
      html += '<div class="kv"><span class="kvKey">' + esc(label) + '</span>'
      html += '<span class="kvVal' + (raw !== '' ? ' editable' : '') + '"'
      if (raw !== '') html += ' data-cell="' + esc(raw) + '" data-label="' + esc(c.label || '') + '"'
      html += '>' + (shown === '' ? '<span class="pending">待译</span>' : esc(shown)) + (c.valueEdited ? ' <span class="tag ok">改</span>' : '') + '</span></div>'
    }
    return html
  }

  /**
   * 技能详情的 HTML。
   *
   * 只生成字符串、不写 DOM：详情现在内联在技能行（或卡片）下面，由 renderTable /
   * renderSkills 插进去——和图鉴一致。以前它是写到页面底部的 #detail 面板，点一下
   * 那一行会被撑下去，看起来像"跳到下面"。
   */
  function detailHtml(){
    if (state.selected === null) return ''
    var job = currentJob()
    if (job === null) return ''
    var names = [state.selected.ja, state.selected.zh]
    var rows = (job.details || []).filter(function(d){ return names.indexOf(d.ja) >= 0 || names.indexOf(d.zh) >= 0 })
    if (rows.length === 0){
      var base = String(state.selected.ja || '').split('+')[0].replace(/【.*?】/g, '').replace(/[（(].*?[)）]/g, '').replace(/\s+/g, '')
      rows = (job.details || []).filter(function(d){
        var l = String(d.ja || '').replace(/\s+/g, ''), r = String(d.zh || '').replace(/\s+/g, '')
        return base !== '' && (l.indexOf(base) === 0 || r.indexOf(base) === 0)
      })
    }
    /* 整个详情区域就是收起目标（不用按钮，点哪儿都算） */
    var html = '<div class="skillDetailBody" data-skill-close="1">'
    if (rows.length === 0){
      html += '<div class="empty">这个技能没有独立详表（只有汇总行）。</div>'
    } else {
      for (var i = 0; i < rows.length; i++){
        html += blockHtml(rows[i].cells || []) + blockHtml(rows[i].attributes || []) + blockHtml(rows[i].detail || [])
      }
    }
    html += '</div>'
    return html
  }

  function renderDetail(){
    /* 详情已内联到技能行下面，页面底部不再有独立面板；这里只负责清掉旧内容 */
    var host = el('detail')
    if (host) host.innerHTML = ''
  }

  /**
   * 技能行按 data-ja 找，只挑**真正可见**的那个。
   *
   * 和 findCodexRow 同一个坑：同名技能行有两份——手机卡片在 #skills、宽屏表格行在
   * #skillsTable，其中一个 display:none。谁先被 querySelector 撞上就可能是隐藏的，
   * rect 全返回 0，拿它当锚点算出来的补偿量就是错的（实测技能行被顶走 406px，
   * diag 里 freshTop=0 就是证据）。
   */
  function findSkillRow(key){
    if (key === null || key === undefined) return null
    var visible = function (nodes){
      for (var i = 0; i < nodes.length; i++){
        var rect = nodes[i].getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return nodes[i]
      }
      return nodes.length > 0 ? nodes[0] : null
    }
    var table = visible(document.querySelectorAll('#skillsTable tbody tr[data-ja="' + key + '"]'))
    if (table !== null) return table
    return visible(document.querySelectorAll('#skills .skill[data-ja="' + key + '"]'))
  }

  /**
   * 展开/收起技能详表，同时保持被点的那一行在屏幕上的位置不变。
   *
   * 详表面板在页面底部，展开和收起都会让它下面的内容整体移动，于是被点的行相对
   * 视口滑动，看起来就是"点一下跳到下面"。锚点用**行的顶边**：bottom 会随行高变，
   * 补偿量里会混进行高差（图鉴那边实测关闭时被顶走 56~169px 就是这么来的）。
   * 开和关都要补——之前只在展开时补，收起那一半漏了。
   */
  function renderDetailKeeping(row, reveal){
    var anchorTop = row ? row.getBoundingClientRect().top : null
    var key = row ? row.getAttribute('data-ja') : null
    var root = document.documentElement
    var previousAnchor = root.style.overflowAnchor
    /* 补偿期间必须关掉滚动锚定：它会在 innerHTML 重建时自己调滚动，和补偿抢位置
       （之前实测请求 -495、实际没走到，就是它干的）。 */
    root.style.overflowAnchor = 'none'
    /* 两个容器都要刷：手机看 #skills 卡片、宽屏看 #skillsTable 表格。
       只调 renderList 会让宽屏表格不更新——选中态没跟上，补偿也就量错了对象
       （实测技能行被顶走 406/1218px 就是这么来的）。 */
    renderList(); renderTable(); renderDetail()
    if (anchorTop === null || key === null){ root.style.overflowAnchor = previousAnchor; return }
    requestAnimationFrame(function(){
      var fresh = findSkillRow(key)
      /* reveal：从详表里点收起时，那一行可能已在视口外，带回来（最小移动），
         而不是按"保持原位"补偿——那样会把列表甩到用户不认识的地方 */
      if (reveal && fresh && fresh.scrollIntoView) fresh.scrollIntoView({ block: 'nearest' })
      else scrollBack(fresh, anchorTop)
      root.style.overflowAnchor = previousAnchor
    })
  }

  /* ------------------------------------------------------------ 在线人数 */

  /*
   * 在线人数的来源。
   *
   * Revival 的接口只允许 live.ddon.org 自己读取，访客浏览器直连会被 CORS 拦。
   * 电脑版和 DSH 插件是在服务端取数所以不受影响；网站版靠 worker/index.js 那个
   * 代理拿到同样的数据。本地文件版没有服务端可用，只能直连并接受取不到。
   *
   * 每张卡片自己带副标题与官网链接，不再有独立的「官网入口」区块——
   * 电脑版和插件的布局就是这样，链接跟着服务器走比单列一排更好找。
   */
  var NOTES = [
    { id: 'legacy', label: 'LegacyDDON', subtitle: 'legacyddon.com · 现代化重制',
      url: 'https://legacyddon.com/rpc/status', type: 'worlds', site: boot.links.legacy,
      links: [['官网', boot.links.legacy], ['公告', boot.links.legacyNews], ['地图', boot.links.legacyMap],
              ['物品检索', boot.links.legacyItemSearch], ['板任务', boot.links.legacyBoardQuests],
              ['日文 wiki', boot.links.legacyJpWiki]] },
    { id: 'rising', label: 'Dogma Rising', subtitle: 'dogmarising.netlify.app · 新私服',
      url: 'https://dogmarising.netlify.app/.netlify/functions/status', type: 'single', site: boot.links.rising,
      links: [['官网', boot.links.rising], ['Live News（Discord 实时）', boot.links.risingNews],
              ['怎么玩', boot.links.risingHowToPlay], ['地图', boot.links.risingMap], ['Discord', boot.links.risingDiscord]] },
  ]
  if (boot.hosted){
    NOTES.unshift({ id: 'revival', label: 'DDON Revival', subtitle: 'live.ddon.org · 最大私服',
      url: '/api/revival', type: 'proxy', site: boot.links.revival,
      links: [['官网', boot.links.revival], ['排行榜', boot.links.revivalLeaderboard],
              ['官方 Wiki', boot.links.revivalWiki], ['怎么玩', boot.links.revivalHowToPlay]] })
  }
  /* 取不到时这张卡片仍然要出现（说明原因），所以单独记下它的位置 */
  var REVIVAL_INDEX = boot.hosted ? 0 : -1

  /* 资料与社区：不属于任何一台服务器，收在页面底部一行小链接里 */
  var RESOURCE_LINKS = [
    ['DDON-DPS研究所 Wiki（技能表来源）', boot.links.wiki],
    ['Nexus Mods', boot.links.mods],
  ]

  function legacyRows(payload){
    if (!Array.isArray(payload)) return []
    return payload.map(function(r){
      if (!r || typeof r !== 'object') return null
      var players = statusCount(r.LoginNum)
      var capacity = statusCount(r.MaxLoginNum)
      return { name: String(r.Name || 'World'), brief: String(r.Brief || '').trim(), players: players,
               capacity: capacity, traffic: String(r.TrafficName || '').trim(),
               address: String(r.Addr || ''), port: Number(r.Port) || 0 }
    })
  }

  function statusCount(value){
    if (typeof value !== 'number' && typeof value !== 'string') return null
    if (typeof value === 'string' && value.trim() === '') return null
    var number = Number(value)
    return Number.isSafeInteger(number) && number >= 0 ? number : null
  }

  /** 一张卡片的链接行；没有链接就返回空串。 */
  function cardLinks(links){
    if (!links || links.length === 0) return ''
    var html = '<div class="chipRow">'
    for (var i = 0; i < links.length; i++){
      if (!links[i][1]) continue
      html += '<a class="chip" href="' + esc(links[i][1]) + '" target="_blank" rel="noreferrer">' + esc(links[i][0]) + ' ↗</a>'
    }
    return html + '</div>'
  }

  /** 一行「键 值」的元信息，与插件的 ddonHub_meta 同一版式。 */
  function metaRow(key, value){
    if (!value) return ''
    return '<div class="meta"><span class="metaKey">' + esc(key) + '</span><span>' + value + '</span></div>'
  }

  function renderLive(boxes){
    var html = ''
    for (var i = 0; i < boxes.length; i++){
      var b = boxes[i]
      /*
       * 卡片的链接行原样渲染，不做取舍。
       *
       * 这里曾经调用过 links.shift()，本意是"官网已经在副标题里出现了，别重复"。
       * 但那是渲染层替用户删数据——插件的每张卡片第一项就是官网，去掉反而少了一个入口。
       */
      var links = b.links || []

      html += '<div class="card" data-id="' + esc(b.id || '') + '"><div class="cardHead">'
      html += '<span class="cardName">' + esc(b.label) + '</span>'
      html += '<span class="cardSub">' + esc(b.subtitle || '') + '</span>'
      html += b.online === null ? '<span class="tag err">取不到</span>' : '<span class="tag ok">实时</span>'
      html += '</div>'

      if (b.online === null){
        html += '<div class="cardSub">' + esc(b.note || '读取失败') + '</div>'
      } else {
        html += '<div><span class="big">' + esc(String(b.online)) + '</span><span class="unit">人在线</span></div>'
        if (b.chips && b.chips.length > 0){
          html += '<div class="chipRow">'
          for (var k = 0; k < b.chips.length; k++) html += '<span class="barChip">' + b.chips[k] + '</span>'
          html += '</div>'
        }
        if (b.meta && b.meta.length > 0){
          for (var m = 0; m < b.meta.length; m++) html += metaRow(b.meta[m][0], b.meta[m][1])
        }
        if (b.note) html += metaRow(b.noteKey || '上游更新于', esc(b.note))
      }
      html += cardLinks(links)
      html += '</div>'
    }
    /*
     * Revival 卡片在两种模式下都要出现——早先网站版把它整张删了，结果看起来像
     * "少了一个私服、数据不全"。
     *
     * 网站版走 /api/revival 代理，能拿到数字（电脑版和插件也是服务端取数，不受 CORS 限制）；
     * 本地文件版没有服务端可用，只能直连，因此这张卡片用来说明取不到的原因。
     */
    if (REVIVAL_INDEX < 0){
      html += '<div class="card"><div class="cardHead">'
      html += '<span class="cardName">DDON Revival</span><span class="cardSub">live.ddon.org · 最大私服</span>'
      html += '<span class="tag warn">要用电脑版</span></div>'
      html += '<div class="cardSub">它的接口只允许自家网页读取（CORS），本页取不到。技能表不受影响，照常可查。</div>'
      html += cardLinks([['官网', boot.links.revival], ['排行榜', boot.links.revivalLeaderboard],
                         ['官方 Wiki', boot.links.revivalWiki], ['怎么玩', boot.links.revivalHowToPlay]])
      html += '</div>'
    }
    el('live').innerHTML = html
  }

  /**
   * 服务器公告快照。
   *
   * 条目是构建时抓的快照（build/fetch-news.js），页面显示抓取时间。
   * 电脑版和插件运行时抓取，因此结果可能与这份快照不同。
   */
  function renderNews(){
    var host = el('news')
    if (host === null) return
    var news = boot.news || { entries: [], errors: [], fetchedAt: '' }
    var entries = news.entries || []
    var html = '<div class="card">'
    html += '<div class="cardHead"><span class="cardName">公告快照</span>'
    html += '<span class="spacer" style="flex:1 1 auto"></span>'
    html += '<span class="cardSub">' + (news.fetchedAt ? new Date(news.fetchedAt).toLocaleString() + ' 抓取' : '') + '</span></div>'
    if (entries.length === 0){
      html += '<div class="cardSub">本次构建没有取到公告' + ((news.errors && news.errors.length > 0) ? '：' + esc(news.errors.join('；')) : '') + '。各服务器的入口在下面「私服在线」的卡片里。</div>'
    } else {
      html += '<div class="newsList">'
      for (var i = 0; i < entries.length; i++){
        var e = entries[i]
        html += '<a class="newsItem" href="' + esc(e.url) + '" target="_blank" rel="noreferrer">'
        html += '<span class="newsDate">' + esc(e.date || '') + '</span>'
        html += '<span class="newsSrc">' + esc(e.sourceLabel || '') + '</span>'
        html += '<span class="newsBody2"><b>' + esc(e.title || '') + '</b>'
        if (e.summary && e.summary !== e.title) html += '<span class="newsSum">' + esc(e.summary) + '</span>'
        html += '</span></a>'
      }
      html += '</div>'
    }
    html += '</div>'
    host.innerHTML = html
  }

  /*
   * 资料与社区。
   *
   * 各服务器自己的入口已经放进对应卡片的链接行（与电脑版、插件一致），
   * 所以这里只剩不属于任何一台服务器的两个：技能表的来源 wiki，和 Mod 站。
   * 它们落在页脚那一行，不再单独占一个区块。
   */
  function renderLinks(){
    var host = el('links')
    if (host === null) return
    var html = ''
    for (var i = 0; i < RESOURCE_LINKS.length; i++){
      if (!RESOURCE_LINKS[i][1]) continue
      if (html !== '') html += '　'
      html += '<a class="chip" href="' + esc(RESOURCE_LINKS[i][1]) + '" target="_blank" rel="noreferrer">' + esc(RESOURCE_LINKS[i][0]) + ' ↗</a>'
    }
    host.innerHTML = html
  }

  /* 各卡片共用的底：标签、副标题、官网链接组，取到数字后再补 chips / meta。 */
  function baseBox(n, note){
    return { id: n.id, label: n.label, subtitle: n.subtitle, online: null, links: n.links, site: n.site, note: note }
  }

  function fetchLive(){
    /*
     * 按 NOTES 的顺序收结果，不能按谁先返回谁排前面。
     *
     * 早先是 boxes.push(box)，于是卡片顺序取决于三个接口的响应速度——
     * 同一份页面刷新几次可能看到 Revival / Legacy / Dogma，也可能看到
     * Revival / Dogma / Legacy。用下标写入就固定了顺序。
     */
    var boxes = new Array(NOTES.length)
    var pending = NOTES.length
    renderLive(NOTES.map(function(n){ return baseBox(n, '读取中…') }))
    NOTES.forEach(function(n, index){
      var done = function(box){ boxes[index] = box; pending -= 1; if (pending === 0) renderLive(boxes.slice()) }
      fetch(n.url, { cache: 'no-store' }).then(function(r){
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      }).then(function(payload){
        if (n.type === 'worlds'){
          var rows = legacyRows(payload)
          if (rows.length === 0 || rows.some(function(r){ return !r || r.players === null })) throw new Error('接口没有有效世界人数数据')
          var total = rows.reduce(function(s, r){ return s + r.players }, 0)
          if (!Number.isSafeInteger(total)) throw new Error('世界人数总和超出有效范围')
          var box = baseBox(n)
          box.online = total
          /* 与插件同一版式：世界 / 服务器 / 负载 各一行 */
          box.meta = [
            ['世界', rows.map(function(r){
              return esc(r.name + r.brief.replace(/^World\s*/i, ' ')) + ' · ' + r.players + (r.capacity === null ? '' : '/' + r.capacity) + ' 人'
            }).join('　')],
          ]
          var first = rows[0]
          if (first && first.address){
            box.meta.push(['服务器', '<span class="mono">' + esc(first.address + (first.port ? ':' + first.port : '')) + '</span>'])
          }
          var traffic = rows.map(function(r){ return r.traffic }).filter(function(t){ return t !== '' })
          if (traffic.length > 0) box.meta.push(['负载', esc(traffic.join('　'))])
          done(box)
        } else if (n.type === 'proxy'){
          /* Worker 代理已经校验过形状，这里只取总数与各频道 */
          if (!payload || payload.ok !== true) throw new Error((payload && payload.error) || '代理返回失败')
          var online = payload.online
          if (!Number.isSafeInteger(online) || online < 0) throw new Error('代理没有返回有效人数')
          var channels = payload.channels
          if (!Array.isArray(channels) || channels.length === 0 || channels.some(function(c){
            return !c || !Number.isSafeInteger(c.channel) || c.channel <= 0 || !Number.isSafeInteger(c.players) || c.players < 0
          })) throw new Error('代理没有返回完整频道人数数据')
          var channelTotal = channels.reduce(function(s, c){ return s + c.players }, 0)
          if (!Number.isSafeInteger(channelTotal) || channelTotal !== online) throw new Error('频道人数明细与总人数不一致')
          var box2 = baseBox(n)
          box2.online = online
          box2.chips = channels.map(function(c){ return 'CH' + c.channel + ' <b>' + c.players + '</b>' })
          done(box2)
        } else {
          var online2 = payload && payload.online
          if (!Number.isSafeInteger(online2) || online2 < 0) throw new Error('接口里没有有效的 online 人数')
          var box3 = baseBox(n)
          box3.online = online2
          if (payload.updated) box3.note = payload.updated
          done(box3)
        }
      }).catch(function(e){
        /* 代理不可用时要说清原因：Revival 的接口只允许自家网页读取，这个页面靠
           服务端代理才拿得到；代理挂了就只剩浏览器直连，那必然被 CORS 拦。
           只显示一句 "HTTP 404" 看不出这层意思。 */
        var note = e.message
        if (n.type === 'proxy'){
          note = '取不到（' + e.message + '）——它的接口只允许自家网页读取，本页靠服务端代理取数'
        }
        var box4 = baseBox(n, note)
        box4.noteKey = n.type === 'proxy' ? '取数失败' : '读取失败'
        done(box4)
      })
    })
  }

  /* ------------------------------------------------------------ 编辑 */

  function beginEdit(host, current, onSave){
    if (state.editing !== null){ renderList() }
    state.editing = true
    var wrap = document.createElement('div')
    wrap.className = 'editing'
    var input = document.createElement('input')
    input.value = current
    input.setAttribute('enterkeyhint', 'done')
    var ok = document.createElement('button'); ok.textContent = '保存'
    var no = document.createElement('button'); no.textContent = '取消'
    wrap.appendChild(input); wrap.appendChild(ok); wrap.appendChild(no)
    host.innerHTML = ''
    host.appendChild(wrap)
    input.focus()
    var finished = false
    function finish(save){
      if (finished) return
      finished = true
      state.editing = null
      if (save) { onSave(input.value); saveStore() }
      renderList(); renderDetail()
    }
    ok.addEventListener('click', function(e){ e.stopPropagation(); finish(true) })
    no.addEventListener('click', function(e){ e.stopPropagation(); finish(false) })
    input.addEventListener('keydown', function(e){
      if (e.key === 'Enter'){ e.preventDefault(); finish(true) }
      else if (e.key === 'Escape'){ e.preventDefault(); finish(false) }
    })
  }

  function exportEdits(){
    var text = JSON.stringify(store, null, 2)
    var name = 'ddon-hub-notes-' + new Date().toISOString().slice(0, 10) + '.json'
    try {
      var blob = new Blob([text], { type: 'application/json' })
      var a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = name
      document.body.appendChild(a); a.click(); document.body.removeChild(a)
      toast('已导出 ' + name)
    } catch(e){
      toast('导出失败，可手动复制：' + text.slice(0, 120), true)
    }
  }

  function importEdits(file){
    var reader = new FileReader()
    reader.onload = function(){
      try {
        var parsed = JSON.parse(String(reader.result))
        store.notes = parsed.notes || {}
        store.cells = parsed.cells || {}
        saveStore(); renderList(); renderDetail(); renderFooter()
        toast('已导入 ' + editedCount() + ' 条改动')
      } catch(e){ toast('文件格式不对：' + e.message, true) }
    }
    reader.readAsText(file)
  }

  /* ------------------------------------------------------------ 事件 */

  document.addEventListener('click', function(event){
    var t = event.target
    var inEditor = t.closest && t.closest('.editing')
    /*
     * 正在编辑时，点到编辑框以外的地方应当关掉编辑框——但这**不能吃掉这次点击**。
     * 之前的写法在这里直接 return，于是关编辑框用掉了第一次点击，排序按钮要点两下才生效。
     * 现在只清状态，然后继续按点击目标正常处理。
     *
     * 注意：这段注释也在这个模板字符串里面，所以正文里不能出现反引号——
     * 一个反引号就会把 JS 提前闭合，生成出来的文件脚本全废。
     */
    if (state.editing !== null && !inEditor){ state.editing = null }

    /*
     * 技能详表里的任意位置 = 收起。
     *
     * 详表内联在那一行下面，可能比滚动框还高——滚到底想关掉时，不该再要求用户滚回
     * 原来的行去点它。所以整块详表都是收起目标（不用按钮）。里面的可编辑值除外。
     */
    if (t.closest && t.closest('[data-skill-close]') && !t.closest('[data-cell]') && !t.closest('.editable')){
      var closingRow = findSkillRow(state.selected === null ? null : state.selected.ja)
      state.selected = null
      state.editing = null
      /* reveal：从详表里收起时把那一行带回视口 */
      if (closingRow) renderDetailKeeping(closingRow, true)
      else { renderList(); renderTable(); renderDetail() }
      return
    }

    /*
     * 职业标签和排序按钮都用 .job 这个类做样式。判断顺序很重要：
     * 排序按钮同样匹配 closest('.job')，所以必须先判排序——否则点排序会走到
     * 「切职业」那条分支里，列表看起来变了（其实换的是职业），排序和职业都不对。
     */
    var sortNode = t.closest ? t.closest('.sortChip') : null
    if (sortNode){ state.sort = sortNode.getAttribute('data-sort'); renderSort(); renderList(); return }

    /* 宽屏表格的表头也能点着排序，和上面的筛选按钮效果一样 */
    var thNode = t.closest ? t.closest('th.sortable') : null
    if (thNode){ state.sort = thNode.getAttribute('data-sort'); renderSort(); renderList(); return }

    var jobNode = t.closest ? t.closest('.job') : null
    if (jobNode){ state.job = jobNode.getAttribute('data-job'); state.selected = null; state.editing = null; renderJobs(); renderSort(); renderList(); renderDetail(); return }

    if (t.id === 'closeDetail'){
      /* 收起同样要补偿：详表缩回去会把被点的行往上顶 */
      var closingKey = state.selected === null ? null : state.selected.ja
      state.selected = null
      renderDetailKeeping(findSkillRow(closingKey))
      return
    }
    if (t.id === 'refresh'){ fetchLive(); toast('已刷新在线人数'); return }
    if (t.id === 'export'){ exportEdits(); return }

    /*
     * 备注：手机上点备注文字或下面那行提示，宽屏上点表格里那一格。
     * 两者的共同祖先是带 data-note 的元素——手机上它是 .skill 卡片，宽屏上是 <tr>，
     * 所以用 closest('[data-note]') 一次覆盖两种视图。
     */
    var card = t.closest ? t.closest('[data-note]') : null
    var hitNote = t.closest ? t.closest('.skillNote') : null
    var hitHint = t.closest ? t.closest('.noteHint') : null
    if ((hitNote || hitHint) && card){
      event.stopPropagation()
      var src = card.getAttribute('data-note') || ''
      if (src === ''){ toast('这条没有原文，无法作为键保存', true); return }
      var host = hitNote || card.querySelector('.skillName') || card
      var job = currentJob()
      var row = null
      for (var i = 0; i < (job.summaryRows || []).length; i++) if ((job.summaryRows[i].note || '') === src){ row = job.summaryRows[i]; break }
      beginEdit(host, row ? noteText(row) : '', function(value){
        if (value.trim() === '') delete store.notes[src]
        else store.notes[src] = value.trim()
        renderFooter()
      })
      return
    }

    var cellNode = t.closest ? t.closest('.kvVal.editable') : null
    if (cellNode){
      event.stopPropagation()
      var source = cellNode.getAttribute('data-cell') || ''
      var label = cellNode.getAttribute('data-label') || ''
      var skill = state.selected === null ? '' : state.selected.ja
      var job2 = currentJob()
      beginEdit(cellNode, cellNode.textContent.indexOf('待译') >= 0 ? '' : cellNode.textContent.replace(/改\s*$/, '').trim(), function(value){
        var key = cellKey(job2 ? job2.ja : '', skill, label, source)
        if (value.trim() === '') delete store.cells[key]
        else store.cells[key] = value.trim()
        renderFooter()
      })
      return
    }

    /*
     * 展开技能详表：手机点卡片，宽屏点表格行。
     *
     * 必须限定在技能区里。早先这里只写 closest('.skill, tbody tr')，而怪物图鉴
     * 的每一行也是 tbody tr —— 点图鉴行会被当成技能行，data-ja/data-zh 取回 null，
     * 于是选中一个空技能并调 renderDetail()，那个面板一 scrollIntoView 就把视口
     * 甩到页面底部（实测 0 -> 20249 px）。表现就是"点有的怪物会跳过头"。
     */
    var card2 = t.closest ? t.closest('#skills .skill, #skillsTable tbody tr') : null
    if (card2){
      var ja = card2.getAttribute('data-ja'), zh = card2.getAttribute('data-zh')
      /* 开和关都走补偿版：详表撑开/收起都会让这一行相对视口滑动 */
      if (state.selected !== null && state.selected.ja === ja && state.selected.zh === zh) state.selected = null
      else state.selected = { ja: ja, zh: zh }
      renderDetailKeeping(card2)
      return
    }
  })
  document.addEventListener('input', function(event){
    if (event.target.id === 'search'){ state.query = event.target.value; renderList() }
  })

  el('importFile').addEventListener('change', function(event){
    if (event.target.files && event.target.files[0]) importEdits(event.target.files[0])
    event.target.value = ''
  })

  function renderSort(){
    var chips = [['dps','DPS'],['mult','倍率'],['cast','技时间'],['name','名称']]
    var html = ''
    for (var i = 0; i < chips.length; i++){
      /* 独立的类名 sortChip：早期版本复用 .job，导致点击时被"切职业"那条分支先接走 */
      html += '<div class="job sortChip' + (state.sort === chips[i][0] ? ' on' : '') + '" data-sort="' + chips[i][0] + '">' + chips[i][1] + '</div>'
    }
    el('sort').innerHTML = html
  }

  function renderFooter(){
    var edited = editedCount()
    var text = edited === 0
      ? '改动存在这台手机的浏览器里，清缓存会丢。'
      : '已改 ' + edited + ' 条，存在这台手机的浏览器里。'
    el('editState').textContent = text
  }

  /* ------------------------------------------------------------ 启动 */

  loadStore()
  renderJobs()
  renderSort()
  renderList()
  renderNews()
  renderLinks()
  renderFooter()
  /* ------------------------------------------------------------ 合成 / 强化 */

  /*
   * 合成与强化的两个列表。数据来自 craft.json（build-craft.py 生成）。
   *
   * 强化那边特别注意星级：链上的第 i 个状态就是 i 颗星，名字用「基础名 + ★」拼
   * （详见 labelFrom 的注释）。Wiki 把整条链都写成同一个名字，看着像原地升级。
   */
  var craftState = { q: '', cat: 'all', upQ: '', upCat: 'all' }

  function craftData(){ return boot.codex ? boot.codex.craft : null }

  /** 名称：成品/材料都可能是星级物品。 */
  function craftName(id){
    var d = craftData()
    var codex = codexData()
    return labelFrom((codex && codex.itemNames) || {},
                     (d && d.starOf) || {}, (d && d.starBase) || {}, id)
  }

  function matText(list){
    var parts = []
    for (var i = 0; i < (list || []).length; i++){
      parts.push(craftName(list[i][0]) + '×' + list[i][1])
    }
    return parts.length ? parts.join('　+　') : '—'
  }

  /** 分类筛选行。不选分类时按钮上带该分类的条数。 */
  function catRow(hostId, counts, current, allLabel){
    var host = el(hostId)
    if (!host) return
    var keys = []
    for (var k in counts) keys.push(k)
    keys.sort(function(a, b){ return a - b })
    if (keys.length < 2){ host.innerHTML = ''; host.style.display = 'none'; return }
    host.style.display = ''
    var html = '<span class="codexServerLabel">' + allLabel + '</span>'
    html += '<div class="job' + (current === 'all' ? ' on' : '') + '" data-ccat="all">全部</div>'
    for (var i = 0; i < keys.length; i++){
      html += '<div class="job' + (current === keys[i] ? ' on' : '') + '" data-ccat="' + esc(keys[i]) + '">' +
              esc(keys[i]) + '<span class="codexVariantCount">' + counts[keys[i]] + '</span></div>'
    }
    host.innerHTML = html
  }

  function renderCraft(){
    var d = craftData()
    var table = el('craftTable')
    var list = el('craftList')
    if (!d || !table || !list) return
    /* 和图鉴一样用 codexFold 做繁->简，简体输入才搜得到汉化包的繁体名 */
    var q = codexFold(craftState.q.trim())
    var counts = {}
    for (var c = 0; c < d.craft.length; c++) counts[d.craft[c].c] = (counts[d.craft[c].c] || 0) + 1

    var rows = []
    for (var i = 0; i < d.craft.length; i++){
      var r = d.craft[i]
      if (craftState.cat !== 'all' && String(r.c) !== craftState.cat) continue
      if (q !== ''){
        var hay = craftName(r.id)
        for (var m = 0; m < (r.m || []).length; m++) hay += ' ' + craftName(r.m[m][0])
        if (codexFold(hay).indexOf(q) < 0) continue
      }
      rows.push(r)
    }
    catRow('craftCats', counts, craftState.cat, '分类')

    /* 不分页：全部铺进滚动框，框内滚（和资料图鉴一致） */
    var shown = rows
    var t = '<table class="wide"><thead><tr>'
    t += '<th>成品</th><th class="num">产出</th><th>材料</th><th class="num">耗时</th>'
    t += '<th class="num">花费</th><th class="num">需等级</th>'
    t += '</tr></thead><tbody>'
    var cards = ''
    for (var j = 0; j < shown.length; j++){
      var row = shown[j]
      t += '<tr><td>' + esc(craftName(row.id)) + '</td>'
      t += '<td class="num">' + (row.n || 1) + '</td>'
      t += '<td>' + esc(matText(row.m)) + '</td>'
      t += '<td class="num">' + (row.t == null ? '—' : row.t + 's') + '</td>'
      t += '<td class="num">' + (row.cost == null ? '—' : row.cost) + '</td>'
      t += '<td class="num">' + (row.r == null ? '—' : row.r) + '</td></tr>'
      cards += '<div class="skill codexCard">'
      cards += '<div class="skillName">' + esc(craftName(row.id)) + '</div>'
      cards += '<div class="skillNote">' + esc(matText(row.m)) + '</div>'
      cards += '<div class="skillNums"><span class="numChip">产出 <b>' + (row.n || 1) + '</b></span>' +
               '<span class="numChip">耗时 <b>' + (row.t == null ? '—' : row.t + 's') + '</b></span>' +
               '<span class="numChip">花费 <b>' + (row.cost == null ? '—' : row.cost) + '</b></span>' +
               '<span class="numChip">需等级 <b>' + (row.r == null ? '—' : row.r) + '</b></span></div></div>'
    }
    t += '</tbody></table>'
    var wide = wideScreen()
    table.innerHTML = shown.length === 0 ? '<div class="empty">没有匹配的配方</div>' : t
    list.innerHTML = (wide || shown.length === 0) ? '' : cards
    el('craftMeta').textContent = '筛出 ' + rows.length + ' / 共 ' + d.craft.length + ' 条配方'
  }

  function renderUpgrade(){
    var d = craftData()
    var table = el('upTable')
    var list = el('upList')
    if (!d || !table || !list) return
    var q = codexFold(craftState.upQ.trim())
    var counts = {}
    for (var c = 0; c < d.gradeup.length; c++) counts[d.gradeup[c].c] = (counts[d.gradeup[c].c] || 0) + 1

    var rows = []
    for (var i = 0; i < d.gradeup.length; i++){
      var r = d.gradeup[i]
      if (craftState.upCat !== 'all' && String(r.c) !== craftState.upCat) continue
      if (q !== ''){
        var hay = craftName(r.f) + ' ' + craftName(r.t)
        for (var m = 0; m < (r.m || []).length; m++) hay += ' ' + craftName(r.m[m][0])
        if (codexFold(hay).indexOf(q) < 0) continue
      }
      rows.push(r)
    }
    catRow('upCats', counts, craftState.upCat, '分类')

    var shown = rows
    var t = '<table class="wide"><thead><tr>'
    t += '<th>物品</th><th>强化后</th><th>材料</th><th class="num">花费</th>'
    t += '</tr></thead><tbody>'
    var cards = ''
    for (var j = 0; j < shown.length; j++){
      var row = shown[j]
      var from = craftName(row.f), to = craftName(row.t)
      t += '<tr><td>' + esc(from) + '</td><td>' + esc(to) + '</td>'
      t += '<td>' + esc(matText(row.m)) + '</td>'
      t += '<td class="num">' + (row.cost == null ? '—' : row.cost) + '</td></tr>'
      cards += '<div class="skill codexCard">'
      cards += '<div class="skillName">' + esc(from) + ' → ' + esc(to) + '</div>'
      cards += '<div class="skillNote">' + esc(matText(row.m)) + '</div>'
      cards += '<div class="skillNums"><span class="numChip">花费 <b>' + (row.cost == null ? '—' : row.cost) + '</b></span>' +
               '<span class="numChip">目标 <b>' + esc(to) + '</b></span></div></div>'
    }
    t += '</tbody></table>'
    var wideUp = wideScreen()
    table.innerHTML = shown.length === 0 ? '<div class="empty">没有匹配的强化配方</div>' : t
    list.innerHTML = (wideUp || shown.length === 0) ? '' : cards
    el('upMeta').textContent = '筛出 ' + rows.length + ' / 共 ' + d.gradeup.length + ' 步强化'
  }

  /* ------------------------------------------------------------ 页面宽度 */

  /*
   * 右边缘的拖动手柄：改 --wrap-max，存 localStorage，双击回默认。
   *
   * 页宽用 CSS 变量而不是直接改样式，是因为 .wrap 的 max-width 写在 media query 里，
   * 变量能在不碰那条规则的情况下被覆盖。拖动时把页面 scrollY 也保住——宽度一变内容
   * 会重排，不钉住的话视口会自己跳走。
   */
  var WRAP_KEY = 'ddon-wrap-width'
  var WRAP_DEFAULT = 1500

  function applyWrapWidth(px){
    document.documentElement.style.setProperty('--wrap-max', px + 'px')
  }

  function mountWidthGrip(){
    var grips = []
    var gl = el('widthGripL')
    var gr = el('widthGripR')
    if (gl) grips.push(gl)
    if (gr) grips.push(gr)
    var tip = el('widthTip')
    if (grips.length === 0) return
    try {
      var saved = parseInt(window.localStorage.getItem(WRAP_KEY) || '', 10)
      if (saved >= 900) applyWrapWidth(saved)
    } catch (e) { /* 隐私模式下 localStorage 会抛，忽略即可 */ }
    var dragging = false
    var startY = 0
    var startScroll = 0
    var current = WRAP_DEFAULT
    var active = null
    var showTip = function(px){
      if (!tip) return
      tip.textContent = px + ' px'
      tip.classList.add('on')
    }
    var hideTip = function(){ if (tip) tip.classList.remove('on') }
    var widthFromX = function(clientX){
      /* .wrap 是居中的，所以宽度 = 鼠标到视口中心的距离 × 2（左右手柄同一套算法） */
      var half = Math.abs(clientX - window.innerWidth / 2)
      var w = Math.round(half * 2)
      var max = Math.max(900, window.innerWidth - 16)
      return Math.max(900, Math.min(w, max))
    }
    var onDown = function(grip, event){
      event.preventDefault()
      dragging = true
      active = grip
      startY = event.clientY
      startScroll = window.scrollY
      grip.classList.add('on')
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'ew-resize'
    }
    var onMove = function(event){
      if (!dragging) return
      current = widthFromX(event.clientX)
      applyWrapWidth(current)
      showTip(current)
      /* 宽度变了内容就重排，把滚动位置钉回拖动开始时那一处，免得视口乱跳 */
      var drift = (event.clientY - startY)
      window.scrollTo(0, startScroll + drift)
    }
    var onUp = function(){
      if (!dragging) return
      dragging = false
      if (active) active.classList.remove('on')
      active = null
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      hideTip()
      try { window.localStorage.setItem(WRAP_KEY, String(current)) } catch (e) {}
    }
    var reset = function(){
      try { window.localStorage.removeItem(WRAP_KEY) } catch (e) {}
      document.documentElement.style.removeProperty('--wrap-max')
      current = WRAP_DEFAULT
      showTip(WRAP_DEFAULT)
      window.setTimeout(hideTip, 700)
    }
    for (var i = 0; i < grips.length; i++){
      (function(grip){
        grip.addEventListener('mousedown', function(event){ onDown(grip, event) })
        grip.addEventListener('dblclick', reset)
        /* 触摸：手柄自带 touch-action:none，pointer 事件覆盖手指 */
        grip.addEventListener('pointerdown', function(event){
          if (event.pointerType !== 'touch') return
          onDown(grip, event)
        })
      })(grips[i])
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.addEventListener('pointermove', function(event){
      if (event.pointerType !== 'touch' || !dragging) return
      onMove(event)
    })
    document.addEventListener('pointerup', function(event){
      if (event.pointerType !== 'touch') return
      onUp()
    })
  }

  /**
   * 宽屏用表格、窄屏用卡片，另一个不生成 DOM。
   *
   * 只靠 CSS 隐藏的话，11060 条强化会生成两套节点（表格 + 卡片），DOM 直接翻倍、
   * 页面里的 ★ 能出现十一万次——白白占内存。所以按当前宽度只渲染要用的那一套。
   */
  function wideScreen(){
    return typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width:900px)').matches
      : window.innerWidth >= 900
  }

  function mountCraft(){
    var d = craftData()
    if (!d) return
    renderCraft()
    renderUpgrade()
    var box = el('craftSearch')
    if (box) box.addEventListener('input', function(){ craftState.q = box.value; renderCraft() })
    var ubox = el('upSearch')
    if (ubox) ubox.addEventListener('input', function(){ craftState.upQ = ubox.value; renderUpgrade() })
    var cats = el('craftCats')
    if (cats) cats.addEventListener('click', function(event){
      var node = event.target.closest ? event.target.closest('[data-ccat]') : null
      if (!node) return
      craftState.cat = node.getAttribute('data-ccat'); renderCraft()
    })
    var ucats = el('upCats')
    if (ucats) ucats.addEventListener('click', function(event){
      var node = event.target.closest ? event.target.closest('[data-ccat]') : null
      if (!node) return
      craftState.upCat = node.getAttribute('data-ccat'); renderUpgrade()
    })
    /* 跨过 900px 时要换另一套（表格 <-> 卡片），否则会看到空列表 */
    if (typeof window.matchMedia === 'function'){
      var mq = window.matchMedia('(min-width:900px)')
      var swap = function(){ renderCraft(); renderUpgrade() }
      if (mq.addEventListener) mq.addEventListener('change', swap)
      else if (mq.addListener) mq.addListener(swap)
    }
    el('legend').textContent = boot.legend
  }

  mountCodex()
  mountCraft()
  mountWidthGrip()
  el('legend').textContent = boot.legend
  el('captured').textContent = '技能表 ' + boot.capturedAt + ' 抓取'
  fetchLive()
})()
`

/* ------------------------------------------------------------------ document */

/**
 * Generate one self-contained page.
 *
 * Two callers share this: `main()` writes the phone file, and
 * `build/make-web.js` writes the hosted variant with `hosted: true`. Keeping one
 * generator means the two builds cannot drift.
 *
 * The same markup serves both, with one responsive breakpoint: a card list on
 * narrow screens and a sortable table on wide ones. An earlier version rendered
 * cards unconditionally, which made the website look like a phone app on a
 * desktop.
 *
 * @param options.hosted - true when the page will be served from an http(s) origin.
 *   Only changes wording; the content is identical, Revival card included.
 */
function buildPage(options) {
  const hosted = options.hosted === true
  const liveStatusNote = hosted
    ? 'LegacyDDON 与 Dogma Rising 由浏览器直连；DDON Revival 通过同源 /api/revival Worker 代理读取。静态托管若未配置本项目 Worker，Revival 会显示取数失败。查看在线人数需要联网。'
    : 'LegacyDDON 与 Dogma Rising 需要联网直连；DDON Revival 受 CORS 限制，本地文件无法读取。'
  const boot = {
    jobs: SNAPSHOT.jobs,
    legend: LEGEND,
    capturedAt: manifest.capturedAt,
    defaultJob: SNAPSHOT.jobs.some((job) => job.zh === '獵人') ? '獵人' : SNAPSHOT.jobs[0].zh,
    counts: manifest.counts,
    links: LINKS,
    news: NEWS,
    hosted,
    /* 怪物图鉴和技能表一样烘进页面，使图鉴可离线查；在线人数仍需网络。 */
    codex: CODEX,
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#14161a">
${
  /*
   * 这几个 meta 只对"存到手机里打开"有意义（Safari 的独立窗口与状态栏样式）。
   * 网站版不加：它是给浏览器打开的，带上这些会让 iOS 把它当成一个可安装的应用。
   * 标题同理——早先写死了"· 手机版"，网站版也照搬，浏览器标签上就一直显示手机版。
   */
  hosted
    ? '<title>DDON 资料站</title>'
    : '<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n<title>DDON 资料站 · 手机版</title>'
}
${ASSETS.favicon === null ? '' : `<link rel="icon" type="image/png" href="${ASSETS.favicon}">`}
${ASSETS.favicon === null || hosted ? '' : `<link rel="apple-touch-icon" href="${ASSETS.favicon}">`}
<style>${desktop.CSS}</style>
<style>${MOBILE_CSS}</style>
</head>
<body>
<div class="wrap">
  <div id="widthGripL" title="拖动调整页面宽度（双击重置为 1500）"></div>
  <div id="widthGripR" title="拖动调整页面宽度（双击重置为 1500）"></div>
  <div id="widthTip"></div>
  <header>
    ${ASSETS.crest === null ? '' : `<img class="crest" src="${ASSETS.crest}" alt="" width="26" height="26">`}
    <h1>DDON 资料站</h1>
    <span class="tag">${hosted ? '网站版 · 快照随部署更新' : '手机版 · 数据可离线查'}</span>
    <span class="tag" id="captured"></span>
    <span class="spacer"></span>
    <button type="button" id="refresh">刷新人数</button>
  </header>

  <h2>服务器公告</h2>
  <div class="grid" id="news"></div>

  <h2>私服在线</h2>
  <div class="grid" id="live"></div>

  <h2>资料图鉴 · 怪物 / 地点 / 物品</h2>
  <div class="jobs" id="codexServers"></div>
  <div class="jobs" id="codexVariants"></div>
  <input id="codexSearch" placeholder="查怪物或地点（中/日/英文，或 0x… 编号）">
  <div class="jobs" id="codexTabs"></div>
  <div class="toolbar"><span class="tag" id="codexMeta"></span></div>
  <div id="codexList"></div>
  <div id="codexTable" class="wideWrap"></div>

  <h2>合成配方 · 材料与耗时</h2>
  <input id="craftSearch" placeholder="查成品或材料（中/日/英文）">
  <div class="jobs" id="craftCats"></div>
  <div class="toolbar"><span class="tag" id="craftMeta"></span></div>
  <div id="craftList"></div>
  <div id="craftTable" class="wideWrap"></div>

  <h2>强化配方 · 星级提升</h2>
  <p class="craftNote">星级是按数据的强化链推出来的：链上第 1 个状态就是 <b>★</b>，
    满强 <b>★★★★</b>。Wiki 把整条链都写成同一个名字，看起来像原地升级。</p>
  <input id="upSearch" placeholder="查物品（中/日/英文）">
  <div class="jobs" id="upCats"></div>
  <div class="toolbar"><span class="tag" id="upMeta"></span></div>
  <div id="upList"></div>
  <div id="upTable" class="wideWrap"></div>

  <h2>职业技能数据</h2>
  <input id="search" placeholder="搜索技能名、中文名或备注">
  <div class="jobs" id="jobs"></div>
  <div class="toolbar"><span class="tag" id="jobMeta"></span></div>
  <div class="jobs" id="sort"></div>
  <div id="skills"></div>
  <div id="skillsTable" class="wideWrap"></div>
  <div id="detail"></div>

  <h2>你的改动</h2>
  <div class="card">
    <div class="cardSub" id="editState"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
      <button type="button" id="export">导出一份</button>
      <label class="job" style="cursor:pointer">导入
        <input type="file" id="importFile" accept="application/json,.json" style="display:none">
      </label>
    </div>
  </div>

  <h2>记号说明</h2>
  <div class="card"><div class="cardSub" id="legend"></div></div>

  <div class="foot">
    <div class="footRow"><span>技能表</span><span>来自 <a href="${esc(LINKS.wiki)}" target="_blank" rel="noreferrer">DDON-DPS研究所 Wiki*</a>（wikiwiki.jp/blacktea）作者整理，抓取于 ${esc(manifest.capturedAt)}${
      hosted ? '，本站快照由作者重新部署后更新；刷新页面不会刷新技能或公告快照。' : '，烘在本文件里，不会自动更新。'
    }</span></div>
    <div class="footRow"><span>译名</span><span>来自私服汉化包索引，非官方译名；版权归原汉化组所有。</span></div>
    <div class="footRow"><span>资料与社区</span><span id="links"></span></div>
    <div class="footRow"><span>在线人数</span><span>${liveStatusNote}</span></div>
    <div class="footRow"><span>你的改动</span><span>只存在你这台设备的浏览器里，不会上传，别人也看不到。</span></div>
    ${
      /*
       * 出处声明。早先这里写的是「请勿公开分发或用于商业用途」，隐含"这是私下传阅的东西"。
       * 用户否掉了那个立场：技能表来自公开 wiki、译名来自流传中的汉化包，**原始资料本就是公开的**，
       * 把整合结果藏起来没有根据。现在只保留署名与非商业声明，不再要求保密。
       */
      hosted
        ? '<div class="footRow"><span>出处与用途</span><span>非官方粉丝站点，与 Capcom 及任何私服运营方无关。技能表版权归 DDON-DPS研究所 Wiki* 作者，译名版权归原汉化组，本站只是整合与呈现。仅供学习交流，请勿用于商业用途。</span></div>'
        : '<div class="footRow"><span>本文件</span><span>技能、图鉴和公告快照可离线查看；查看在线人数仍需要联网。</span></div>'
    }
  </div>
</div>
<div class="toast" id="toast"></div>
<script id="boot" type="application/json">${JSON.stringify(boot).replace(/</g, '\\u003c')}</script>
<script>${JS}</script>
</body>
</html>
`
}

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Check a generated page before it is written anywhere.
 *
 * The browser script is emitted through a template literal, so a stray backtick or
 * `${` inside it ends the literal early and produces a file whose markup renders
 * and whose script never runs — the page looks alive and does nothing. That
 * happened twice, so the parse check is part of generation, not a separate step.
 */
function checkPage(html, label) {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  if (scripts.length < 2) throw new Error(`${label}: expected two inline script blocks, found ${scripts.length}`)
  scripts.forEach((body, index) => {
    try {
      if (/^\s*\{/.test(body)) JSON.parse(body)
      else new vm.Script(body, { filename: `${label}-inline-${index}.js` })
    } catch (error) {
      throw new Error(`${label}: inline script #${index} does not parse: ${error.message}`)
    }
  })

  const boot = JSON.parse(scripts[0])
  for (const key of ['jobs', 'links', 'legend', 'capturedAt', 'defaultJob', 'codex']) {
    if (boot[key] === undefined) throw new Error(`${label}: boot data is missing "${key}"`)
  }
  if (Object.keys(boot.links).length < 8) throw new Error(`${label}: the link table looks too small to be the real one`)
  if (!boot.codex.spots || boot.codex.spots.length < 100) {
    throw new Error(`${label}: the monster codex looks too small to be the real one`)
  }
  for (const id of ['live', 'links', 'jobs', 'skills', 'detail', 'sort', 'legend', 'editState',
                    'codexSearch', 'codexList', 'codexTable', 'codexMeta']) {
    if (!html.includes(`id="${id}"`)) throw new Error(`${label}: the page has no #${id} container`)
  }
  return boot
}

function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  const html = buildPage({ hosted: false })
  const boot = checkPage(html, 'phone')
  fs.writeFileSync(OUT, html, 'utf8')
  const kb = (Buffer.byteLength(html) / 1024).toFixed(0)
  console.log(`  ${path.basename(OUT)}  ${kb} KB`)
  console.log('  jobs: ' + SNAPSHOT.jobs.length + ', details: ' + manifest.counts.details + ', cells: ' + manifest.counts.cells)
  console.log('  codex: ' + CODEX.stats.monsters + ' 种怪物, ' + CODEX.stats.locations + ' 个地点, ' + CODEX.stats.spots + ' 条生成记录')
  console.log('  links: ' + Object.keys(boot.links).length + ', 内联脚本解析通过')
  console.log('  -> ' + OUT)
}

module.exports = { buildPage, checkPage, OUT }

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error('make-offline failed:', error && error.stack ? error.stack : error)
    process.exit(1)
  }
}
