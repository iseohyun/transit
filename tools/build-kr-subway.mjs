/**
 * 국토교통부 · 국가철도공단 전국 도시철도 표준데이터(XLSX 3종) → OSM 도시철도 DB 병합 및 운행 요약 빌드.
 *
 * 원본 (<캐시>/raw/data-go-kr/):
 *   - 전체_도시철도노선정보_*.xlsx (47개 공식 노선, 정거장 순서, 연장, 개통일, 운영기관 연락처)
 *   - 전체_도시철도역사정보_*.xlsx (약 1,100행, 공식 역번호 · 영문/한자명 · 주소 · 전화 · 환승)
 *   - 전체_도시철도운행정보_*.xlsx (약 22.3만 행, 열차별 정거장 도/출 시각)
 *
 * 결과 (countries/kr/subway/):
 *   - networks.json  : Phase 1 노선 메타 + 공식 노선코드 · 기종점 · 정거장 순서 · 연장(km) · 개통일 · 전화
 *   - stations.json  : Phase 1 OSM 역 + 공식 역번호(codes) · 한자명 · 도로명주소 · 전화번호 병합
 *   - schedules.json : 노선별 역간 평균 소요시간(분) + 역·방면·요일별 첫차/막차/일일편수/평균배차간격
 *
 * 쓰는 법: node tools/build-kr-subway.mjs [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  cacheDir,
  excelDateToIso,
  findRawDataFile,
  haversineM,
  minToHHMM,
  parseArgs,
  parseTimeToMin,
  readJson,
  readXlsxSheet,
  roundTo,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);

const linesXlsx = findRawDataFile(cache, /전체_도시철도노선정보.*\.xlsx$/i);
const stationsXlsx = findRawDataFile(cache, /전체_도시철도역사정보.*\.xlsx$/i);
const opsXlsx = findRawDataFile(cache, /전체_도시철도운행정보.*\.xlsx$/i);

const dateMatch = path.basename(stationsXlsx).match(/(20\d{2})(\d{2})(\d{2})/);
const dataDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : today();

const subDir = path.join(REPO_ROOT, 'countries', 'kr', 'subway');
const networksDoc = readJson(path.join(subDir, 'networks.json'));
const stationsDoc = readJson(path.join(subDir, 'stations.json'));
if (!networksDoc || !stationsDoc) throw new Error('먼저 Phase 1 build-kr-osm.mjs를 실행하세요.');

// ───────────────────────── 공식 노선코드 → 내부 노선 ID 매핑 ─────────────────────────

const LINE_CODE_MAP = {
  I4101: 'seoul-1',
  I4102: 'seoul-1',
  I1101: 'seoul-1',
  S1101: 'seoul-1',
  S1102: 'seoul-2',
  S1121: 'seoul-2',
  S1122: 'seoul-2',
  I1103: 'seoul-3',
  I4106: 'seoul-3',
  S1103: 'seoul-3',
  I1104: 'seoul-4',
  I4104: 'seoul-4',
  I4103: 'seoul-4',
  S1104: 'seoul-4',
  S1105: 'seoul-5',
  S1106: 'seoul-6',
  S1107: 'seoul-7',
  S1108: 'seoul-8',
  S4108: 'seoul-8',
  S1109: 'seoul-9',
  S2801: 'incheon-1',
  S2802: 'incheon-2',
  I28K1: 'seoul-suinbundang',
  I11D1: 'seoul-sinbundang',
  I4108: 'seoul-gyeonguijungang',
  I28A1: 'seoul-arex',
  I41K2: 'seoul-gyeongchun',
  I41K5: 'seoul-gyeonggang',
  I41WS: 'seoul-seohae',
  L11UI: 'seoul-ui',
  L11SL: 'seoul-sillim',
  L41G1: 'seoul-gimpo',
  L41U1: 'seoul-uijeongbu',
  L41E1: 'seoul-everline',
  S2601: 'busan-1',
  S2602: 'busan-2',
  S2603: 'busan-3',
  L2604: 'busan-4',
  L48B1: 'busan-bgl',
  I26K6: 'busan-donghae',
  S2701: 'daegu-1',
  S2702: 'daegu-2',
  S2703: 'daegu-3',
  I27K7: 'daegu-daegyeong',
  S3001: 'daejeon-1',
  S2901: 'gwangju-1',
};

function mapLineId(code, name = '') {
  const c = String(code ?? '').trim();
  if (LINE_CODE_MAP[c]) return LINE_CODE_MAP[c];
  // 김포골드라인 운행정보 엑셀 자동채우기 보정(L41G2..L41G59)
  if (/^L41G\d+$/i.test(c)) return 'seoul-gimpo';
  if (/자기부상/.test(name) || c === 'S28M1') return 'incheon-maglev';
  return null;
}

const cleanStr = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cleanPhone = (s) => cleanStr(s).replace(/\)\s*/g, '-');
/** 역명 비교용 정규화 (괄호 부역명 · 공백 · 중점 · 끝 "역" 제거) */
function normName(s) {
  return cleanStr(s)
    .replace(/\([^)]*\)/g, '')
    .replace(/[·ㆍ.,\-\s]/g, '')
    .replace(/역$/, '')
    .toLowerCase();
}
function stripStationSuffix(s) {
  const t = cleanStr(s);
  return t.length > 2 && t.endsWith('역') && !/서울역|대전역|부산역|대구역|동대구역/.test(t) ? t.slice(0, -1) : t;
}

