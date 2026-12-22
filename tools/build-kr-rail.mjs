/**
 * 국토교통부 TAGO 열차정보 → 한국 철도 역 보강 및 간선 시간표 빌드.
 *
 * 입력:
 *   - countries/kr/rail/stations.json (Phase 1 OSM 철도역)
 *   - <캐시>/raw/api/tago-train/vehicles.json
 *   - <캐시>/raw/api/tago-train/cities.json
 *   - <캐시>/raw/api/tago-train/stations/*.json
 *   - <캐시>/raw/api/tago-train/schedules/*.json
 *
 * 출력:
 *   - countries/kr/rail/stations.json   (TAGO nodeId · cityCode · cityName · grades 병합, 비철도 노이즈 제거)
 *   - countries/kr/rail/timetables.json (주요 간선 평일/주말 열차 시간표 · 구간 요약)
 *
 * 쓰는 법:
 *   node tools/build-kr-rail.mjs [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  haversineM,
  parseArgs,
  readJson,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);

const trainCache = path.join(cache, 'raw', 'api', 'tago-train');
const sttnDir = path.join(trainCache, 'stations');
const schedDir = path.join(trainCache, 'schedules');
const stationsFile = path.join(REPO_ROOT, 'countries', 'kr', 'rail', 'stations.json');
const timetablesFile = path.join(REPO_ROOT, 'countries', 'kr', 'rail', 'timetables.json');

/** 시도코드별 대략 중심 좌표 (동명이역 예: 판교(경기) vs 판교(충남) 구분용) */
const CITY_CENTER = {
  11: [37.5665, 126.978],  // 서울특별시
  12: [36.48, 127.289],    // 세종특별자치시
  21: [35.1796, 129.0756], // 부산광역시
  22: [35.8714, 128.6014], // 대구광역시
  23: [37.4563, 126.7052], // 인천광역시
  24: [35.1595, 126.8526], // 광주광역시
  25: [36.3504, 127.3845], // 대전광역시
  26: [35.5384, 129.3114], // 울산광역시
  31: [37.4138, 127.5183], // 경기도
  32: [37.8228, 128.1555], // 강원특별자치도
  33: [36.6357, 127.4917], // 충청북도
  34: [36.5184, 126.8],    // 충청남도
  35: [35.7175, 127.153],  // 전북특별자치도
  36: [34.8679, 126.991],  // 전라남도
  37: [36.4919, 128.8889], // 경상북도
  38: [35.4606, 128.2132], // 경상남도
};

/** 열차 등급 표시 우선순위 */
const GRADE_ORDER = [
  'KTX',
  'KTX-청룡',
  'KTX-산천',
  'KTX-산천(A-type)',
  'KTX-산천(B-type)',
  'KTX-이음',
  'SRT',
  'ITX-새마을',
  'ITX-청춘',
  'ITX-마음',
  '새마을호',
  '무궁화호',
  '누리로',
  '통근열차',
  'AREX직통',
];
const gradeRank = (g) => {
  const i = GRADE_ORDER.indexOf(g);
  return i >= 0 ? i : 999;
};
const sortGrades = (list) => [...new Set(list)].sort((a, b) => gradeRank(a) - gradeRank(b) || a.localeCompare(b, 'ko'));

/** TAGO 미매칭 역 중 명백한 비철도 관광 케이블카 · 모노레일 · 선착장 노이즈 판별 */
const NOISE_NAME_RE = /상부승강장|하부승강장|승강장|모노레일|선착장|삭도|추추스테이션|팔각정|월미바다/;
const NOISE_OPERATOR_RE = /남이섬|모노레일|시설관리공단|관광개발|호텔|추추파크/;

const normName = (s) => String(s || '').trim().replace(/\s+/g, '').toUpperCase();
const stripParens = (s) => normName(s).replace(/[()]/g, '');
const baseName = (s) => normName(s).replace(/\(.*?\)/g, '');

