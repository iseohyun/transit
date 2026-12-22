/**
 * 국토교통부 TAGO 시내버스 노선정보(BusRouteInfoInqireService) + OSM 도로망(OSRM 스냅)으로
 * 도시별 실제 시내버스 전체 노선(기점~종점 전체 정류장 순서 + 실제 도로 기반 곡선 경로)을
 * countries/kr/bus/routes/{cityCode}.json 및 index.json으로 생성한다.
 *
 * 쓰는 법:
 *   node tools/build-kr-bus-routes.mjs [--cities 38100,21,38090,38050,38010] [--max 40] [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  fetchDataGoKr,
  listArg,
  parseArgs,
  readJson,
  sha16,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const force = Boolean(args.force);
const maxRoutes = Math.max(5, Number(args.max) || 40);
const delayMs = Number(args.delay) || 90;
const targetCities = listArg(args.cities) || ['38100', '21', '38090', '38050', '38010'];

const ROUTE_BASE = 'https://apis.data.go.kr/1613000/BusRouteInfoInqireService';
const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving/';

const rawDir = path.join(cache, 'raw', 'api', 'tago-city-bus');
const outDir = path.join(REPO_ROOT, 'countries', 'kr', 'bus', 'routes');
fs.mkdirSync(rawDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

const stopsIndex = readJson(path.join(REPO_ROOT, 'countries', 'kr', 'bus', 'stops', 'index.json'), { cities: [] });
const cityMetaByCode = new Map((stopsIndex.cities || []).map((c) => [String(c.code), c]));

const round5 = (n) => Math.round(Number(n) * 1e5) / 1e5;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function selectPrimaryRoutes(routes, limit) {
  const byBaseNo = new Map();
  const typeScore = (tp) => {
    const s = String(tp || '');
    if (/간선|일반|급행/.test(s)) return 0;
    if (/좌석|직행|광역/.test(s)) return 1;
    if (/지선|순환/.test(s)) return 2;
    if (/마을/.test(s)) return 3;
    return 4;
  };
  for (const r of routes) {
    const rawNo = String(r.routeno ?? '').trim();
    if (!rawNo) continue;
    const baseNo = rawNo.replace(/\([^)]*\)/g, '').trim() || rawNo;
    const hasParen = /\(/.test(rawNo);
    const prev = byBaseNo.get(baseNo);
    if (!prev || (prev.hasParen && !hasParen)) {
      byBaseNo.set(baseNo, { r, rawNo, baseNo, hasParen, score: typeScore(r.routetp) });
    }
  }
  const list = [...byBaseNo.values()].sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.baseNo.localeCompare(b.baseNo, 'ko', { numeric: true });
  });
  return list.slice(0, limit).map((x) => x.r);
}

/** OSRM public road-snapping (빌드 시점 정적 도로 기하 생성용 · 실패 시 정류장 좌표 폴백) */
async function snapStopsToRoadGeom(stops, cacheFile) {
  if (!force && fs.existsSync(cacheFile)) {
    const cached = readJson(cacheFile, null);
    if (cached && Array.isArray(cached.geom) && cached.geom.length >= 2) return cached.geom;
  }
  const fallback = stops.map((s) => [round5(s.lng), round5(s.lat)]);
  if (stops.length < 2) return fallback;

  // OSRM은 1회 최대 ~90개 경유지 권장 → 70개씩 청크 분할
  const CHUNK = 70;
  const merged = [];
  for (let i = 0; i < stops.length - 1; i += CHUNK - 1) {
    const slice = stops.slice(i, Math.min(stops.length, i + CHUNK));
    if (slice.length < 2) break;
    const coordStr = slice.map((s) => `${round5(s.lng)},${round5(s.lat)}`).join(';');
    const url = `${OSRM_BASE}${coordStr}?overview=simplified&geometries=geojson&continue_straight=true`;
    let chunkPts = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'transit-data-builder/1.0 (+static bus route geometry)' },
        });
        if (res.ok) {
          const json = await res.json();
          const coords = json?.routes?.[0]?.geometry?.coordinates;
          if (Array.isArray(coords) && coords.length >= 2) {
            chunkPts = coords.map((xy) => [round5(xy[0]), round5(xy[1])]);
            break;
          }
        }
      } catch (_) {
        // retry once
      }
      await sleep(300);
    }
    const pts = chunkPts || slice.map((s) => [round5(s.lng), round5(s.lat)]);
    if (!merged.length) merged.push(...pts);
    else merged.push(...pts.slice(1));
    await sleep(110);
  }
  // 연속 중복 점 제거
  const clean = [];
  for (const pt of merged) {
    const prev = clean[clean.length - 1];
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) clean.push(pt);
  }
  const geom = clean.length >= 2 ? clean : fallback;
  writeJson(cacheFile, { geom }, false);
  return geom;
}