// ───────────────────────── 1. 노선정보(47행) → networks.json 보강 ─────────────────────────

console.log(`1) 노선정보 읽는 중: ${path.basename(linesXlsx)}`);
const lineRows = readXlsxSheet(linesXlsx);
const lineById = new Map();
for (const net of networksDoc.networks) {
  for (const l of net.lines) lineById.set(l.id, l);
}

const lineExtra = new Map(); // lineId -> { stdCodes: Set, segments: [], lengthM: 0, opened: [], phones: Set }
for (const r of lineRows.slice(1)) {
  const code = cleanStr(r[0]);
  const name = cleanStr(r[1]);
  const origin = stripStationSuffix(r[2]);
  const terminus = stripStationSuffix(r[3]);
  const seqRaw = cleanStr(r[4]);
  const lengthM = Number(r[5]) || 0;
  const opened = excelDateToIso(r[6]);
  const operator = cleanStr(r[7]);
  const phone = cleanPhone(r[8]);
  const lid = mapLineId(code, name);
  if (!lid || !lineById.has(lid)) continue;

  let ex = lineExtra.get(lid);
  if (!ex) {
    ex = { stdCodes: new Set(), segments: [], totalLengthM: 0, opened: [], phones: new Set() };
    lineExtra.set(lid, ex);
  }
  ex.stdCodes.add(code);
  if (lengthM > 0) ex.totalLengthM += lengthM;
  if (opened && /^\d{4}-\d{2}-\d{2}$/.test(opened)) ex.opened.push(opened);
  if (phone) ex.phones.add(phone);

  const stops = seqRaw
    ? seqRaw.split(',').map((s) => {
        const t = s.trim();
        const idx = t.indexOf('-');
        if (idx > 0 && idx <= 8) return { code: t.slice(0, idx).trim(), name: stripStationSuffix(t.slice(idx + 1)) };
        return { name: stripStationSuffix(t) };
      }).filter((x) => x.name)
    : [];
  ex.segments.push({ code, name, origin, terminus, operator, ...(stops.length ? { stops } : {}) });
}

let enrichedLines = 0;
for (const [lid, ex] of lineExtra) {
  const line = lineById.get(lid);
  line.stdCodes = [...ex.stdCodes].sort();
  if (ex.totalLengthM > 0) line.lengthKm = roundTo(ex.totalLengthM / 1000, 1);
  if (ex.opened.length) line.opened = ex.opened.sort()[0];
  if (ex.phones.size) line.phone = [...ex.phones][0];
  // 단일 구간 노선은 기종점 · 정거장 순서를 바로 올리고, 복합 구간(1·2·3·4·7·8호선)은 segments 배열로 보존
  if (ex.segments.length === 1) {
    const seg = ex.segments[0];
    line.origin = seg.origin;
    line.terminus = seg.terminus;
    if (seg.stops?.length) line.stationOrder = seg.stops.map((s) => (s.code ? `${s.code}:${s.name}` : s.name));
    delete line.segments;
  } else {
    line.segments = ex.segments.map((seg) => ({
      code: seg.code,
      name: seg.name,
      origin: seg.origin,
      terminus: seg.terminus,
      ...(seg.stops?.length ? { stationOrder: seg.stops.map((s) => (s.code ? `${s.code}:${s.name}` : s.name)) } : {}),
    }));
  }
  enrichedLines++;
}

networksDoc.builtAt = today();
networksDoc.stdDataDate = dataDate;
writeJson(path.join(subDir, 'networks.json'), networksDoc, false);
console.log(`   → networks.json 보강 완료 (${enrichedLines}개 노선 매칭)`);