const parseTagoDateTimeMs = (s) => {
  const t = String(s || '').trim();
  if (!/^\d{14}$/.test(t)) return null;
  return Date.UTC(
    Number(t.slice(0, 4)),
    Number(t.slice(4, 6)) - 1,
    Number(t.slice(6, 8)),
    Number(t.slice(8, 10)),
    Number(t.slice(10, 12)),
    Number(t.slice(12, 14)),
  );
};
const hhmmFromTago = (s) => {
  const t = String(s || '').trim();
  return /^\d{14}$/.test(t) ? `${t.slice(8, 10)}:${t.slice(10, 12)}` : '';
};

// ───────────────────────── 1. TAGO 마스터 읽기 ─────────────────────────
const fetchMeta = readJson(path.join(trainCache, 'fetch-meta.json'), {});
const sampleWd = String(fetchMeta?.sampleDates?.wd || '20261223');
const sampleWe = String(fetchMeta?.sampleDates?.we || '20261226');

const vehicles = apiItemsOf(readJson(path.join(trainCache, 'vehicles.json')))
  .map((v) => ({ id: String(v.vehiclekndid).trim(), name: String(v.vehiclekndnm).trim() }))
  .sort((a, b) => a.id.localeCompare(b.id, 'en'));

const cities = apiItemsOf(readJson(path.join(trainCache, 'cities.json')));
const cityNameByCode = new Map(cities.map((c) => [String(c.citycode).trim(), String(c.cityname).trim()]));

const tagoStations = [];
const tagoById = new Map();
for (const file of fs.readdirSync(sttnDir).filter((f) => f.endsWith('.json')).sort()) {
  const cityCode = file.replace(/(?:_p\d+)?\.json$/, '');
  const cityName = cityNameByCode.get(cityCode) ?? cityCode;
  for (const it of apiItemsOf(readJson(path.join(sttnDir, file)))) {
    const nodeId = String(it.nodeid).trim();
    const nodeName = String(it.nodename).trim();
    if (tagoById.has(nodeId)) continue;
    const rec = { nodeId, nodeName, cityCode, cityName };
    tagoById.set(nodeId, rec);
    tagoStations.push(rec);
  }
}

const tagoByExact = new Map();
const tagoByStripped = new Map();
const tagoByBase = new Map();
for (const t of tagoStations) {
  for (const [map, key] of [
    [tagoByExact, normName(t.nodeName)],
    [tagoByStripped, stripParens(t.nodeName)],
    [tagoByBase, baseName(t.nodeName)],
  ]) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
}

function matchTagoStation(st) {
  const candidates = [st.name, st.altName].filter(Boolean);
  const pickNearest = (arr) => {
    if (!arr || !arr.length) return null;
    if (arr.length === 1) return arr[0];
    let best = arr[0];
    let bestD = Infinity;
    for (const cand of arr) {
      const c = CITY_CENTER[cand.cityCode];
      if (!c) continue;
      const d = haversineM(st.lat, st.lng, c[0], c[1]);
      if (d < bestD) { bestD = d; best = cand; }
    }
    return best;
  };
  for (const name of candidates) {
    const hit = pickNearest(tagoByExact.get(normName(name)))
      || pickNearest(tagoByStripped.get(stripParens(name)))
      || pickNearest(tagoByBase.get(baseName(name)));
    if (hit) return hit;
  }
  return null;
}

// ───────────────────────── 2. 기존 stations.json 매칭 · 노이즈 필터 ─────────────────────────
const prevStationsJson = readJson(stationsFile);
if (!prevStationsJson?.stations) throw new Error(`기존 철도역 파일이 없습니다: ${stationsFile}`);

const keptStations = [];
const stationByNodeId = new Map();
const removedNoise = [];
let matchedCount = 0;

for (const raw of prevStationsJson.stations) {
  // 재실행 멱등성을 위해 기존 병합 필드 제거 후 원본 필드 보존
  const { nodeId: _n, cityCode: _c, cityName: _cn, grades: _g, ...base } = raw;
  const hit = matchTagoStation(base);
  if (hit) {
    matchedCount++;
    const enriched = {
      ...base,
      nodeId: hit.nodeId,
      cityCode: hit.cityCode,
      cityName: hit.cityName,
    };
    keptStations.push(enriched);
    stationByNodeId.set(hit.nodeId, enriched);
  } else if (NOISE_NAME_RE.test(base.name || '') || NOISE_OPERATOR_RE.test(base.operator || '')) {
    removedNoise.push(`${base.name}(${base.operator || 'unknown'})`);
  } else {
    keptStations.push({ ...base });
  }
}

