/**
 * countries/kr/ 아래의 모든 Phase 1 · Phase 2 산출물을 스캔해 countries/kr/manifest.json을 일관되게 갱신한다.
 * 여러 도메인 빌더(build-kr-osm · build-kr-subway · build-kr-rail · build-kr-bus · build-kr-bus-stops · build-kr-air)가
 * 각각 파일을 만든 뒤, 이 도구를 실행하고 이어서 node tools/catalog.mjs를 돌린다.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { REPO_ROOT, SOURCES, readJson, sha16, today, writeJson } from './lib.mjs';

const krDir = path.join(REPO_ROOT, 'countries', 'kr');
const mfPath = path.join(krDir, 'manifest.json');
const prev = readJson(mfPath, {});

/** 알려진 기본 파일 메타 정의 (존재하는 파일만 포함) */
const CORE_SPECS = [
  { file: 'air/airports.json', category: 'air', kind: 'airports', source: 'ourairports', countOf: (d) => d.count ?? d.airports?.length },
  { file: 'air/schedules.json', category: 'air', kind: 'schedules', source: 'iiac-schedule', sources: ['tago-domestic-air', 'iiac-schedule', 'kac-schedule'], countOf: (d) => d.flightCount ?? d.flights?.length },
  { file: 'rail/stations.json', category: 'rail', kind: 'stations', source: 'geofabrik', sources: ['geofabrik', 'tago-train'], countOf: (d) => d.count ?? d.stations?.length },
  { file: 'rail/lines.json', category: 'rail', kind: 'lines', source: 'geofabrik', countOf: (d) => d.count ?? d.lines?.length },
  { file: 'rail/tracks.json', category: 'rail', kind: 'tracks', source: 'geofabrik', countOf: (d) => d.count ?? d.tracks?.length },
  { file: 'rail/timetables.json', category: 'rail', kind: 'timetables', source: 'tago-train', countOf: (d) => d.trainCount ?? d.trains?.length },
  { file: 'subway/networks.json', category: 'subway', kind: 'networks', source: 'geofabrik', sources: ['geofabrik', 'kr-subway-standard'], countOf: (d) => d.count ?? d.networks?.length },
  { file: 'subway/stations.json', category: 'subway', kind: 'stations', source: 'geofabrik', sources: ['geofabrik', 'kr-subway-standard'], countOf: (d) => d.count ?? d.stations?.length },
  { file: 'subway/tracks.json', category: 'subway', kind: 'tracks', source: 'geofabrik', countOf: (d) => d.count ?? d.tracks?.length },
  { file: 'subway/schedules.json', category: 'subway', kind: 'schedules', source: 'kr-subway-standard', countOf: (d) => d.stationEntries ?? d.lineCount },
  { file: 'bus/terminals.json', category: 'bus', kind: 'terminals', source: 'geofabrik', sources: ['geofabrik', 'tago-express-bus', 'tago-intercity-bus'], countOf: (d) => d.count ?? d.terminals?.length },
  { file: 'bus/intercity.json', category: 'bus', kind: 'intercity', source: 'tago-express-bus', sources: ['tago-express-bus', 'tago-intercity-bus'], countOf: (d) => d.routeCount ?? d.routes?.length },
  { file: 'bus/airport.json', category: 'bus', kind: 'airport', source: 'kac-airport-bus', countOf: (d) => d.count ?? d.routes?.length },
  { file: 'bus/stops/index.json', category: 'bus', kind: 'bus-stops-index', source: 'kr-bus-stop-standard', countOf: (d) => d.cityCount ?? d.cities?.length },
  { file: 'bus/routes/index.json', category: 'bus', kind: 'bus-routes-index', source: 'tago-bus-route', countOf: (d) => d.cityCount ?? d.cities?.length },
  { file: 'parking/index.json', category: 'parking', kind: 'parking-index', source: 'kr-parking-standard', countOf: (d) => d.provinceCount ?? d.provinces?.length },
];

const files = [];
const usedSourceIds = new Set();

for (const spec of CORE_SPECS) {
  const full = path.join(krDir, spec.file);
  if (!fs.existsSync(full)) continue;
  const buf = fs.readFileSync(full);
  const data = JSON.parse(buf.toString('utf8'));
  const entry = {
    file: spec.file,
    category: spec.category,
    kind: spec.kind,
    count: spec.countOf(data) ?? 0,
    source: spec.source,
    ...(spec.sources ? { sources: spec.sources } : {}),
    bytes: buf.length,
    gz: zlib.gzipSync(buf).length,
    hash: sha16(buf),
  };
  files.push(entry);
  usedSourceIds.add(spec.source);
  for (const s of spec.sources ?? []) usedSourceIds.add(s);
}

