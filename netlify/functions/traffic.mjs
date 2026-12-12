import { getStore } from "@netlify/blobs";

// JustRouting API（官方文档 https://docs.justrouting.tech）
// - 认证：Authorization: Bearer <JUSTROUTING_API_KEY>
// - 距离矩阵：GET /table/v1/driving/{lng,lat;lng,lat;...}?sources=0&annotations=duration,distance
// - 地理编码：GET /geocode/v1/search?text=...&filter=countrycode:my&limit=1
// - 免费方案：100 次/天、5 次/秒；1 个 HTTP 请求算 1 次（矩阵不按格子计费）
// - 路网基于 OpenStreetMap + OSRM，不含实时交通 / 事故 / 施工数据
const API_BASE = "https://api.justrouting.tech";
const PROFILE = "driving";

// 每日自用上限：低于官方 100 次，预留余量给后台手动测试
const DAILY_LIMIT = 90;
// 自定义地点地理编码每日上限，避免随意输入耗尽额度
const DAILY_GEOCODE_LIMIT = 30;
// 路网估算车程变化很慢（地图约两周更新一次），缓存 12 小时
const MATRIX_TTL_MS = 12 * 60 * 60 * 1000;
const GEOCODE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 12000;

// 固定出发点（坐标来自 OpenStreetMap）
const ORIGINS = {
  "aeon-tebrau": { name: "AEON Tebrau City", lng: 103.79548, lat: 1.54931 },
  "mount-austin": { name: "Mount Austin", lng: 103.78601, lat: 1.55065 },
  "jb-sentral": { name: "JB Sentral / CIQ", lng: 103.7645, lat: 1.46328 },
  masai: { name: "Masai", lng: 103.88543, lat: 1.4865 },
  "johor-jaya": { name: "Johor Jaya", lng: 103.80242, lat: 1.54281 },
  skudai: { name: "Skudai", lng: 103.6621, lat: 1.53697 },
  "bukit-indah": { name: "Bukit Indah", lng: 103.65956, lat: 1.48007 },
  senai: { name: "Senai International Airport", lng: 103.66721, lat: 1.64182 }
};

// [方向, 名称, 经度, 纬度]
const DESTINATIONS = [
  ["市中心 / 南边", "City Square", 103.76423, 1.46191],
  ["市中心 / 南边", "Plaza Pelangi", 103.76515, 1.48016],
  ["市中心 / 南边", "Hospital Sultanah Aminah", 103.7469, 1.46008],
  ["市中心 / 南边", "KSL City Mall", 103.76232, 1.48536],
  ["市中心 / 南边", "Larkin Sentral", 103.74256, 1.49571],
  ["市中心 / 南边", "Mid Valley Southkey", 103.77775, 1.50097],
  ["市中心 / 南边", "Danga Bay", 103.71846, 1.48118],
  ["市中心 / 南边", "Komtar JBCC", 103.7626, 1.46373],
  ["东边", "Permas Jaya", 103.81647, 1.49596],
  ["东边", "Masai", 103.88543, 1.4865],
  ["东边", "Mount Austin", 103.78601, 1.55065],
  ["东边", "AEON Mall Tebrau City", 103.79548, 1.54931],
  ["东边", "Taman Molek", 103.79084, 1.52858],
  ["东边", "Johor Jaya", 103.80242, 1.54281],
  ["东边", "Setia Indah", 103.7577, 1.57279],
  ["东北边", "Ulu Tiram", 103.82088, 1.59936],
  ["东北边", "Kota Tinggi", 103.9007, 1.73367],
  ["西边", "AEON Mall Bukit Indah", 103.65582, 1.48153],
  ["西边", "Puteri Harbour", 103.66239, 1.424],
  ["西边", "Paradigm Mall Johor Bahru", 103.68526, 1.51618],
  ["西边", "LEGOLAND Malaysia", 103.62948, 1.42777],
  ["西边", "Sutera Mall", 103.67146, 1.51714],
  ["西边", "Skudai", 103.6621, 1.53697],
  ["西边", "Pulai", 103.62042, 1.48172],
  ["西边", "Gelang Patah", 103.58727, 1.44942],
  ["西边", "Pontian", 103.38869, 1.48683],
  ["北边", "Setia Tropika", 103.71837, 1.54624],
  ["北边", "Johor Premium Outlets", 103.62198, 1.60375],
  ["北边", "Senai International Airport", 103.66721, 1.64182],
  ["北边", "AEON Mall Kulai", 103.61718, 1.64042]
];

