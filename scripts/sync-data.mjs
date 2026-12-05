#!/usr/bin/env node
/**
 * Self-contained three-server data sync pipeline for ddon-hub.
 *
 * Fetches live tables from:
 *   - DDON Revival (live.ddon.org/datas)
 *   - DDO Rising   (edelarrow/map-spawns: Normal Channels + Channel 4)
 *   - LegacyDDON   (legacyddon.com/api: enemyspawn, gathering, shops, specialshops)
 *   - Map coords   (edelarrow/ddo-map-viewer-normal-channels)
 *
 * Uses repo-local `data/zh-dict.json` (no external ~/Downloads or ~/.dsh paths).
 * Always fetches fresh live data by default. Pass `--cache-dir <dir>` only for local debugging.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARROWGENE_ITEMLIST,
  FORMAL_STAGE_ZH,
  LEGACY_BASE,
  MANUAL_COORDS,
  MAP_BASE,
  REVIVAL_BASE,
  RISING_BASE,
  continentOfArea,
  fetchJson,
  fetchText,
  findContainingField,
  formatEnemyId,
  inMapRange,
  lookupNameEntry,
  mapConcurrent,
  parseCsv,
  parseCsvObjects,
  resolveMonsterZh,
  resolveStageZh,
  toGrid,
  writeJsonAtomic,
} from "./lib/sources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "src", "servers");
const ZH_DICT_PATH = path.join(ROOT, "data", "zh-dict.json");

function parseArgs(argv) {
  let cacheDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--cache-dir" && argv[i + 1]) {
      cacheDir = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return { cacheDir };
}

function parseSpawn(spawn, ensureMonster, ensureStage, ensureItem) {
  const cols = spawn?.schemas?.enemies;
  if (!Array.isArray(cols) || !Array.isArray(spawn?.enemies)) {
    throw new Error("Invalid EnemySpawn schema");
  }
  const colIdx = Object.fromEntries(cols.map((name, idx) => [name, idx]));
  const tables = new Map();
  for (const t of spawn.dropsTables || []) {
    tables.set(String(t.id), t);
  }

  const spots = [];
  const usedMonsters = new Set();
  const usedStages = new Set();

  for (const row of spawn.enemies) {
    const mid = formatEnemyId(row[colIdx.EnemyId]);
    const sid = String(row[colIdx.StageId]);
    const tid = row[colIdx.DropsTableId];
    const dropIds = tid && tables.has(String(tid)) ? [tid] : [];
    const lv = row[colIdx.Lv];
    spots.push([
      mid,
      sid,
      lv,
      lv,
      row[colIdx.RepopCount] || 1,
      row[colIdx.Experience] || 0,
      dropIds,
    ]);
    usedMonsters.add(mid);
    usedStages.add(sid);
    ensureMonster(mid);
    ensureStage(sid);
  }

  const usedTables = {};
  const usedItems = new Set();
  for (const s of spots) {
    for (const tid of s[6]) {
      const key = String(tid);
      if (usedTables[key] || !tables.has(key)) continue;
      const t = tables.get(key);
      const items = [];
      for (const it of t.items || []) {
        const iid = String(it[0]);
        ensureItem(iid);
        usedItems.add(iid);
        items.push([iid, it[1], it[2], it[5]]);
      }
      usedTables[key] = { name: t.name || "", items };
    }
  }

  return {
    spots,
    drops: usedTables,
    stats: {
      monsters: usedMonsters.size,
      locations: usedStages.size,
      spots: spots.length,
      drops: Object.keys(usedTables).length,
      items: usedItems.size,
    },
  };
}

function buildCraftData(craftRaw, gradeRaw, capturedAt) {
  const craft = [];
  const craftMade = new Set();
  const craftMats = new Set();
  for (const cat of craftRaw || []) {
    const cid = cat.Category;
    for (const r of cat.RecipeList || []) {
      const iid = String(r.ItemID);
      const mats = (r.CraftMaterialList || []).map((m) => [String(m.ItemId), m.Num || 1]);
      craft.push({
        c: cid,
        id: iid,
        n: r.Num || 1,
        t: r.Time,
        cost: r.Cost,
        r: r.NeedRank,
        m: mats,
      });
      craftMade.add(iid);
      for (const m of mats) craftMats.add(m[0]);
    }
  }

  const gradeup = [];
  const baseOf = {};
  const starOf = {};
  let chains = 0;

  for (const cat of gradeRaw || []) {
    const cid = cat.Category;
    const rl = cat.RecipeList || [];
    const byItem = new Map();
    const targets = new Set();
    for (const r of rl) {
      byItem.set(String(r.ItemID), r);
      targets.add(String(r.GradeupItemID));
    }
    for (const start of byItem.keys()) {
      if (targets.has(start)) continue;
      const chain = [];
      const seen = new Set();
      let cur = start;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        chain.push(cur);
        const nxt = byItem.get(cur);
        cur = nxt ? String(nxt.GradeupItemID) : null;
      }
      chains++;
      for (let i = 0; i < chain.length; i++) {
        baseOf[chain[i]] = start;
        starOf[chain[i]] = i;
      }
      for (let i = 0; i < chain.length - 1; i++) {
        const src = chain[i];
        const dst = chain[i + 1];
        const r = byItem.get(src);
        const mats = (r.CraftMaterialList || []).map((m) => [String(m.ItemId), m.Num || 1]);
        gradeup.push({
          c: cid,
          f: src,
          t: dst,
          star: i + 1,
          cost: r.Cost,
          m: mats,
        });
      }
    }
  }

  const starBaseOut = {};
  const starOfOut = {};
  for (const [k, v] of Object.entries(starOf)) {
    if (v > 0) {
      starOfOut[k] = v;
      starBaseOut[k] = baseOf[k];
    }
  }

  return {
    capturedAt,
    source: {
      craft: `${REVIVAL_BASE}CraftingRecipes.json`,
      gradeup: `${REVIVAL_BASE}CraftingRecipesGradeUp.json`,
    },
    legend:
      "合成与强化来自 Revival 官方 Wiki（CraftingRecipes / CraftingRecipesGradeUp）。强化的星级按强化链位置推导（基础 → ★ → ★★ → ★★★ → ★★★★）。切换至 Rising / Legacy 时标注为 Revival 参考表。",
    craft,
    gradeup,
    starBase: starBaseOut,
    starOf: starOfOut,
    stats: {
      craftCategories: (craftRaw || []).length,
      recipes: craft.length,
      madeItems: craftMade.size,
      materialItems: craftMats.size,
      gradeupCategories: (gradeRaw || []).length,
      chains,
      gradeupSteps: gradeup.length,
    },
  };
}

function buildShopOwnership(shopsFunc, npcIdMap, npcEn2Ja, zhNpc, mapParams) {
  const npcLabel = (nid) => {
    const en = npcIdMap.get(String(nid));
    if (!en) return `NPC #${nid}`;
    const ja = npcEn2Ja.get(en);
    if (!ja) return en;
    return zhNpc[ja] || ja;
  };

  const shopOwner = new Map();
  for (const entries of Object.values(shopsFunc || {})) {
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const sid = e.ShopId;
      const nid = String(e.NpcId);
      const pos = e.Position || {};
      const wx = Number(pos.x || 0);
      const wz = Number(pos.z || 0);
      const field = findContainingField(wx, wz, mapParams);
      const v = field ? mapParams[field] : null;
      const item = { npc: npcLabel(nid) };
      if (v) {
        item.xy = toGrid(wx, wz, v);
        item.conti = continentOfArea(v.quest_area_id);
      }
      if (!shopOwner.has(sid)) shopOwner.set(sid, []);
      shopOwner.get(sid).push(item);
    }
  }
  return shopOwner;
}

function collectDropsForServer(serverObj) {
  const variants = [];
  const hasVariants = Boolean(serverObj.variants && Object.keys(serverObj.variants).length > 0);
  if (hasVariants) {
    for (const [vkey, vdata] of Object.entries(serverObj.variants)) {
      if (vdata && Array.isArray(vdata.spots) && vdata.spots.length > 0) {
        variants.push([vkey, vdata]);
      }
    }
  } else {
    variants.push(["default", serverObj]);
  }

  // itemId -> Map("mid|sid|vkey", maxChance)
  const dropPairs = new Map();
  for (const [vkey, vdata] of variants) {
    for (const sp of vdata.spots) {
      const mid = sp[0];
      const sid = String(sp[1]);
      for (const tid of sp[6] || []) {
        const table = vdata.drops[String(tid)];
        if (!table) continue;
        for (const it of table.items || []) {
          const iid = String(it[0]);
          const chance = Number(it[3] || 0);
          let bucket = dropPairs.get(iid);
          if (!bucket) {
            bucket = new Map();
            dropPairs.set(iid, bucket);
          }
          const k = `${mid}|${sid}|${vkey}`;
          const prev = bucket.get(k);
          if (prev === undefined || chance > prev) bucket.set(k, chance);
        }
      }
    }
  }

  const out = new Map();
  for (const [iid, pairs] of dropPairs.entries()) {
    const byMon = new Map();
    for (const [k, chance] of pairs.entries()) {
      const [mid, sid, vkey] = k.split("|");
      let info = byMon.get(mid);
      if (!info) {
        info = { stages: new Set(), chance: 0, variants: new Set() };
        byMon.set(mid, info);
      }
      info.stages.add(sid);
      info.variants.add(vkey);
      if (chance > info.chance) info.chance = chance;
    }
    const entries = [];
    for (const [mid, info] of byMon.entries()) {
      const entry = {
        k: "drop",
        m: mid,
        n: info.stages.size,
        c: Number(info.chance.toFixed(4)),
      };
      if (hasVariants) {
        entry.v = [...info.variants].sort();
      }
      entries.push(entry);
    }
    out.set(iid, entries);
  }
  return out;
}

function parseGatherCsv(csvText) {
  const rows = parseCsvObjects(csvText);
  // itemId -> Map("sid|gid", [qmin, qmax])
  const byItem = new Map();
  for (const row of rows) {
    const iid = String(row.ItemId || "").trim();
    if (!iid) continue;
    const sid = String(row.StageId || "").trim();
    const gid = String(row.GroupId || "").trim();
    const qmin = Number.parseInt(row.ItemNum || "0", 10) || 0;
    const qmax = Number.parseInt(row.MaxItemNum || "0", 10) || 0;
    let m = byItem.get(iid);
    if (!m) {
      m = new Map();
      byItem.set(iid, m);
    }
    m.set(`${sid}|${gid}`, [qmin, qmax]);
  }

  const out = new Map();
  for (const [iid, spots] of byItem.entries()) {
    const byStage = new Map();
    for (const [k, [qmin, qmax]] of spots.entries()) {
      const sid = k.split("|")[0];
      let info = byStage.get(sid);
      if (!info) {
        info = { n: 0, qmin, qmax };
        byStage.set(sid, info);
      }
      info.n++;
      if (qmin < info.qmin) info.qmin = qmin;
      if (qmax > info.qmax) info.qmax = qmax;
    }
    const entries = [];
    for (const [sid, info] of byStage.entries()) {
      entries.push({ k: "gather", s: sid, n: info.n, q: [info.qmin, info.qmax] });
    }
    out.set(iid, entries);
  }
  return out;
}

function parseLegacyGatherJson(gathJson) {
  const byStageRoot = gathJson?.byStage || {};
  // itemId -> Map(sid, { n, qmin, qmax })
  const byItem = new Map();
  for (const [sidKey, rows] of Object.entries(byStageRoot)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const iid = String(row.item_id ?? "").trim();
      if (!iid) continue;
      const sid = String(row.stage_id ?? sidKey).trim();
      const qmin = Number.parseInt(row.min_amount ?? 1, 10) || 1;
      const qmaxRaw = Number.parseInt(row.max_amount ?? 0, 10) || 0;
      const qmax = qmaxRaw > 0 ? Math.max(qmin, qmaxRaw) : qmin;
      let sm = byItem.get(iid);
      if (!sm) {
        sm = new Map();
        byItem.set(iid, sm);
      }
      let info = sm.get(sid);
      if (!info) {
        info = { n: 0, qmin, qmax };
        sm.set(sid, info);
      }
      info.n++;
      if (qmin < info.qmin) info.qmin = qmin;
      if (qmax > info.qmax) info.qmax = qmax;
    }
  }
  const out = new Map();
  for (const [iid, sm] of byItem.entries()) {
    const entries = [];
    for (const [sid, info] of sm.entries()) {
      entries.push({ k: "gather", s: sid, n: info.n, q: [info.qmin, info.qmax] });
    }
    out.set(iid, entries);
  }
  return out;
}

function parseShopsJson(shopsRaw, shopOwner) {
  const shopSize = new Map();
  for (const s of shopsRaw || []) {
    shopSize.set(s.ShopId, (s.Data?.GoodsParamList || []).length);
  }
  const out = new Map();
  for (const shop of shopsRaw || []) {
    const sid = shop.ShopId;
    const data = shop.Data || {};
    const wallet = data.WalletType;
    const owner = shopOwner.get(sid);
    for (const good of data.GoodsParamList || []) {
      const iid = String(good.ItemId);
      const entry = {
        k: "shop",
        id: sid,
        w: wallet,
        p: good.Price,
        st: good.Stock,
        sn: shopSize.get(sid) || 0,
      };
      if (owner && owner.length > 0) {
        entry.o = owner.slice(0, 4).map((o) => {
          const obj = { npc: o.npc };
          if (o.xy) obj.xy = o.xy;
          if (o.conti) obj.conti = o.conti;
          return obj;
        });
        entry.on = owner.length;
      }
      let list = out.get(iid);
      if (!list) {
        list = [];
        out.set(iid, list);
      }
      list.push(entry);
    }
  }
  return out;
}

function parseSpecialShopsJson(specRaw) {
  const out = new Map();
  for (const shop of specRaw?.shops || []) {
    const stype = shop.shop_type;
    for (const cat of shop.categories || []) {
      const clabel = cat.label;
      for (const appr of cat.appraisals || []) {
        const cost = (appr.base_items || []).map((b) => ({
          id: String(b.item_id),
          n: b.amount,
        }));
        for (const p of appr.pool || []) {
          const iid = String(p.item_id);
          const entry = {
            k: "exchange",
            t: stype,
            c: clabel,
            r: appr.label,
            cost,
          };
          let list = out.get(iid);
          if (!list) {
            list = [];
            out.set(iid, list);
          }
          list.push(entry);
        }
      }
    }
  }
  return out;
}

function mergeVariantMaps(variantMaps) {
  // variantMaps: Array<[vkey, Map<iid, entries[]>]>
  // Deduplicates identical entries across variants and attaches sorted `v: [...]`.
  const out = new Map();
  for (const [vkey, map] of variantMaps) {
    for (const [iid, entries] of map.entries()) {
      let bucket = out.get(iid);
      if (!bucket) {
        bucket = new Map();
        out.set(iid, bucket);
      }
      for (const e of entries) {
        const sig = JSON.stringify(e);
        let existing = bucket.get(sig);
        if (!existing) {
          existing = { entry: { ...e }, variants: new Set() };
          bucket.set(sig, existing);
        }
        existing.variants.add(vkey);
      }
    }
  }

  const finalMap = new Map();
  for (const [iid, bucket] of out.entries()) {
    const arr = [];
    for (const { entry, variants } of bucket.values()) {
      entry.v = [...variants].sort();
      arr.push(entry);
    }
    finalMap.set(iid, arr);
  }
  return finalMap;
}

function buildCoordsData(mapParams, conn, specialConn, landmarks, gatherPoints, stagesDict, capturedAt) {
  const jp2sid = new Map();
  for (const [sid, row] of Object.entries(stagesDict)) {
    const jp = String(row?.ja || "").trim();
    if (jp && !jp2sid.has(jp)) jp2sid.set(jp, sid);
  }

  const stageIdByField = new Map();
  const stageField = new Map();
  for (const [field, v] of Object.entries(mapParams || {})) {
    const m = new Map();
    for (const [st, sid] of Object.entries(v.stage_ids || {})) {
      m.set(st, String(sid));
      if (!stageField.has(String(sid))) stageField.set(String(sid), field);
    }
    stageIdByField.set(field, m);
  }

  const coords = {};
  const kind = {};
  const rank = {};
  const continent = {};

  const setCoord = (sid, gx, gy, v, k, r) => {
    if (!inMapRange(gx, gy, v)) return false;
    if (coords[sid] && (rank[sid] || 0) >= r) return false;
    coords[sid] = [gx, gy];
    kind[sid] = k;
    rank[sid] = r;
    continent[sid] = continentOfArea(v.quest_area_id);
    return true;
  };

  // 1) connections.json
  for (const [field, rows] of Object.entries(conn || {})) {
    const v = mapParams?.[field];
    if (!v || !v.scale || !Array.isArray(rows)) continue;
    for (const it of rows) {
      let sid = null;
      const tmap = String(it.to_map || "").trim();
      if (tmap.startsWith("st")) {
        sid = stageIdByField.get(field)?.get(tmap) || null;
      }
      if (!sid) {
        const jp = String(it.name_jp || "").trim();
        sid = jp ? jp2sid.get(jp) || null : null;
      }
      if (!sid) continue;
      const ownEntrance = tmap.startsWith("st");
      const isHome = stageField.get(sid) === field;
      if (!ownEntrance && !isHome) continue;
      const [gx, gy] = toGrid(it.x, it.z, v);
      setCoord(sid, gx, gy, v, ownEntrance ? "entrance" : "entrance-block", ownEntrance ? 3 : 2);
    }
  }

  // 2) specialConnections.json
  const spList = Array.isArray(specialConn)
    ? specialConn
    : specialConn?.connections && typeof specialConn.connections === "object"
      ? specialConn.connections
      : {};
  if (Array.isArray(spList)) {
    for (const it of spList) {
      const field = it.from_map || it.field;
      const v = field ? mapParams?.[field] : null;
      if (!v || !v.scale || it.x == null || it.z == null) continue;
      const tmap = String(it.to_map || "").trim();
      let sid = tmap.startsWith("st") ? stageIdByField.get(field)?.get(tmap) || null : null;
      if (!sid && it.name_jp) sid = jp2sid.get(String(it.name_jp).trim()) || null;
      if (!sid) continue;
      const [gx, gy] = toGrid(it.x, it.z, v);
      setCoord(sid, gx, gy, v, "special", 1.8);
    }
  } else {
    for (const [field, rows] of Object.entries(spList)) {
      const v = mapParams?.[field];
      if (!v || !v.scale || !Array.isArray(rows)) continue;
      for (const it of rows) {
        if (it.x == null || it.z == null) continue;
        const tmap = String(it.to_map || "").trim();
        let sid = tmap.startsWith("st") ? stageIdByField.get(field)?.get(tmap) || null : null;
        if (!sid && it.name_jp) sid = jp2sid.get(String(it.name_jp).trim()) || null;
        if (!sid) continue;
        const [gx, gy] = toGrid(it.x, it.z, v);
        setCoord(sid, gx, gy, v, "special", 1.8);
      }
    }
  }

  // 3) landmarks.json
  let landmarkHits = 0;
  for (const [field, rows] of Object.entries(landmarks || {})) {
    const v = mapParams?.[field];
    if (!v || !v.scale || !Array.isArray(rows)) continue;
    for (const it of rows) {
      if (it.x == null || it.z == null) continue;
      const jp = String(it.name_jp || "").trim();
      const sid = jp ? jp2sid.get(jp) || null : null;
      if (!sid || coords[sid]) continue;
      const [gx, gy] = toGrid(it.x, it.z, v);
      if (setCoord(sid, gx, gy, v, "landmark", 1.5)) landmarkHits++;
    }
  }

  // 4) gatherPoints.json
  let gatherHits = 0;
  for (const [sid, pts] of Object.entries(gatherPoints || {})) {
    if (coords[sid] || !Array.isArray(pts) || pts.length === 0) continue;
    const field = stageField.get(sid);
    const v = field ? mapParams?.[field] : null;
    if (!v || !v.scale) continue;
    const cx = pts.reduce((acc, p) => acc + Number(p.x || 0), 0) / pts.length;
    const cz = pts.reduce((acc, p) => acc + Number(p.z || 0), 0) / pts.length;
    const [gx, gy] = toGrid(cx, cz, v);
    if (setCoord(sid, gx, gy, v, "gather", 1)) gatherHits++;
  }

  // 5) Manual verified overrides
  for (const [sid, info] of Object.entries(MANUAL_COORDS)) {
    coords[sid] = [...info.xy];
    kind[sid] = "manual";
    continent[sid] = info.continent;
  }

  // Verify 5 in-game benchmarks
  const benchmarks = [
    ["死王の迷宮", 383, 154],
    ["いつわりの遺構", 268, 751],
    ["藤棚の枯井戸", 186, 399],
    ["王家の隠れ道", 241, 729],
    ["ピレモス旅人宿", 361, 873],
  ];
  const benchResults = benchmarks.map(([jp, wx, wy]) => {
    const sid = jp2sid.get(jp);
    const c = sid ? coords[sid] : null;
    const ok = Boolean(c && Math.abs(c[0] - wx) <= 3 && Math.abs(c[1] - wy) <= 3);
    return { jp, sid, got: c, want: [wx, wy], ok };
  });

  return {
    payload: {
      capturedAt,
      source:
        "edelarrow/ddo-map-viewer-normal-channels（map_params / connections / specialConnections / landmarks / gatherPoints）",
      legend:
        "游戏地图右下角 XY 坐标。gx=floor((center_x+worldX*scale)/10)，gy=floor((center_y+worldZ*scale_z)/10)，各大陆独立换算。kind 标明来源：entrance（入口）/ landmark（地标）/ gather（采集均值）/ manual（游戏实测）。",
      unit: "grid",
      coords,
      kind,
      continent,
    },
    stats: { total: Object.keys(coords).length, landmarkHits, gatherHits, benchResults },
  };
}

async function main() {
  const { cacheDir } = parseArgs(process.argv.slice(2));
  const capturedAt = new Date().toISOString().slice(0, 10);

  if (!fs.existsSync(ZH_DICT_PATH)) {
    throw new Error(`Missing dictionary file: ${ZH_DICT_PATH}`);
  }
  const zhDict = JSON.parse(fs.readFileSync(ZH_DICT_PATH, "utf8"));
  const fetchOpts = (cacheKey, extra = {}) => ({ cacheDir, cacheKey, ...extra });

  console.log(`[sync] Starting 3-server sync (${capturedAt})${cacheDir ? ` [cache=${cacheDir}]` : " [live]"}...`);

  const fetchTasks = [
    // Shared dicts & map data
    ["enemyNames", () => fetchJson(`${REVIVAL_BASE}enemy-names.json`, fetchOpts("revival-enemy-names.json"))],
    ["stageNames", () => fetchJson(`${REVIVAL_BASE}stage-names.json`, fetchOpts("revival-stage-names.json"))],
    ["itemNamesRaw", () => fetchJson(`${REVIVAL_BASE}item_names.json`, fetchOpts("revival-item-names.json"))],
    ["npcNamesCsv", () => fetchText(`${REVIVAL_BASE}npc_names.csv`, fetchOpts("revival-npc-names.csv"))],
    ["shopsFunc", () => fetchJson(`${REVIVAL_BASE}shops_function.json`, fetchOpts("revival-shops-func.json"))],
    ["craftRaw", () => fetchJson(`${REVIVAL_BASE}CraftingRecipes.json`, fetchOpts("revival-craft.json"))],
    ["gradeRaw", () => fetchJson(`${REVIVAL_BASE}CraftingRecipesGradeUp.json`, fetchOpts("revival-gradeup.json"))],

    // Revival spawns & sources
    ["revSpawnNormal", () => fetchJson(`${REVIVAL_BASE}EnemySpawn.json`, fetchOpts("revival-spawn-normal.json"))],
    ["revSpawnBr", () => fetchJson(`${REVIVAL_BASE}EnemySpawnBR.json`, fetchOpts("revival-spawn-br.json"))],
    ["revSpawnCollab", () => fetchJson(`${REVIVAL_BASE}EnemySpawnCollab.json`, fetchOpts("revival-spawn-collab.json"))],
    ["revSpawnCustom", () => fetchJson(`${REVIVAL_BASE}EnemySpawnCustom.json`, fetchOpts("revival-spawn-custom.json"))],
    ["revGatherCsv", () => fetchText(`${REVIVAL_BASE}GatheringItem.csv`, fetchOpts("revival-gather.csv"))],
    ["revShops", () => fetchJson(`${REVIVAL_BASE}Shop.json`, fetchOpts("revival-shops.json"))],
    ["revSpecShops", () => fetchJson(`${REVIVAL_BASE}SpecialShops.json`, fetchOpts("revival-specshops.json"))],

    // Rising spawns & sources (FIXED URL: no duplicate Normal%20Channels/)
    ["risSpawnNormal", () => fetchJson(`${RISING_BASE}Normal%20Channels/EnemySpawn.json`, fetchOpts("rising-spawn-normal.json"))],
    ["risGatherNormal", () => fetchText(`${RISING_BASE}Normal%20Channels/GatheringItem.csv`, fetchOpts("rising-gather-normal.csv"))],
    ["risShopsNormal", () => fetchJson(`${RISING_BASE}Normal%20Channels/Shop.json`, fetchOpts("rising-shops-normal.json"))],
    ["risSpecNormal", () => fetchJson(`${RISING_BASE}Normal%20Channels/SpecialShops.json`, fetchOpts("rising-spec-normal.json"))],
    ["risSpawnCh4", () => fetchJson(`${RISING_BASE}Channel%204/EnemySpawn.json`, fetchOpts("rising-spawn-ch4.json"))],
    ["risGatherCh4", () => fetchText(`${RISING_BASE}Channel%204/GatheringItem.csv`, fetchOpts("rising-gather-ch4.csv"))],
    ["risShopsCh4", () => fetchJson(`${RISING_BASE}Channel%204/Shop.json`, fetchOpts("rising-shops-ch4.json"))],
    ["risSpecCh4", () => fetchJson(`${RISING_BASE}Channel%204/SpecialShops.json`, fetchOpts("rising-spec-ch4.json"))],

    // Legacy live APIs (real legacyddon.com endpoints!)
    ["legSpawn", () => fetchJson(`${LEGACY_BASE}enemyspawn`, fetchOpts("legacy-spawn.json"))],
    ["legGather", () => fetchJson(`${LEGACY_BASE}gathering`, fetchOpts("legacy-gather.json"))],
    ["legShops", () => fetchJson(`${LEGACY_BASE}shops`, fetchOpts("legacy-shops.json"))],
    ["legSpecShops", () => fetchJson(`${LEGACY_BASE}specialshops`, fetchOpts("legacy-specshops.json"))],

    // Map & NPC resources
    ["mapParams", () => fetchJson(`${MAP_BASE}map_params.json`, fetchOpts("map-params.json"))],
    ["connections", () => fetchJson(`${MAP_BASE}connections.json`, fetchOpts("map-connections.json"))],
    ["specialConnections", () => fetchJson(`${MAP_BASE}specialConnections.json`, fetchOpts("map-special-connections.json", { optional: true }))],
    ["landmarks", () => fetchJson(`${MAP_BASE}landmarks.json`, fetchOpts("map-landmarks.json", { optional: true }))],
    ["gatherPoints", () => fetchJson(`${MAP_BASE}gatherPoints.json`, fetchOpts("map-gather-points.json"))],
    ["npcIdRaw", () => fetchJson(`${MAP_BASE}npc_id.json`, fetchOpts("map-npc-id.json"))],
    ["risingItemNames", () => fetchJson(`${MAP_BASE}itemNames.json`, fetchOpts("map-item-names.json", { optional: true }))],
    ["agItemListCsv", () => fetchText(ARROWGENE_ITEMLIST, fetchOpts("ag-itemlist.csv", { optional: true }))],
  ];

  const fetchedEntries = await mapConcurrent(fetchTasks, 6, async ([name, fn]) => {
    const val = await fn();
    console.log(`  ✓ ${name}`);
    return [name, val];
  });
  const data = Object.fromEntries(fetchedEntries);

  // Build full item master table
  const itemEnFallback = new Map();
  if (data.agItemListCsv) {
    const rows = parseCsv(data.agItemListCsv);
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (r.length >= 6 && r[0].trim()) {
        itemEnFallback.set(r[0].trim(), (r[5] || "").trim());
      }
    }
  }
  if (data.risingItemNames && typeof data.risingItemNames === "object") {
    for (const [k, v] of Object.entries(data.risingItemNames)) {
      if (v && typeof v === "object" && v.name) {
        itemEnFallback.set(String(k), String(v.name).trim());
      }
    }
  }

  const allItems = new Map();
  for (const e of data.itemNamesRaw?.item || []) {
    if (e && typeof e === "object" && e.id != null) {
      allItems.set(String(e.id), {
        ja: String(e.old || "").trim(),
        en: String(e.new || "").trim(),
      });
    }
  }

  const monstersDict = {};
  const stagesDict = {};
  const itemsDict = {};

  const ensureMonster = (eid) => {
    if (monstersDict[eid]) return;
    const { ja, en } = lookupNameEntry(data.enemyNames, eid);
    const zh = resolveMonsterZh(ja, zhDict.enemy || {});
    monstersDict[eid] = { ja, en, zh };
  };

  const ensureStage = (sid) => {
    const key = String(sid);
    if (!key || stagesDict[key]) return;
    const { ja, en } = lookupNameEntry(data.stageNames, key);
    const zh = FORMAL_STAGE_ZH[key] || resolveStageZh(ja, zhDict.spot || {}, zhDict.stage || {});
    stagesDict[key] = { ja, en, zh };
  };

  const ensureItem = (iid) => {
    const key = String(iid);
    if (!key || itemsDict[key]) return;
    const full = allItems.get(key);
    if (full) {
      itemsDict[key] = {
        ja: full.ja,
        zh: (zhDict.item || {})[full.ja] || "",
        en: full.en || itemEnFallback.get(key) || "",
      };
    } else if (itemEnFallback.has(key)) {
      itemsDict[key] = { ja: "", zh: "", en: itemEnFallback.get(key) };
    }
  };

  // Parse all 3 servers' spawns
  const revVariants = {
    normal: {
      slug: "normal",
      label: "普通",
      source: `${REVIVAL_BASE}EnemySpawn.json`,
      ...parseSpawn(data.revSpawnNormal, ensureMonster, ensureStage, ensureItem),
    },
    br: {
      slug: "br",
      label: "Boss Rush",
      source: `${REVIVAL_BASE}EnemySpawnBR.json`,
      ...parseSpawn(data.revSpawnBr, ensureMonster, ensureStage, ensureItem),
    },
    collab: {
      slug: "collab",
      label: "联动",
      source: `${REVIVAL_BASE}EnemySpawnCollab.json`,
      ...parseSpawn(data.revSpawnCollab, ensureMonster, ensureStage, ensureItem),
    },
    custom: {
      slug: "custom",
      label: "自定义",
      source: `${REVIVAL_BASE}EnemySpawnCustom.json`,
      ...parseSpawn(data.revSpawnCustom, ensureMonster, ensureStage, ensureItem),
    },
  };

  const risVariants = {
    normal: {
      slug: "normal",
      label: "普通频道",
      source: `${RISING_BASE}Normal%20Channels/EnemySpawn.json`,
      ...parseSpawn(data.risSpawnNormal, ensureMonster, ensureStage, ensureItem),
    },
    channel4: {
      slug: "channel4",
      label: "Channel 4",
      source: `${RISING_BASE}Channel%204/EnemySpawn.json`,
      ...parseSpawn(data.risSpawnCh4, ensureMonster, ensureStage, ensureItem),
    },
  };

  const legParsed = parseSpawn(data.legSpawn, ensureMonster, ensureStage, ensureItem);

  const serversOut = {
    revival: {
      label: "DDON Revival",
      declaredIn: "live.ddon.org/datas/EnemySpawn{,BR,Collab,Custom}.json",
      source: `${REVIVAL_BASE}EnemySpawn.json`,
      variants: revVariants,
      defaultVariant: "normal",
      spots: revVariants.normal.spots,
      drops: revVariants.normal.drops,
      stats: revVariants.normal.stats,
    },
    rising: {
      label: "DDO Rising",
      declaredIn: "edelarrow/map-spawns (Normal Channels & Channel 4)",
      source: `${RISING_BASE}Normal%20Channels/EnemySpawn.json`,
      variants: risVariants,
      defaultVariant: "normal",
      spots: risVariants.normal.spots,
      drops: risVariants.normal.drops,
      stats: risVariants.normal.stats,
    },
    legacy: {
      label: "LegacyDDON",
      declaredIn: "legacyddon.com/api/enemyspawn（实时线上接口）",
      source: `${LEGACY_BASE}enemyspawn`,
      spots: legParsed.spots,
      drops: legParsed.drops,
      stats: legParsed.stats,
    },
  };

  // Craft & gradeup
  const craftPayload = buildCraftData(data.craftRaw, data.gradeRaw, capturedAt);
  const starIds = new Set(Object.keys(craftPayload.starOf));

  // NPC mapping & shop ownership
  const npcIdMap = new Map();
  for (const [nm, id] of Object.entries(data.npcIdRaw || {})) {
    if (nm && nm !== "None" && !npcIdMap.has(String(id))) {
      npcIdMap.set(String(id), nm);
    }
  }
  const npcEn2Ja = new Map();
  for (const row of parseCsvObjects(data.npcNamesCsv)) {
    const en = String(row.en || "").trim();
    const ja = String(row.ja || "").trim();
    if (en && ja && !npcEn2Ja.has(en)) npcEn2Ja.set(en, ja);
  }
  const shopOwner = buildShopOwnership(
    data.shopsFunc,
    npcIdMap,
    npcEn2Ja,
    zhDict.npc || {},
    data.mapParams
  );

  // Build per-server item sources (drop, gather, shop, exchange)
  const assembleServerSources = (label, craftMode, maps) => {
    const items = {};
    const counts = { drop: 0, gather: 0, shop: 0, exchange: 0 };
    for (const map of maps) {
      for (const [iid, entries] of map.entries()) {
        if (!allItems.has(iid) && !itemEnFallback.has(iid) && !starIds.has(iid)) continue;
        if (!items[iid]) items[iid] = [];
        for (const e of entries) {
          items[iid].push(e);
          counts[e.k] = (counts[e.k] || 0) + 1;
          if (e.k === "gather" && e.s) ensureStage(e.s);
        }
        if (!starIds.has(iid)) ensureItem(iid);
      }
    }
    return {
      label,
      craftMode,
      stats: { items: Object.keys(items).length, ...counts },
      items,
    };
  };

  const revSources = assembleServerSources("DDON Revival", "native", [
    collectDropsForServer(serversOut.revival),
    parseGatherCsv(data.revGatherCsv),
    parseShopsJson(data.revShops, shopOwner),
    parseSpecialShopsJson(data.revSpecShops),
  ]);

  const risSources = assembleServerSources("DDO Rising", "reference-revival", [
    collectDropsForServer(serversOut.rising),
    mergeVariantMaps([
      ["normal", parseGatherCsv(data.risGatherNormal)],
      ["channel4", parseGatherCsv(data.risGatherCh4)],
    ]),
    mergeVariantMaps([
      ["normal", parseShopsJson(data.risShopsNormal, shopOwner)],
      ["channel4", parseShopsJson(data.risShopsCh4, shopOwner)],
    ]),
    mergeVariantMaps([
      ["normal", parseSpecialShopsJson(data.risSpecNormal)],
      ["channel4", parseSpecialShopsJson(data.risSpecCh4)],
    ]),
  ]);

  const legSources = assembleServerSources("LegacyDDON", "reference-revival", [
    collectDropsForServer(serversOut.legacy),
    parseLegacyGatherJson(data.legGather),
    parseShopsJson(data.legShops, shopOwner),
    parseSpecialShopsJson(data.legSpecShops),
  ]);

  // Also ensure craft items (non-star) exist in itemsDict
  for (const r of craftPayload.craft) {
    if (!starIds.has(r.id)) ensureItem(r.id);
    for (const [mid] of r.m) {
      if (!starIds.has(mid)) ensureItem(mid);
    }
  }
  for (const r of craftPayload.gradeup) {
    if (!starIds.has(r.f)) ensureItem(r.f);
    if (!starIds.has(r.t)) ensureItem(r.t);
    for (const [mid] of r.m) {
      if (!starIds.has(mid)) ensureItem(mid);
    }
  }

  // Ensure formal overrides applied on stagesDict
  for (const [sid, zh] of Object.entries(FORMAL_STAGE_ZH)) {
    if (stagesDict[sid]) stagesDict[sid].zh = zh;
  }

  // Coords
  const { payload: coordsPayload, stats: coordsStats } = buildCoordsData(
    data.mapParams,
    data.connections,
    data.specialConnections,
    data.landmarks,
    data.gatherPoints,
    stagesDict,
    capturedAt
  );

  // Filter empty dict entries
  const refMonsters = Object.fromEntries(
    Object.entries(monstersDict).filter(([, v]) => v.ja || v.zh || v.en)
  );
  const refItems = Object.fromEntries(
    Object.entries(itemsDict).filter(([, v]) => v.ja || v.zh || v.en)
  );

  const indexPayload = {
    capturedAt,
    defaultServer: "revival",
    charMap: zhDict.charMap || {},
    monsters: refMonsters,
    stages: stagesDict,
    itemNames: refItems,
    servers: serversOut,
  };

  const itemSourcesPayload = {
    capturedAt,
    schemaVersion: 2,
    note: "三服各自独立的掉落、采集、普通商店与特殊兑换来源（Revival 含 4 玩法变体；Rising 含普通频道与 Channel 4 独立表；Legacy 使用 legacyddon.com 实时接口）。合成与强化由前端合并 craft.json 展示。",
    kinds: [
      { k: "drop", label: "掉落" },
      { k: "gather", label: "采集" },
      { k: "shop", label: "商店" },
      { k: "exchange", label: "兑换" },
      { k: "craft", label: "合成" },
      { k: "gradeup", label: "强化" },
    ],
    servers: {
      revival: revSources,
      rising: risSources,
      legacy: legSources,
    },
  };

  // Sanity checks before writing (cover all servers, all variants, and all source kinds)
  for (const [k, s] of Object.entries(serversOut)) {
    if (s.stats.monsters < 100 || s.stats.spots < 1000) {
      throw new Error(`Sanity check failed for server ${k}: ${JSON.stringify(s.stats)}`);
    }
    if (s.variants) {
      for (const [vk, vd] of Object.entries(s.variants)) {
        if (!vd?.stats || vd.stats.monsters < 50 || vd.stats.spots < 100) {
          throw new Error(`Sanity check failed for variant ${k}:${vk}: ${JSON.stringify(vd?.stats)}`);
        }
      }
    }
    const srcStats = itemSourcesPayload.servers[k]?.stats;
    if (!srcStats || srcStats.drop < 100 || srcStats.gather < 100 || srcStats.shop < 100 || srcStats.exchange < 100) {
      throw new Error(`Sanity check failed for item-sources ${k}: ${JSON.stringify(srcStats)}`);
    }
  }
  if (craftPayload.stats.recipes < 1000) {
    throw new Error(`Sanity check failed for craft: ${craftPayload.stats.recipes} recipes`);
  }
  if (coordsStats.total < 180) {
    throw new Error(`Sanity check failed for coords: only ${coordsStats.total} stages`);
  }

  writeJsonAtomic(path.join(OUT_DIR, "index.json"), indexPayload);
  writeJsonAtomic(path.join(OUT_DIR, "item-sources.json"), itemSourcesPayload);
  writeJsonAtomic(path.join(OUT_DIR, "craft.json"), craftPayload);
  writeJsonAtomic(path.join(OUT_DIR, "coords.json"), coordsPayload);

  console.log("\n=== Sync Summary ===");
  for (const f of ["index.json", "item-sources.json", "craft.json", "coords.json"]) {
    const kb = (fs.statSync(path.join(OUT_DIR, f)).size / 1024).toFixed(1);
    console.log(`  ${f.padEnd(20)} ${kb} KB`);
  }
  console.log("\n=== Per-Server Stats ===");
  for (const [k, s] of Object.entries(serversOut)) {
    const srcStats = itemSourcesPayload.servers[k].stats;
    console.log(
      `  ${k.padEnd(8)} monsters=${s.stats.monsters} locs=${s.stats.locations} spots=${s.stats.spots} | sources: items=${srcStats.items} drop=${srcStats.drop} gather=${srcStats.gather} shop=${srcStats.shop} exch=${srcStats.exchange}`
    );
  }
  console.log(
    `\n=== Coords === total=${coordsStats.total} (landmarks=+${coordsStats.landmarkHits}, gather=+${coordsStats.gatherHits})`
  );
  for (const b of coordsStats.benchResults) {
    console.log(
      `  [${b.ok ? "OK" : "DIFF"}] ${b.jp} (sid=${b.sid || "?"}) got=${JSON.stringify(b.got)} want=${JSON.stringify(b.want)}`
    );
  }
}

main().catch((err) => {
  console.error("[sync] FAILED:", err?.stack || err);
  process.exit(1);
});