// ───────────────────────── 2. 역사정보(1,099행) → stations.json 보강 ─────────────────────────

console.log(`2) 역사정보 읽는 중: ${path.basename(stationsXlsx)}`);
const sttnRows = readXlsxSheet(stationsXlsx);

// 기존 OSM 역 색인: lineId → stations[], region → stations[]
const byLine = new Map();
const byRegion = new Map();
const lineToRegion = new Map();
for (const net of networksDoc.networks) {
  for (const l of net.lines) lineToRegion.set(l.id, net.id);
}
for (const st of stationsDoc.stations) {
  // Phase 2 재실행 시 깔끔한 덮어쓰기 위해 기존 std 필드 초기화
  delete st.codes;
  delete st.nameHanja;
  delete st.address;
  delete st.phone;
  for (const l of st.lines ?? []) {
    if (!byLine.has(l)) byLine.set(l, []);
    byLine.get(l).push(st);
  }
  if (!byRegion.has(st.region)) byRegion.set(st.region, []);
  byRegion.get(st.region).push(st);
}

let matchedSttn = 0;
let unmatchedSttn = 0;
const unmatchedSamples = [];

for (const r of sttnRows.slice(1)) {
  const stCode = cleanStr(r[0]);
  const stName = cleanStr(r[1]);
  const lineCode = cleanStr(r[2]);
  const lineName = cleanStr(r[3]);
  const nameEn = cleanStr(r[4]);
  const nameHanja = cleanStr(r[5]);
  const lat = Number(r[9]);
  const lng = Number(r[10]);
  const address = cleanStr(r[12]);
  const phone = cleanPhone(r[13]);

  const lid = mapLineId(lineCode, lineName);
  if (!lid || !lineToRegion.has(lid)) continue;
  const region = lineToRegion.get(lid);
  const targetNorm = normName(stName);
  const hasCoord = Number.isFinite(lat) && Number.isFinite(lng) && lat > 33 && lat < 39 && lng > 124 && lng < 132;

  // 매칭 우선순위:
  // 1) 같은 노선 + 정규화 역명 일치 (좌표가 있으면 2km 이내 확인)
  // 2) 같은 노선 + 400m 이내 최근접
  // 3) 같은 권역 + 정규화 역명 일치 (좌표가 있으면 1.5km 이내)
  // 4) 같은 권역 + 250m 이내 최근접
  const lineCands = byLine.get(lid) ?? [];
  const regCands = byRegion.get(region) ?? [];

  let hit = null;
  const pickBest = (cands, maxDist) => {
    let best = null;
    let bestD = Infinity;
    for (const c of cands) {
      const d = hasCoord ? haversineM(lat, lng, c.lat, c.lng) : 0;
      if (d <= maxDist && d < bestD) { best = c; bestD = d; }
    }
    return best;
  };

  hit = pickBest(lineCands.filter((c) => normName(c.name) === targetNorm), 2500);
  if (!hit && hasCoord) hit = pickBest(lineCands, 450);
  if (!hit) hit = pickBest(regCands.filter((c) => normName(c.name) === targetNorm), 1500);
  if (!hit && hasCoord) hit = pickBest(regCands, 250);

  if (!hit) {
    if (hasCoord) {
      const cleanStName = stripStationSuffix(stName);
      const newId = `kr-sub-${region}-${stCode.toLowerCase()}`;
      const added = {
        id: newId,
        name: cleanStName,
        ...(nameEn ? { nameEn } : {}),
        ...(nameHanja ? { nameHanja } : {}),
        region,
        lines: [lid],
        transfer: false,
        lat: roundTo(lat, 5),
        lng: roundTo(lng, 5),
        codes: stCode ? { [lid]: stCode } : undefined,
        ...(address ? { address } : {}),
        ...(phone ? { phone } : {}),
      };
      stationsDoc.stations.push(added);
      if (!byLine.has(lid)) byLine.set(lid, []);
      byLine.get(lid).push(added);
      if (!byRegion.has(region)) byRegion.set(region, []);
      byRegion.get(region).push(added);
      matchedSttn++;
      continue;
    }
    unmatchedSttn++;
    if (unmatchedSamples.length < 15) unmatchedSamples.push(`${lid}:${stCode}:${stName}`);
    continue;
  }

  matchedSttn++;
  if (stCode) {
    hit.codes ??= {};
    if (!hit.codes[lid]) hit.codes[lid] = stCode;
  }
  if (nameHanja && !hit.nameHanja) hit.nameHanja = nameHanja;
  if (nameEn && !hit.nameEn) hit.nameEn = nameEn;
  if (address && !hit.address) hit.address = address;
  if (phone && !hit.phone) hit.phone = phone;
}

