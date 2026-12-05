import fs from "node:fs";
import path from "node:path";

export const UA = "Mozilla/5.0 (compatible; ddon-hub-sync/2.0)";

export const REVIVAL_BASE = "https://live.ddon.org/datas/";
export const RISING_BASE =
  "https://raw.githubusercontent.com/edelarrow/map-spawns/refs/heads/main/";
export const LEGACY_BASE = "https://legacyddon.com/api/";
export const MAP_BASE =
  "https://raw.githubusercontent.com/edelarrow/ddo-map-viewer-normal-channels/main/resources/";
export const ARROWGENE_ITEMLIST =
  "https://raw.githubusercontent.com/sebastian-heinz/Arrowgene.DragonsDogmaOnline/refs/heads/develop/Arrowgene.Ddon.Shared/Files/Assets/itemlist.csv";

export const FORMAL_STAGE_ZH = {
  "200": "白龍神殿雷澤",
  "201": "謁見之庁",
  "202": "工房",
  "203": "港洞",
  "307": "民宅",
};

export const MANUAL_COORDS = {
  "374": { xy: [190, 309], continent: "芬迪姆" },
};

const BRACKET_RE = /\s*[（(][^）)]*[）)]/g;
const SUFFIX_RE =
  /\s*(?:・|　|\s)(?:軽装|女性|男性|フード付き|異なる骨|ファイター|ソーサラー|ハンター|プリースト|シーカー|ウォリアー)$/;

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseCsvObjects(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim().replace(/^#+/, ""));
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0 || (r.length === 1 && !r[0].trim())) continue;
    const obj = {};
    for (let j = 0; j < header.length; j++) {
      obj[header[j]] = r[j] ?? "";
    }
    out.push(obj);
  }
  return out;
}

export async function fetchText(
  url,
  { cacheDir = null, cacheKey = null, retries = 3, timeoutMs = 60000, optional = false } = {}
) {
  const cachePath =
    cacheDir && cacheKey ? path.join(cacheDir, cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_")) : null;
  if (cachePath && fs.existsSync(cachePath) && fs.statSync(cachePath).size > 16) {
    return fs.readFileSync(cachePath, "utf8");
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "*/*" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const text = await res.text();
      if (cachePath) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        fs.writeFileSync(cachePath, text, "utf8");
      }
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  if (optional) {
    console.warn(`[warn] optional fetch failed: ${url} (${lastErr?.message || lastErr})`);
    return null;
  }
  throw new Error(`Failed to fetch ${url} after ${retries} attempts: ${lastErr?.message || lastErr}`);
}

export async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, opts);
  if (text === null) return null;
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

export async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

export function formatEnemyId(value) {
  if (typeof value === "string" && value.startsWith("0x")) {
    return "0x" + value.slice(2).toUpperCase().padStart(6, "0");
  }
  const num = Number(value);
  return "0x" + (num >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

export function lookupNameEntry(mapping, key) {
  const row = mapping?.[key];
  if (row && typeof row === "object") {
    return {
      ja: String(row.jp || row.ja || "").trim(),
      en: String(row.en || "").trim(),
    };
  }
  if (typeof row === "string") {
    return { ja: row.trim(), en: "" };
  }
  return { ja: "", en: "" };
}

export function resolveMonsterZh(jp, zhEnemy) {
  if (!jp) return "";
  if (zhEnemy[jp]) return zhEnemy[jp];
  let cand = jp.replace(BRACKET_RE, "").trim();
  if (zhEnemy[cand]) return zhEnemy[cand];
  for (let i = 0; i < 3; i++) {
    const stripped = cand.replace(SUFFIX_RE, "").trim();
    if (stripped === cand) break;
    cand = stripped;
    if (zhEnemy[cand]) return zhEnemy[cand];
  }
  const head = cand.split(/[・\s　]/)[0];
  return zhEnemy[head] || "";
}

export function resolveStageZh(jp, zhSpot, zhStage) {
  if (!jp) return "";
  return zhSpot[jp] || zhStage[jp] || "";
}

export function continentOfArea(areaId) {
  const a = Number.parseInt(String(areaId ?? ""), 10);
  if (!Number.isFinite(a)) return "";
  if (a === 13) return "魔赤島";
  if (a === 24) return "苦澀黑迷宮";
  if (a >= 14 && a <= 17) return "芬迪姆";
  if (a >= 18 && a <= 23) return "阿克塞爾隆德";
  if (a >= 1 && a <= 13) return "雷斯塔尼亞";
  return "";
}

export function toGrid(wx, wz, v) {
  const sc = v.scale;
  const scz = v.scale_z || sc;
  return [
    Math.floor((v.center_x + wx * sc) / 10),
    Math.floor((v.center_y + wz * scz) / 10),
  ];
}

export function inMapRange(gx, gy, v) {
  return (
    gx >= 0 &&
    gx <= Math.floor(v.img_width / 10) &&
    gy >= 0 &&
    gy <= Math.floor(v.img_height / 10)
  );
}

export function findContainingField(wx, wz, mapParams) {
  let best = null;
  let bestArea = Infinity;
  for (const [field, v] of Object.entries(mapParams || {})) {
    if (!v || !v.scale || v.center_x == null || v.center_y == null) continue;
    const sc = v.scale;
    const scz = v.scale_z || sc;
    const x0 = (0 - v.center_x) / sc;
    const x1 = (v.img_width - v.center_x) / sc;
    const z0 = (0 - v.center_y) / scz;
    const z1 = (v.img_height - v.center_y) / scz;
    if (
      wx < Math.min(x0, x1) ||
      wx > Math.max(x0, x1) ||
      wz < Math.min(z0, z1) ||
      wz > Math.max(z0, z1)
    ) {
      continue;
    }
    const area = (v.img_width || 0) * (v.img_height || 0);
    if (area < bestArea) {
      bestArea = area;
      best = field;
    }
  }
  return best;
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
  fs.renameSync(tmpPath, filePath);
}