const NOT_AVAILABLE = {
  traffic: "JustRouting 基于 OpenStreetMap 路网计算，不提供实时交通。车程为无拥堵路网估算。",
  incidents: "尚未接入可靠的新山事故数据源。",
  roadworks: "尚未接入可靠的新山施工数据源。"
};

const json = (body, status = 200, extraHeaders = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extraHeaders } });

const utcDay = () => new Date().toISOString().slice(0, 10);
const coordKey = (lng, lat) => `${lng.toFixed(5)},${lat.toFixed(5)}`;
const sha = async (text) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
};

class QuotaError extends Error {}
class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// ---- 每日额度（按 UTC 日期计数，所有部署共享同一个 API Key 的额度）----
async function readQuota(store) {
  const day = utcDay();
  const q = (await store.get(`quota/${day}`, { type: "json" })) || { count: 0, geocode: 0 };
  return { day, ...q };
}

async function consumeQuota(store, kind) {
  const q = await readQuota(store);
  if (q.blockedUntil && Date.now() < q.blockedUntil) {
    throw new QuotaError("JustRouting 额度暂时用尽，请稍后再试。");
  }
  if (q.count >= DAILY_LIMIT) {
    throw new QuotaError(`今日 JustRouting 请求已达 ${DAILY_LIMIT} 次上限（免费额度 100 次/天），请明天再查询。`);
  }
  if (kind === "geocode" && q.geocode >= DAILY_GEOCODE_LIMIT) {
    throw new QuotaError(`今日自定义地点查询已达 ${DAILY_GEOCODE_LIMIT} 次上限，请改用预设出发点。`);
  }
  const next = { count: q.count + 1, geocode: q.geocode + (kind === "geocode" ? 1 : 0) };
  if (q.blockedUntil) next.blockedUntil = q.blockedUntil;
  await store.setJSON(`quota/${q.day}`, next);
  return next;
}

async function recordUpstreamLimit(store, response) {
  const remaining = response.headers.get("X-RateLimit-Remaining");
  const retryAfter = Number(response.headers.get("Retry-After"));
  if (response.status !== 429 && remaining !== "0") return;
  const q = await readQuota(store);
  const until = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60 * 60 * 1000);
  await store.setJSON(`quota/${q.day}`, { count: q.count, geocode: q.geocode, blockedUntil: until });
}

// ---- 调用 JustRouting ----
async function callJustRouting(store, key, path, kind) {
  await consumeQuota(store, kind);
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (error) {
    throw new UpstreamError(`无法连接 JustRouting：${error.name === "TimeoutError" ? "请求超时" : error.message}`, 502);
  }
  await recordUpstreamLimit(store, response);
  let data = null;
  try {
    data = await response.json();
  } catch {}
  if (response.status === 401) throw new UpstreamError("JUSTROUTING_API_KEY 无效或已撤销，请在 Netlify 环境变量中更新。", 502);
  if (response.status === 429) throw new QuotaError("JustRouting 回报额度已用尽（429），请稍后再试。");
  if (!response.ok || !data) {
    const detail = data?.message || data?.error || data?.code || `HTTP ${response.status}`;
    throw new UpstreamError(`JustRouting API 错误：${detail}`, 502);
  }
  return data;
}