// 역별 codes 키 정렬
for (const st of stationsDoc.stations) {
  if (st.codes) {
    st.codes = Object.fromEntries(Object.entries(st.codes).sort(([a], [b]) => a.localeCompare(b)));
  }
}

stationsDoc.count = stationsDoc.stations.length;
stationsDoc.builtAt = today();
stationsDoc.stdDataDate = dataDate;
const sttnBytes = writeJson(path.join(subDir, 'stations.json'), stationsDoc, false);
console.log(`   → stations.json 보강 완료 (총 ${stationsDoc.count}역, 매칭/보충 ${matchedSttn}/${matchedSttn + unmatchedSttn}행, 미매칭 ${unmatchedSttn}행)`);
if (unmatchedSamples.length) console.log(`     미매칭 예: ${unmatchedSamples.join(', ')}`);

// ───────────────────────── 3. 운행정보(22.3만 행) → schedules.json 압축 집계 ─────────────────────────

console.log(`3) 운행정보 스트리밍 집계 중: ${path.basename(opsXlsx)}`);

function dayBuckets(dayStr) {
  const s = cleanStr(dayStr);
  if (!s || /명절/.test(s)) return [];
  const out = [];
  if (s.includes('평일')) out.push('wd');
  if (s.includes('토') || s.includes('주말')) out.push('sat');
  if (s.includes('휴일') || s.includes('일요일') || s.includes('공휴일') || s.includes('주말')) out.push('hol');
  return out;
}

/** 심야 00:00~03:29는 자정 넘긴 막차로 취급(+1440분) */
function serviceMin(raw) {
  const m = parseTimeToMin(raw);
  if (m === null) return null;
  if (m < 210) return m + 1440; // 03:30 이전
  return m;
}

/**
 * 1열차 압축 포맷 파서:
 * - 정거장: "001-성수+002-용답+..." 또는 "3125-예술회관,3126-인천터미널,..."
 * - 시각  : "001-05:30+002-05:33..." / "001+06:00+002+06:45" / "001-05:00/002-05:01"
 */
function parsePackedStops(raw) {
  const out = [];
  for (const part of String(raw).split(/[+,]/)) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^([A-Za-z0-9]+)-(.+)$/);
    if (m) out.push({ seq: m[1].trim(), name: stripStationSuffix(m[2]) });
  }
  return out;
}

function parsePackedTimes(raw) {
  const map = new Map();
  if (!raw) return map;
  const s = String(raw);
  for (const m of s.matchAll(/([A-Za-z0-9]+)[-+]\s*(\d{1,2}:\d{2}(?::\d{2})?)/g)) {
    const seq = m[1].trim();
    const tStr = m[2];
    const min = parseTimeToMin(tStr);
    if (min !== null) map.set(seq, { min, raw: tStr });
  }
  return map;
}

// Map: lineId -> Map: "day|terminus|station" -> number[] (minutes)
const depTimes = new Map();
// Map: lineId -> Map: "from>to|isExp" -> { sum, n }
const segStats = new Map();
// Map: lineId -> Set<string> (운행시격 텍스트만 제공하는 노선용 메모, 예: 인천2호선)
const headwayNotes = new Map();

function recordStop(lid, days, dirLabel, station, depM) {
  let lMap = depTimes.get(lid);
  if (!lMap) { lMap = new Map(); depTimes.set(lid, lMap); }
  for (const d of days) {
    const k = `${d}|${dirLabel}|${station}`;
    let list = lMap.get(k);
    if (!list) { list = []; lMap.set(k, list); }
    list.push(depM);
  }
}

function recordSeg(lid, fromSt, toSt, diff, isExp) {
  if (!fromSt || !toSt || fromSt === toSt || diff < 1 || diff > 30) return;
  let sMap = segStats.get(lid);
  if (!sMap) { sMap = new Map(); segStats.set(lid, sMap); }
  const sk = `${fromSt}>${toSt}|${isExp}`;
  let st = sMap.get(sk);
  if (!st) { st = { sum: 0, n: 0 }; sMap.set(sk, st); }
  st.sum += diff;
  st.n++;
}

