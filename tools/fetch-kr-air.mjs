/**
 * 한국 항공 스케줄 API 수집기 (TAGO 국내선 + IIAC 인천국제공항 정기편).
 *
 * 수집 대상:
 *   1) <캐시>/raw/api/air/tago-domestic/
 *      - airports.json, airlines.json
 *      - schedules/<day>_<depId>_<arrId>.json (주요 국내선 노선 양방향 평일/주말)
 *   2) <캐시>/raw/api/air/iiac/
 *      - dep-p<N>.json (인천 출발 정기편 전체 페이지)
 *      - arr-p<N>.json (인천 도착 정기편 전체 페이지)
 *   3) <캐시>/raw/api/air/fetch-meta.json
 *
 * 참고: KAC(한국공항공사) 지방공항 국제선 스케줄 CSV는 <캐시>/raw/data-go-kr/에
 * 이미 스테이징되어 있으므로 별도 API 호출 없이 build-kr-air.mjs에서 직접 읽는다.
 *
 * 쓰는 법:
 *   node tools/fetch-kr-air.mjs [--wd 20261223] [--we 20261226] [--delay 150] [--force] [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  fetchDataGoKr,
  parseArgs,
  readJson,
  today,
  writeJson,
} from './lib.mjs';

const TAGO_AIR_BASE = 'https://apis.data.go.kr/1613000/DmstcFlightNvgInfo';
const IIAC_BASE = 'https://apis.data.go.kr/B551177/PaxFltSched';

/** 활성 국내선 양방향 공항 쌍 (IATA) */
const DOMESTIC_PAIRS = [
  // 김포발
  ['GMP', 'CJU'],
  ['GMP', 'PUS'],
  ['GMP', 'USN'],
  ['GMP', 'RSU'],
  ['GMP', 'KWJ'],
  ['GMP', 'KPO'],
  ['GMP', 'HIN'],
  ['GMP', 'YNY'],
  // 김해발
  ['PUS', 'CJU'],
  ['PUS', 'ICN'],
  // 지방발 제주행
  ['CJJ', 'CJU'],
  ['TAE', 'CJU'],
  ['KWJ', 'CJU'],
  ['RSU', 'CJU'],
  ['USN', 'CJU'],
  ['KPO', 'CJU'],
  ['WJU', 'CJU'],
  ['KUV', 'CJU'],
  ['HIN', 'CJU'],
  ['YNY', 'CJU'],
  // 보조 노선 (운항 여부 확인)
  ['ICN', 'TAE'],
  ['MWX', 'CJU'],
];

const args = parseArgs();
const cache = cacheDir(args);
const wd = String(args.wd || '20261223');
const we = String(args.we || '20261226');
const delayMs = Number(args.delay ?? 150);
const force = Boolean(args.force);

const airCache = path.join(cache, 'raw', 'api', 'air');
const domDir = path.join(airCache, 'tago-domestic');
const domSchedDir = path.join(domDir, 'schedules');
const iiacDir = path.join(airCache, 'iiac');
fs.mkdirSync(domSchedDir, { recursive: true });
fs.mkdirSync(iiacDir, { recursive: true });

let apiCalls = 0;
let cacheHits = 0;

async function fetchCached(url, params, cacheFile) {
  const hit = !force && fs.existsSync(cacheFile);
  const res = await fetchDataGoKr(url, params, { cacheFile, force, delayMs });
  if (hit) cacheHits++;
  else apiCalls++;
  return res;
}

// 1. TAGO 국내항공 공항/항공사 목록
console.log('1) TAGO 국내항공 공항 · 항공사 목록 조회...');
const apRes = await fetchCached(`${TAGO_AIR_BASE}/GetArprtList`, { _type: 'json' }, path.join(domDir, 'airports.json'));
const domAirports = apiItemsOf(apRes);

const alRes = await fetchCached(`${TAGO_AIR_BASE}/GetAirmanList`, { _type: 'json' }, path.join(domDir, 'airlines.json'));
const domAirlines = apiItemsOf(alRes);
console.log(`   국내 공항 ${domAirports.length}개, 항공사 ${domAirlines.length}곳`);

// IATA → TAGO airportId (예: GMP -> RKSS -> NAARKSS)
const krAirportsJson = readJson(path.join(REPO_ROOT, 'countries', 'kr', 'air', 'airports.json'));
const icaoByIata = new Map((krAirportsJson?.airports ?? []).map((a) => [a.iata, a.icao]));
const tagoIdByIcao = new Map(domAirports.map((a) => [String(a.airportId).replace(/^NAA/, ''), String(a.airportId)]));
const tagoIdOf = (iata) => {
  const icao = icaoByIata.get(iata);
  return icao ? tagoIdByIcao.get(icao) ?? null : null;
};