async function geocodeCustom(store, key, text) {
  const cacheKey = `geocode/${await sha(text.toLowerCase())}`;
  const cached = await store.get(cacheKey, { type: "json" });
  if (cached && Date.now() - cached.savedAt < GEOCODE_TTL_MS) return cached.place;

  const params = new URLSearchParams({
    text,
    limit: "1",
    filter: "countrycode:my",
    bias: "proximity:103.7618,1.4927",
    lang: "en"
  });
  const data = await callJustRouting(store, key, `/geocode/v1/search?${params}`, "geocode");
  const hit = data.results?.[0];
  if (!hit || !Number.isFinite(hit.lon) || !Number.isFinite(hit.lat)) return null;
  if (hit.country_code && hit.country_code !== "my") return null;
  const place = { name: hit.formatted || text, lng: hit.lon, lat: hit.lat };
  await store.setJSON(cacheKey, { place, savedAt: Date.now() });
  return place;
}

async function fetchMatrix(store, key, origin) {
  const coords = [[origin.lng, origin.lat], ...DESTINATIONS.map(([, , lng, lat]) => [lng, lat])]
    .map(([lng, lat]) => `${lng},${lat}`)
    .join(";");
  const params = new URLSearchParams({ sources: "0", annotations: "duration,distance" });
  const data = await callJustRouting(store, key, `/table/v1/${PROFILE}/${coords}?${params}`, "table");
  if (data.code !== "Ok" || !Array.isArray(data.durations?.[0])) {
    throw new UpstreamError(`JustRouting 未能计算路线：${data.message || data.code || "未知错误"}`, 502);
  }
  // 矩阵第 0 列是出发点本身，目的地从第 1 列开始
  const durations = data.durations[0];
  const distances = data.distances?.[0] || [];
  return DESTINATIONS.map(([group, name, lng, lat], i) => ({
    group,
    name,
    lng,
    lat,
    duration: typeof durations[i + 1] === "number" ? durations[i + 1] : null,
    distance: typeof distances[i + 1] === "number" ? distances[i + 1] : null
  }));
}

export default async (request) => {
  const key = process.env.JUSTROUTING_API_KEY;
  if (!key) return json({ error: "Netlify 尚未设置 JUSTROUTING_API_KEY。" }, 503);

  const url = new URL(request.url);
  const originId = (url.searchParams.get("origin") || "").trim();
  const customText = (url.searchParams.get("custom") || "").trim();
  const store = getStore({ name: "jb-traffic-justrouting", consistency: "strong" });

  try {
    let origin = ORIGINS[originId];
    if (!origin) {
      if (originId !== "custom" || customText.length < 3 || customText.length > 200) {
        return json({ error: "请选择预设出发点，或输入 3–200 字的自定义地点。" }, 400);
      }
      origin = await geocodeCustom(store, key, customText);
      if (!origin) return json({ error: "JustRouting 找不到该马来西亚地点，请输入更完整的地址。" }, 404);
    }

    const cacheKey = `matrix/${PROFILE}/${coordKey(origin.lng, origin.lat)}`;
    const cached = await store.get(cacheKey, { type: "json" });
    let routes;
    let fetchedAt;
    let cacheState = "fresh";

    if (cached && Date.now() - cached.savedAt < MATRIX_TTL_MS) {
      ({ routes } = cached);
      fetchedAt = new Date(cached.savedAt).toISOString();
      cacheState = "cached";
    } else {
      try {
        routes = await fetchMatrix(store, key, origin);
        fetchedAt = new Date().toISOString();
        await store.setJSON(cacheKey, { routes, savedAt: Date.now() });
      } catch (error) {
        // 额度用尽或上游故障时，若有旧缓存则返回旧数据并明确标注
        if (!cached) throw error;
        ({ routes } = cached);
        fetchedAt = new Date(cached.savedAt).toISOString();
        cacheState = "stale";
      }
    }

    const quota = await readQuota(store);
    return json({
      provider: "JustRouting",
      profile: PROFILE,
      origin,
      routes,
      fetchedAt,
      cache: cacheState,
      quota: { used: quota.count, limit: DAILY_LIMIT, day: quota.day },
      realtime: { traffic: null, incidents: null, roadworks: null, notes: NOT_AVAILABLE }
    });
  } catch (error) {
    if (error instanceof QuotaError) return json({ error: error.message }, 429);
    if (error instanceof UpstreamError) return json({ error: error.message }, error.status);
    return json({ error: `服务器请求失败：${error.message}` }, 500);
  }
};