// 도시별 시내버스 정류장 분할 파일 (lazy: true, category: 'bus-stops')
const stopsDir = path.join(krDir, 'bus', 'stops');
if (fs.existsSync(stopsDir)) {
  const stopFiles = fs
    .readdirSync(stopsDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const f of stopFiles) {
    const rel = `bus/stops/${f}`;
    const full = path.join(stopsDir, f);
    const buf = fs.readFileSync(full);
    const data = JSON.parse(buf.toString('utf8'));
    files.push({
      file: rel,
      category: 'bus-stops',
      kind: 'bus-stops',
      cityCode: String(data.code ?? path.basename(f, '.json')),
      cityName: data.name ?? '',
      count: data.count ?? data.stops?.length ?? 0,
      lazy: true,
      source: 'kr-bus-stop-standard',
      bytes: buf.length,
      gz: zlib.gzipSync(buf).length,
      hash: sha16(buf),
    });
    usedSourceIds.add('kr-bus-stop-standard');
  }
}

// 도시별 시내버스 전체 노선 분할 파일 (lazy: true, category: 'bus-routes')
const routesDir = path.join(krDir, 'bus', 'routes');
if (fs.existsSync(routesDir)) {
  const routeFiles = fs
    .readdirSync(routesDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const f of routeFiles) {
    const rel = `bus/routes/${f}`;
    const full = path.join(routesDir, f);
    const buf = fs.readFileSync(full);
    const data = JSON.parse(buf.toString('utf8'));
    files.push({
      file: rel,
      category: 'bus-routes',
      kind: 'bus-routes',
      cityCode: String(data.code ?? path.basename(f, '.json')),
      cityName: data.name ?? '',
      count: data.count ?? data.routes?.length ?? 0,
      lazy: true,
      source: 'tago-bus-route',
      bytes: buf.length,
      gz: zlib.gzipSync(buf).length,
      hash: sha16(buf),
    });
    usedSourceIds.add('tago-bus-route');
  }
}

// 17개 시도별 주차장 분할 파일 (lazy: true, category: 'parking-lots')
const parkingDir = path.join(krDir, 'parking');
if (fs.existsSync(parkingDir)) {
  const pFiles = fs
    .readdirSync(parkingDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const f of pFiles) {
    const rel = `parking/${f}`;
    const full = path.join(parkingDir, f);
    const buf = fs.readFileSync(full);
    const data = JSON.parse(buf.toString('utf8'));
    files.push({
      file: rel,
      category: 'parking-lots',
      kind: 'parking-lots',
      regionCode: String(data.code ?? path.basename(f, '.json')),
      regionName: data.name ?? '',
      count: data.count ?? data.lots?.length ?? 0,
      lazy: true,
      source: 'kr-parking-standard',
      bytes: buf.length,
      gz: zlib.gzipSync(buf).length,
      hash: sha16(buf),
    });
    usedSourceIds.add('kr-parking-standard');
  }
}

// 출처 목록 조립
const sourceCategories = new Map();
for (const f of files) {
  for (const sid of f.sources ?? [f.source]) {
    if (!sourceCategories.has(sid)) sourceCategories.set(sid, new Set());
    sourceCategories.get(sid).add(f.category);
  }
}

const sources = [...usedSourceIds]
  .filter((id) => SOURCES.sources[id])
  .map((id) => {
    const def = SOURCES.sources[id];
    const cats = [...(sourceCategories.get(id) ?? [])];
    return {
      id,
      name: def.name,
      categories: cats,
      license: def.license,
      ...(def.licenseUrl ? { licenseUrl: def.licenseUrl } : {}),
      attribution: def.attribution,
      ...(def.license === 'ODbL 1.0' ? { shareAlike: 'ODbL 1.0' } : {}),
    };
  });

const manifest = {
  title: '대한민국 교통 자료(공항 · 철도 · 도시철도 · 버스 · 운행정보)',
  country: 'kr',
  name: '대한민국',
  nameEn: 'South Korea',
  builtAt: today(),
  tool: 'tools/sync-kr-manifest.mjs',
  ...(prev.osm ? { osm: prev.osm } : {}),
  sources,
  files,
};

writeJson(mfPath, manifest, true);
const coreCount = files.filter((f) => !f.lazy).length;
const lazyCount = files.filter((f) => f.lazy).length;
console.log(`countries/kr/manifest.json 갱신 완료: 핵심 ${coreCount}파일 + 지연(lazy) ${lazyCount}파일 · 출처 ${sources.length}종`);