// 2. TAGO 국내선 대표일(평일/주말) 양방향 운항정보 수집
const directedDom = [];
const seenDom = new Set();
const unresolvedAirports = new Set();
for (const [a, b] of DOMESTIC_PAIRS) {
  const idA = tagoIdOf(a);
  const idB = tagoIdOf(b);
  if (!idA) unresolvedAirports.add(a);
  if (!idB) unresolvedAirports.add(b);
  if (!idA || !idB) continue;
  for (const [depIata, depId, arrIata, arrId] of [[a, idA, b, idB], [b, idB, a, idA]]) {
    const key = `${depId}_${arrId}`;
    if (seenDom.has(key)) continue;
    seenDom.add(key);
    directedDom.push({ depIata, depId, arrIata, arrId });
  }
}
if (unresolvedAirports.size) {
  console.warn(`   ⚠ 미해석 공항 IATA: ${[...unresolvedAirports].join(', ')}`);
}

const sampleDays = [wd, we];
const totalDomTasks = directedDom.length * sampleDays.length;
console.log(`2) TAGO 국내선 운항정보 수집: ${directedDom.length}개 방향 × ${sampleDays.length}일 = ${totalDomTasks}건 (wd=${wd}, we=${we})`);

let domDone = 0;
let domNonEmpty = 0;
let domEmpty = 0;
let domErrors = 0;

for (const date of sampleDays) {
  for (const { depIata, depId, arrIata, arrId } of directedDom) {
    const file = path.join(domSchedDir, `${date}_${depId}_${arrId}.json`);
    try {
      const res = await fetchCached(
        `${TAGO_AIR_BASE}/GetFlightOpratInfoList`,
        {
          _type: 'json',
          depAirportId: depId,
          arrAirportId: arrId,
          depPlandTime: date,
          numOfRows: 300,
          pageNo: 1,
        },
        file,
      );
      const items = apiItemsOf(res);
      const totalCount = Number(res?.response?.body?.totalCount ?? items.length);
      if (items.length > 0) domNonEmpty++;
      else domEmpty++;

      if (totalCount > 300) {
        const pages = Math.ceil(totalCount / 300);
        for (let p = 2; p <= pages; p++) {
          await fetchCached(
            `${TAGO_AIR_BASE}/GetFlightOpratInfoList`,
            {
              _type: 'json',
              depAirportId: depId,
              arrAirportId: arrId,
              depPlandTime: date,
              numOfRows: 300,
              pageNo: p,
            },
            path.join(domSchedDir, `${date}_${depId}_${arrId}_p${p}.json`),
          );
        }
      }
    } catch (err) {
      domErrors++;
      console.warn(`   ✗ 실패 ${date} ${depIata}→${arrIata}: ${err.message}`);
    }
    domDone++;
    if (domDone % 25 === 0 || domDone === totalDomTasks) {
      console.log(`   국내선 진행 ${domDone}/${totalDomTasks} (운항 ${domNonEmpty}, 무운행 ${domEmpty}, 오류 ${domErrors})`);
    }
  }
}

// 3. IIAC 인천국제공항 정기운항편 (출발 · 도착 전체 페이지네이션)
console.log('3) IIAC 인천국제공항 여객기 정기운항편 수집...');
async function fetchIiacAll(endpoint, prefix) {
  const numOfRows = 500;
  const p1 = await fetchCached(
    `${IIAC_BASE}/${endpoint}`,
    { type: 'json', numOfRows, pageNo: 1 },
    path.join(iiacDir, `${prefix}-p1.json`),
  );
  const totalCount = Number(p1?.response?.body?.totalCount ?? apiItemsOf(p1).length);
  const totalPages = Math.max(1, Math.ceil(totalCount / numOfRows));
  let fetched = apiItemsOf(p1).length;
  for (let p = 2; p <= totalPages; p++) {
    const res = await fetchCached(
      `${IIAC_BASE}/${endpoint}`,
      { type: 'json', numOfRows, pageNo: p },
      path.join(iiacDir, `${prefix}-p${p}.json`),
    );
    fetched += apiItemsOf(res).length;
  }
  console.log(`   IIAC ${prefix}: ${fetched}/${totalCount}건 (${totalPages}페이지)`);
  return { totalCount, fetched, totalPages };
}

const iiacDep = await fetchIiacAll('getPaxFltSchedDepartures', 'dep');
const iiacArr = await fetchIiacAll('getPaxFltSchedArrivals', 'arr');

writeJson(path.join(airCache, 'fetch-meta.json'), {
  fetchedAt: today(),
  sampleDates: { wd, we },
  domestic: {
    airportCount: domAirports.length,
    airlineCount: domAirlines.length,
    directedPairCount: directedDom.length,
    nonEmpty: domNonEmpty,
    empty: domEmpty,
    errors: domErrors,
  },
  iiac: {
    departures: iiacDep,
    arrivals: iiacArr,
  },
  apiCalls,
  cacheHits,
}, true);

console.log(`완료: 한국 항공 수집 종료 (신규 API ${apiCalls}건, 캐시 ${cacheHits}건, 오류 ${domErrors}건)`);