let curTrainKey = null;
let prevStop = null;
let prevMin = null;
let opsRowsCount = 0;
let opsValidCount = 0;

readXlsxSheet(opsXlsx, {
  onRow(r, i) {
    if (i === 0) return;
    opsRowsCount++;
    const trainNo = cleanStr(r[0]);
    const lineCode = cleanStr(r[1]);
    const lineName = cleanStr(r[2]);
    const terminus = stripStationSuffix(r[4]);
    const runType = cleanStr(r[5]) || '일반';
    const dayStr = cleanStr(r[6]);
    const stopCol = cleanStr(r[7]);
    const arrCol = cleanStr(r[8]);
    const depCol = cleanStr(r[9]);
    if (!trainNo || !stopCol) return;

    const lid = mapLineId(lineCode, lineName);
    if (!lid || !lineToRegion.has(lid)) return;
    const days = dayBuckets(dayStr);
    if (!days.length) return;

    const dirLabel = terminus || '기타';
    const isExp = /급행|직통/.test(runType) ? 1 : 0;

    // A) 1열차 압축 포맷 (서울 1~9 · 부산 1~4 · 대구 1~3 · 대전 · 인천 · 경전철 · 신분당 · 공항철도)
    if (stopCol.includes('+') || stopCol.includes(',')) {
      if (/운행시격/.test(depCol) || /운행시격/.test(arrCol)) {
        let notes = headwayNotes.get(lid);
        if (!notes) { notes = new Set(); headwayNotes.set(lid, notes); }
        notes.add(`${dayStr}: ${depCol || arrCol}`);
        return;
      }
      const stops = parsePackedStops(stopCol);
      if (!stops.length) return;
      const arrMap = parsePackedTimes(arrCol);
      const depMap = parsePackedTimes(depCol);
      let prevS = null;
      let prevM = null;
      let anyHit = false;
      for (let idx = 0; idx < stops.length; idx++) {
        const { seq, name } = stops[idx];
        const aObj = arrMap.get(seq);
        const dObj = depMap.get(seq);
        // 시발역 도착 "00:00" · 종착역 출발 "00:00" placeholder 제거
        const validA = aObj && !(aObj.min === 0 && (idx === 0 || (prevM !== null && prevM < 1380))) ? aObj.min : null;
        const validD = dObj && !(dObj.min === 0 && (idx === stops.length - 1 || (prevM !== null && prevM < 1380))) ? dObj.min : null;
        const aM = validA !== null ? (validA < 210 ? validA + 1440 : validA) : null;
        const dM = validD !== null ? (validD < 210 ? validD + 1440 : validD) : null;
        const useM = dM ?? aM;
        if (useM === null) continue;
        anyHit = true;
        // 정차역 출발 시각 기록(종착역은 도착 시각으로 기록)
        recordStop(lid, days, dirLabel, name, useM);
        if (prevS && prevM !== null) {
          const refM = aM ?? dM;
          if (refM !== null) recordSeg(lid, prevS, name, refM - prevM, isExp);
        }
        prevS = name;
        prevM = dM ?? aM;
      }
      if (anyHit) opsValidCount++;
      curTrainKey = null;
      prevStop = null;
      prevMin = null;
      return;
    }

    // B) 1행 = 1정거장 포맷 (코레일 광역철도 · 광주1호선)
    const station = stripStationSuffix(stopCol);
    const arrM = serviceMin(arrCol);
    const depM = serviceMin(depCol) ?? arrM;
    if (!station || depM === null) return;
    opsValidCount++;

    recordStop(lid, days, dirLabel, station, depM);

    const trainKey = `${lid}|${dayStr}|${trainNo}|${runType}`;
    if (trainKey === curTrainKey && prevStop && prevStop !== station && prevMin !== null) {
      const refM = arrM ?? depM;
      recordSeg(lid, prevStop, station, refM - prevMin, isExp);
    }
    curTrainKey = trainKey;
    prevStop = station;
    prevMin = depM;
  },
});

// 노선별 요약 생성
// 역·요일별 상위 주요 방면(상·하행 대표, 운행수 기준 상위 2~4개 방면)만 남기고 통합 요약
const schedulesByLine = {};
let totalStationEntries = 0;
let totalEdgeEntries = 0;