console.log(
  `철도역 매칭: 전체 ${prevStationsJson.stations.length} → 노이즈 제거 ${removedNoise.length}건 → 유지 ${keptStations.length}개`
  + ` (TAGO 매칭 ${matchedCount}/${keptStations.length} = ${((matchedCount / keptStations.length) * 100).toFixed(1)}%)`,
);

// ───────────────────────── 3. 시간표 집계 · 평일/주말 중복 제거 ─────────────────────────
const observedGradesByNode = new Map(); // nodeId -> Set(grade)
const corridorBuckets = new Map(); // fromId|toId -> { fromId, toId, from, to, wdCount, weCount, grades, mins, fares, deps }
const trainMap = new Map(); // fromId|toId|no|grade|dep|arr -> { ... }

let rawTrainRows = 0;
let unmappedNodeIds = new Set();

for (const file of fs.readdirSync(schedDir).filter((f) => f.endsWith('.json')).sort()) {
  const m = file.match(/^(\d{8})_(NAT[A-Z0-9]+)_(NAT[A-Z0-9]+)(?:_p\d+)?\.json$/);
  if (!m) continue;
  const [, dayStr, depNodeId, arrNodeId] = m;
  const isWd = dayStr === sampleWd;
  const isWe = dayStr === sampleWe;
  if (!isWd && !isWe) continue;

  const fromSt = stationByNodeId.get(depNodeId);
  const toSt = stationByNodeId.get(arrNodeId);
  if (!fromSt) unmappedNodeIds.add(depNodeId);
  if (!toSt) unmappedNodeIds.add(arrNodeId);
  const fromId = fromSt?.id ?? depNodeId;
  const toId = toSt?.id ?? arrNodeId;
  const fromName = fromSt?.name ?? tagoById.get(depNodeId)?.nodeName ?? depNodeId;
  const toName = toSt?.name ?? tagoById.get(arrNodeId)?.nodeName ?? arrNodeId;

  const items = apiItemsOf(readJson(path.join(schedDir, file)));
  if (!items.length) continue;

  const ck = `${fromId}|${toId}`;
  let cb = corridorBuckets.get(ck);
  if (!cb) {
    cb = {
      fromId,
      toId,
      from: fromName,
      to: toName,
      wdSeen: new Set(),
      weSeen: new Set(),
      grades: new Set(),
      mins: [],
      fares: [],
      deps: [],
    };
    corridorBuckets.set(ck, cb);
  }

  for (const it of items) {
    rawTrainRows++;
    const no = String(it.trainno ?? '').trim().replace(/^0+(?=\d)/, '');
    const grade = String(it.traingradename ?? '').trim();
    const dep = hhmmFromTago(it.depplandtime);
    const arr = hhmmFromTago(it.arrplandtime);
    const depMs = parseTagoDateTimeMs(it.depplandtime);
    const arrMs = parseTagoDateTimeMs(it.arrplandtime);
    if (!no || !grade || !dep || !arr || depMs === null || arrMs === null) continue;

    const min = Math.round((arrMs - depMs) / 60000);
    if (!Number.isFinite(min) || min <= 0 || min > 1200) continue;
    const rawFare = Number(it.adultcharge);
    const fare = Number.isFinite(rawFare) && rawFare > 0 ? rawFare : null;

    // 역별 관측 등급 기록
    for (const nid of [depNodeId, arrNodeId]) {
      if (!observedGradesByNode.has(nid)) observedGradesByNode.set(nid, new Set());
      observedGradesByNode.get(nid).add(grade);
    }

    const tk = `${fromId}|${toId}|${no}|${grade}|${dep}|${arr}`;
    if (isWd) cb.wdSeen.add(tk);
    if (isWe) cb.weSeen.add(tk);
    cb.grades.add(grade);
    cb.mins.push(min);
    if (fare !== null) cb.fares.push(fare);
    cb.deps.push(dep);

    let tr = trainMap.get(tk);
    if (!tr) {
      tr = { fromId, toId, no, grade, dep, arr, min, fare, wd: false, we: false };
      trainMap.set(tk, tr);
    }
    if (isWd) tr.wd = true;
    if (isWe) tr.we = true;
    if (tr.fare === null && fare !== null) tr.fare = fare;
  }
}