async function buildCity(cityCode) {
  const meta = cityMetaByCode.get(String(cityCode));
  const cityName = meta?.name || `city-${cityCode}`;
  const cityRawDir = path.join(rawDir, String(cityCode));
  fs.mkdirSync(cityRawDir, { recursive: true });

  console.log(`\n[도시 ${cityCode} · ${cityName}] 노선 목록 수집 중...`);
  const listRes = await fetchDataGoKr(
    `${ROUTE_BASE}/getRouteNoList`,
    { _type: 'json', cityCode: String(cityCode), numOfRows: 600, pageNo: 1 },
    { cacheFile: path.join(cityRawDir, 'routes.json'), force, delayMs },
  );
  const allRoutes = apiItemsOf(listRes);
  if (!allRoutes.length) {
    console.warn(`  [건너뜀] 노선 0건`);
    return null;
  }
  const picked = selectPrimaryRoutes(allRoutes, maxRoutes);
  console.log(`  전체 ${allRoutes.length}개 중 대표 ${picked.length}개 노선 정류장 · 도로 기하 구축`);

  const outRoutes = [];
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;

  for (let idx = 0; idx < picked.length; idx++) {
    const r = picked[idx];
    const rid = String(r.routeid || '').trim();
    const rno = String(r.routeno || '').trim();
    if (!rid || !rno) continue;

    const stRes = await fetchDataGoKr(
      `${ROUTE_BASE}/getRouteAcctoThrghSttnList`,
      { _type: 'json', cityCode: String(cityCode), routeId: rid, numOfRows: 300, pageNo: 1 },
      { cacheFile: path.join(cityRawDir, `stops_${rid.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`), force, delayMs },
    );
    const rawStops = apiItemsOf(stRes)
      .filter((s) => Number.isFinite(Number(s.gpslati)) && Number.isFinite(Number(s.gpslong)))
      .map((s) => ({
        ord: Number(s.nodeord) || 0,
        name: String(s.nodenm || '').trim(),
        lat: Number(s.gpslati),
        lng: Number(s.gpslong),
        ars: s.nodeno != null ? String(s.nodeno).trim() : '',
        ud: s.updowncd != null ? String(s.updowncd) : '0',
      }))
      .filter((s) => s.name && !/^\(가상\)|미정차/.test(s.name))
      .sort((a, b) => a.ord - b.ord);

    if (rawStops.length < 4) continue;

    const byUd = new Map();
    for (const s of rawStops) {
      if (!byUd.has(s.ud)) byUd.set(s.ud, []);
      byUd.get(s.ud).push(s);
    }

    const dirs = [];
    for (const [udKey, list] of byUd.entries()) {
      if (list.length < 4) continue;
      // 인접 동일 좌표 제거
      const dedup = [];
      for (const st of list) {
        const prev = dedup[dedup.length - 1];
        if (prev && Math.abs(prev.lat - st.lat) < 1e-5 && Math.abs(prev.lng - st.lng) < 1e-5) continue;
        dedup.push(st);
      }
      if (dedup.length < 4) continue;

      const geomCache = path.join(cityRawDir, `geom_${rid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${udKey}.json`);
      const geom = await snapStopsToRoadGeom(dedup, geomCache);

      for (const st of dedup) {
        if (st.lng < minLng) minLng = st.lng;
        if (st.lng > maxLng) maxLng = st.lng;
        if (st.lat < minLat) minLat = st.lat;
        if (st.lat > maxLat) maxLat = st.lat;
      }

      dirs.push({
        stops: dedup.map((s) => (s.ars ? [s.name, round5(s.lat), round5(s.lng), s.ars] : [s.name, round5(s.lat), round5(s.lng)])),
        geom,
      });
    }
    if (!dirs.length) continue;

    outRoutes.push({
      id: rid,
      no: rno,
      type: String(r.routetp || '일반버스'),
      start: String(r.startnodenm || dirs[0].stops[0][0] || ''),
      end: String(r.endnodenm || dirs[0].stops[dirs[0].stops.length - 1][0] || ''),
      dirs,
    });
    if ((idx + 1) % 10 === 0 || idx === picked.length - 1) {
      console.log(`    진행 ${idx + 1}/${picked.length} (구축 ${outRoutes.length}개)`);
    }
  }

  if (!outRoutes.length) return null;

  const doc = {
    v: 1,
    builtAt: today(),
    code: String(cityCode),
    name: cityName,
    count: outRoutes.length,
    routes: outRoutes,
  };
  const outPath = path.join(outDir, `${cityCode}.json`);
  writeJson(outPath, doc, false);
  const buf = fs.readFileSync(outPath);
  const bbox = Number.isFinite(minLng)
    ? [round5(minLng), round5(minLat), round5(maxLng), round5(maxLat)]
    : meta?.bbox || null;

  console.log(`  저장 완료: countries/kr/bus/routes/${cityCode}.json (${outRoutes.length}개 노선 · ${(buf.length / 1024).toFixed(1)}KB)`);
  return {
    code: String(cityCode),
    name: cityName,
    count: outRoutes.length,
    bbox,
    file: `bus/routes/${cityCode}.json`,
    bytes: buf.length,
    gz: zlib.gzipSync(buf).length,
    hash: sha16(buf),
  };
}

// 기존 index.json에 있던 다른 도시는 보존하고 대상 도시만 갱신
const prevIdx = readJson(path.join(outDir, 'index.json'), { cities: [] });
const cityEntries = new Map((prevIdx.cities || []).map((c) => [String(c.code), c]));

for (const code of targetCities) {
  const built = await buildCity(code);
  if (built) cityEntries.set(built.code, built);
}

const cities = [...cityEntries.values()].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
writeJson(
  path.join(outDir, 'index.json'),
  {
    v: 1,
    builtAt: today(),
    cityCount: cities.length,
    routeCount: cities.reduce((acc, c) => acc + (c.count || 0), 0),
    cities,
  },
  true,
);
console.log(`\ncountries/kr/bus/routes/index.json 저장 완료: ${cities.length}개 도시 · 총 ${cities.reduce((a, c) => a + (c.count || 0), 0)}개 노선`);