for (const lid of [...depTimes.keys()].sort()) {
  const lMap = depTimes.get(lid);
  // 역별로 묶고, 같은 역·요일 안에서 운행 횟수 상위 2개 방면(또는 15회 이상 방면) 유지
  const bySt = new Map(); // station -> { wd: [...], sat: [...], hol: [...] }
  for (const [k, times] of lMap) {
    const [day, dir, st] = k.split('|');
    times.sort((a, b) => a - b);
    // 중복 시각 제거 (동일 열차 중복행 방어)
    const uniq = [];
    for (const t of times) if (!uniq.length || t !== uniq[uniq.length - 1]) uniq.push(t);
    const first = minToHHMM(uniq[0]);
    const last = minToHHMM(uniq[uniq.length - 1]);
    const count = uniq.length;
    // 평균 배차간격: 첫차~막차 사이 간격의 중앙값(심야/첫차 왜곡 방지)
    let headway = null;
    if (uniq.length >= 3) {
      const gaps = [];
      for (let i = 1; i < uniq.length; i++) {
        const g = uniq[i] - uniq[i - 1];
        if (g > 0 && g <= 90) gaps.push(g);
      }
      if (gaps.length) {
        gaps.sort((a, b) => a - b);
        headway = Math.round(gaps[Math.floor(gaps.length / 2)]);
      }
    }
    let obj = bySt.get(st);
    if (!obj) { obj = {}; bySt.set(st, obj); }
    obj[day] ??= [];
    obj[day].push([dir, first, last, count, headway]);
  }

  const stationsOut = {};
  for (const [st, daysObj] of [...bySt.entries()].sort(([a], [b]) => a.localeCompare(b, 'ko'))) {
    const entry = {};
    for (const d of ['wd', 'sat', 'hol']) {
      const arr = daysObj[d];
      if (!arr?.length) continue;
      // 운행 편수 많은 상위 3개 방면(주행 방향 대표)만 남겨 크기와 가독성 최적화
      arr.sort((a, b) => b[3] - a[3]);
      const kept = arr.filter((x, idx) => idx < 2 || x[3] >= 20).slice(0, 4);
      entry[d] = kept;
    }
    if (Object.keys(entry).length) {
      stationsOut[st] = entry;
      totalStationEntries++;
    }
  }

  // 역간 소요시간: 일반(0) 우선, 급행(1)이 있으면 별도 표시
  const sMap = segStats.get(lid);
  const edges = {};
  if (sMap) {
    for (const [sk, st] of [...sMap.entries()].sort(([a], [b]) => a.localeCompare(b, 'ko'))) {
      if (st.n < 2) continue;
      const [pair, exp] = sk.split('|');
      const avg = roundTo(st.sum / st.n, 1);
      if (exp === '0') edges[pair] = avg;
      else if (edges[pair] === undefined) edges[pair] = avg;
    }
  }
  totalEdgeEntries += Object.keys(edges).length;

  schedulesByLine[lid] = {
    stationCount: Object.keys(stationsOut).length,
    edgeCount: Object.keys(edges).length,
    edges,
    stations: stationsOut,
  };
}

// 인천 2호선처럼 운행시격 텍스트만 있는 노선도 기록
for (const [lid, notes] of headwayNotes) {
  if (schedulesByLine[lid]) continue;
  schedulesByLine[lid] = {
    stationCount: 0,
    edgeCount: 0,
    headwayNote: [...notes].sort().join(' / '),
    edges: {},
    stations: {},
  };
}

const schedPath = path.join(subDir, 'schedules.json');
const schedPayload = {
  v: 1,
  builtAt: today(),
  dataDate,
  source: 'kr-subway-standard',
  dayLabels: { wd: '평일', sat: '토요일', hol: '일요일 · 공휴일' },
  dirFields: ['terminus', 'first', 'last', 'count', 'medianHeadwayMin'],
  lineCount: Object.keys(schedulesByLine).length,
  stationEntries: totalStationEntries,
  edgeCount: totalEdgeEntries,
  lines: schedulesByLine,
};
const schedBytes = writeJson(schedPath, schedPayload, false);
const schedGz = zlib.gzipSync(fs.readFileSync(schedPath)).length;

console.log(`   → schedules.json 완료 (원본 ${opsRowsCount.toLocaleString()}행 중 유효 ${opsValidCount.toLocaleString()}행)`);
console.log(`     노선 ${schedPayload.lineCount}개 · 역별 시간요약 ${totalStationEntries}건 · 역간 소요시간 ${totalEdgeEntries}구간`);
console.log(`     크기: stations.json ${(sttnBytes / 1024).toFixed(1)}KB, schedules.json ${(schedBytes / 1024).toFixed(1)}KB (gzip ${(schedGz / 1024).toFixed(1)}KB)`);