if (unmappedNodeIds.size) {
  console.warn(`   ⚠ stations.json 미매핑 OD nodeId: ${[...unmappedNodeIds].join(', ')}`);
}

// ───────────────────────── 4. stations.json에 observed grades 병합 및 기록 ─────────────────────────
let stationsWithGrades = 0;
for (const st of keptStations) {
  const fromTypes = (st.types ?? []).filter((t) => t && t !== 'general');
  const fromSched = st.nodeId && observedGradesByNode.has(st.nodeId)
    ? [...observedGradesByNode.get(st.nodeId)]
    : [];
  const merged = sortGrades([...fromTypes, ...fromSched]);
  if (merged.length) {
    st.grades = merged;
    stationsWithGrades++;
  }
}

const outStationsPayload = {
  ...prevStationsJson,
  v: 1,
  builtAt: today(),
  count: keptStations.length,
  stations: keptStations,
};
const stBytes = writeJson(stationsFile, outStationsPayload, false);
const stGz = zlib.gzipSync(fs.readFileSync(stationsFile)).length;

// ───────────────────────── 5. timetables.json 생성 ─────────────────────────
const corridors = [...corridorBuckets.values()]
  .map((cb) => {
    const sortedDeps = [...cb.deps].sort();
    const out = {
      fromId: cb.fromId,
      toId: cb.toId,
      from: cb.from,
      to: cb.to,
      grades: sortGrades([...cb.grades]),
      wdCount: cb.wdSeen.size,
      weCount: cb.weSeen.size,
      minMin: Math.min(...cb.mins),
      maxMin: Math.max(...cb.mins),
      minFare: cb.fares.length ? Math.min(...cb.fares) : null,
      maxFare: cb.fares.length ? Math.max(...cb.fares) : null,
      first: sortedDeps[0],
      last: sortedDeps[sortedDeps.length - 1],
    };
    return out;
  })
  .sort((a, b) => a.fromId.localeCompare(b.fromId) || a.toId.localeCompare(b.toId));

const trains = [...trainMap.values()]
  .sort((a, b) =>
    a.fromId.localeCompare(b.fromId)
    || a.toId.localeCompare(b.toId)
    || a.dep.localeCompare(b.dep)
    || a.no.localeCompare(b.no, 'en', { numeric: true }),
  )
  .map((t) => [
    t.fromId,
    t.toId,
    t.no,
    t.grade,
    t.dep,
    t.arr,
    t.min,
    t.fare,
    t.wd && t.we ? 'B' : t.wd ? 'W' : 'E',
  ]);

const timetablesPayload = {
  v: 1,
  builtAt: today(),
  sampleDates: { wd: sampleWd, we: sampleWe },
  vehicles,
  corridorCount: corridors.length,
  trainCount: trains.length,
  corridors,
  trainFields: ['fromId', 'toId', 'no', 'grade', 'dep', 'arr', 'min', 'fare', 'day'],
  trains,
};

const ttBytes = writeJson(timetablesFile, timetablesPayload, false);
const ttGz = zlib.gzipSync(fs.readFileSync(timetablesFile)).length;

console.log(
  `완료: ${path.relative(REPO_ROOT, stationsFile)} — ${keptStations.length}개 역 (TAGO 매칭 ${matchedCount}, grades 보유 ${stationsWithGrades})`
  + ` | ${(stBytes / 1024).toFixed(1)}KB (gzip ${(stGz / 1024).toFixed(1)}KB)`,
);
console.log(
  `완료: ${path.relative(REPO_ROOT, timetablesFile)} — 구간 ${corridors.length}개, 열차 ${trains.length.toLocaleString()}편 (원본 ${rawTrainRows.toLocaleString()}행)`
  + ` | ${(ttBytes / 1024).toFixed(1)}KB (gzip ${(ttGz / 1024).toFixed(1)}KB)`,
);
