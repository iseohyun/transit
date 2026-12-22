/**
 * 국토교통부 TAGO 열차정보 API 수집기.
 *
 * 수집 대상 (캐시: <캐시>/raw/api/tago-train/):
 *   - vehicles.json                  (차량종류 목록)
 *   - cities.json                    (시도 코드 목록)
 *   - stations/<cityCode>.json       (시도별 기차역 목록)
 *   - schedules/<day>_<dep>_<arr>.json (주요 간선 양방향 평일/주말 열차 시간표)
 *   - fetch-meta.json                (수집 일시 · 대표일 · OD 메타)
 *
 * 쓰는 법:
 *   node tools/fetch-kr-rail.mjs [--wd 20261223] [--we 20261226] [--delay 150] [--stations-only] [--force] [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  apiItemsOf,
  cacheDir,
  fetchDataGoKr,
  parseArgs,
  today,
  writeJson,
} from './lib.mjs';

const BASE = 'https://apis.data.go.kr/1613000/TrainInfo';

/** 주요 간선 양방향 OD 목록 (경부 · SRT · 호남/전라 · 경전/동해 · 강릉/중앙/중부내륙 · 장항/경춘) */
const CORRIDOR_PAIRS = [
  // 경부선
  ['서울', '부산'],
  ['서울', '동대구'],
  ['서울', '대전'],
  ['서울', '천안아산'],
  ['서울', '울산(통도사)'],
  ['서울', '경주'],
  ['서울', '김천(구미)'],
  ['서울', '서대구'],
  ['서울', '수원'],
  ['서울', '광명'],
  ['서울', '밀양'],
  ['서울', '구포'],
  ['대전', '부산'],
  ['대전', '동대구'],
  ['동대구', '부산'],
  ['동대구', '울산(통도사)'],

  // SRT (수서발 경부 · 호남 · 전라 · 경전 · 동해)
  ['수서', '부산'],
  ['수서', '동대구'],
  ['수서', '대전'],
  ['수서', '울산(통도사)'],
  ['수서', '경주'],
  ['수서', '천안아산'],
  ['수서', '오송'],
  ['수서', '동탄'],
  ['수서', '광주송정'],
  ['수서', '목포'],
  ['수서', '익산'],
  ['수서', '여수EXPO'],
  ['수서', '전주'],
  ['수서', '진주'],
  ['수서', '마산'],
  ['수서', '포항'],

  // 호남선 · 전라선
  ['용산', '목포'],
  ['용산', '광주송정'],
  ['용산', '익산'],
  ['용산', '정읍'],
  ['용산', '공주'],
  ['용산', '서대전'],
  ['용산', '여수EXPO'],
  ['용산', '순천'],
  ['용산', '전주'],
  ['용산', '남원'],
  ['익산', '목포'],
  ['익산', '여수EXPO'],

  // 경전선 · 동해선
  ['서울', '진주'],
  ['서울', '마산'],
  ['서울', '창원중앙'],
  ['서울', '포항'],
  ['동대구', '진주'],
  ['동대구', '마산'],
  ['동대구', '포항'],
  ['부전', '강릉'],
  ['부전', '포항'],
  ['부전', '태화강'],

  // 강릉선 · 중앙선 · 중부내륙선
  ['서울', '강릉'],
  ['서울', '동해'],
  ['서울', '진부(오대산)'],
  ['서울', '평창'],
  ['서울', '만종'],
  ['청량리', '강릉'],
  ['청량리', '동해'],
  ['청량리', '부전'],
  ['청량리', '태화강'],
  ['청량리', '경주'],
  ['청량리', '안동'],
  ['청량리', '영주'],
  ['청량리', '제천'],
  ['청량리', '원주'],
  ['판교', '충주'],
  ['판교', '문경'],

  // 장항선 · 경춘선
  ['용산', '홍성'],
  ['용산', '대천'],
  ['용산', '군산'],
  ['용산', '춘천'],
  ['용산', '가평'],
  ['청량리', '춘천'],
];

/** 동명이역이 있을 때 간선 OD에서 우선할 시도코드 (예: 판교=경기 성남 31, 충남 서천 34 아님) */
const PREFERRED_CITY = {
  판교: '31',
  광주: '24',
};

/** 역명 별칭 후보 (TAGO 공식 nodename과 표기가 다를 때 순차 탐색) */
const NAME_ALIASES = {
  '울산(통도사)': ['울산(통도사)', '울산'],
  '여수EXPO': ['여수EXPO', '여수엑스포'],
  '김천(구미)': ['김천(구미)', '김천구미'],
  '진부(오대산)': ['진부(오대산)', '진부'],
  '경주': ['경주', '신경주'],
  '천안아산': ['천안아산', '천안아산(온양온천)'],
};

const normName = (s) => String(s || '').trim().replace(/\s+/g, '').toUpperCase();
const baseName = (s) => normName(s).replace(/\(.*?\)/g, '');

const args = parseArgs();
const cache = cacheDir(args);
const wd = String(args.wd || '20261223');
const we = String(args.we || '20261226');
const delayMs = Number(args.delay ?? 150);
const force = Boolean(args.force);
const stationsOnly = Boolean(args['stations-only']);

const outDir = path.join(cache, 'raw', 'api', 'tago-train');
const sttnDir = path.join(outDir, 'stations');
const schedDir = path.join(outDir, 'schedules');
fs.mkdirSync(sttnDir, { recursive: true });
fs.mkdirSync(schedDir, { recursive: true });

let apiCalls = 0;
let cacheHits = 0;

async function fetchCached(url, params, cacheFile) {
  const hit = !force && fs.existsSync(cacheFile);
  const res = await fetchDataGoKr(url, params, { cacheFile, force, delayMs });
  if (hit) cacheHits++;
  else apiCalls++;
  return res;
}

// 1. 차량종류 · 시도코드
console.log('1) TAGO 차량종류 · 시도코드 조회...');
const vehRes = await fetchCached(`${BASE}/GetVhcleKndList`, { _type: 'json' }, path.join(outDir, 'vehicles.json'));
const vehicles = apiItemsOf(vehRes);

const cityRes = await fetchCached(`${BASE}/GetCtyCodeList`, { _type: 'json' }, path.join(outDir, 'cities.json'));
const cities = apiItemsOf(cityRes);
console.log(`   차량종류 ${vehicles.length}종, 시도 ${cities.length}곳`);

// 2. 시도별 기차역 목록
console.log('2) 시도별 기차역 목록 조회...');
const allStations = [];
for (const c of cities) {
  const cityCode = String(c.citycode);
  const cityName = String(c.cityname);
  const res = await fetchCached(
    `${BASE}/GetCtyAcctoTrainSttnList`,
    { _type: 'json', cityCode, numOfRows: 500, pageNo: 1 },
    path.join(sttnDir, `${cityCode}.json`),
  );
  const items = apiItemsOf(res);
  const totalCount = Number(res?.response?.body?.totalCount ?? items.length);
  for (const it of items) {
    allStations.push({
      nodeid: String(it.nodeid).trim(),
      nodename: String(it.nodename).trim(),
      cityCode,
      cityName,
    });
  }
  if (totalCount > 500) {
    const pages = Math.ceil(totalCount / 500);
    for (let p = 2; p <= pages; p++) {
      const more = await fetchCached(
        `${BASE}/GetCtyAcctoTrainSttnList`,
        { _type: 'json', cityCode, numOfRows: 500, pageNo: p },
        path.join(sttnDir, `${cityCode}_p${p}.json`),
      );
      for (const it of apiItemsOf(more)) {
        allStations.push({
          nodeid: String(it.nodeid).trim(),
          nodename: String(it.nodename).trim(),
          cityCode,
          cityName,
        });
      }
    }
  }
}
console.log(`   전체 TAGO 역 ${allStations.length}개 수집`);

// 역명 → 후보 목록 인덱스
const byExact = new Map();
const byBase = new Map();
for (const st of allStations) {
  const k1 = normName(st.nodename);
  const k2 = baseName(st.nodename);
  if (!byExact.has(k1)) byExact.set(k1, []);
  byExact.get(k1).push(st);
  if (!byBase.has(k2)) byBase.set(k2, []);
  byBase.get(k2).push(st);
}

// 동명이역 로그 확인
const dupNames = [...byExact.entries()].filter(([, arr]) => arr.length > 1);
if (dupNames.length) {
  console.log(`   동명이역 ${dupNames.length}건: ${dupNames.map(([k, arr]) => `${k}(${arr.map((s) => `${s.cityCode}:${s.nodeid}`).join(',')})`).join(', ')}`);
}

function resolveStation(name) {
  const candidates = NAME_ALIASES[name] ?? [name];
  const prefCity = PREFERRED_CITY[name];
  const pick = (arr) => {
    if (!arr || !arr.length) return null;
    if (arr.length === 1) return arr[0];
    if (prefCity) {
      const hit = arr.find((s) => s.cityCode === prefCity);
      if (hit) return hit;
    }
    return arr[0];
  };
  for (const cand of candidates) {
    const hit = pick(byExact.get(normName(cand)));
    if (hit) return hit;
  }
  for (const cand of candidates) {
    const hit = pick(byBase.get(baseName(cand)));
    if (hit) return hit;
  }
  return null;
}

// 3. OD 쌍 역명 해석 및 양방향 전개
const unresolved = new Set();
const directedPairs = [];
const seenDir = new Set();
const resolvedNames = new Map();

for (const [a, b] of CORRIDOR_PAIRS) {
  const sa = resolveStation(a);
  const sb = resolveStation(b);
  if (!sa) unresolved.add(a);
  if (!sb) unresolved.add(b);
  if (!sa || !sb) continue;
  resolvedNames.set(a, `${sa.nodename}(${sa.nodeid})`);
  resolvedNames.set(b, `${sb.nodename}(${sb.nodeid})`);
  for (const [dep, arr] of [[sa, sb], [sb, sa]]) {
    const key = `${dep.nodeid}_${arr.nodeid}`;
    if (seenDir.has(key)) continue;
    seenDir.add(key);
    directedPairs.push({ dep, arr });
  }
}

if (unresolved.size) {
  console.warn(`   ⚠ 미해석 역명(${unresolved.size}): ${[...unresolved].join(', ')}`);
} else {
  console.log(`   ✓ 모든 OD 역명 해석 완료 (${resolvedNames.size}개 역 → 양방향 ${directedPairs.length}개 구간)`);
}

if (stationsOnly) {
  console.log(`(--stations-only 종료: API 호출 ${apiCalls}건, 캐시 ${cacheHits}건)`);
  process.exit(0);
}

// 4. 대표일(평일/주말) 열차 시간표 수집
const sampleDays = [
  { tag: 'wd', date: wd },
  { tag: 'we', date: we },
];
const totalTasks = directedPairs.length * sampleDays.length;
console.log(`3) 열차 시간표 수집 시작: ${directedPairs.length}개 구간 × ${sampleDays.length}일 = ${totalTasks}건 (wd=${wd}, we=${we})`);

let done = 0;
let nonEmpty = 0;
let empty = 0;
let errors = 0;

for (const { date } of sampleDays) {
  for (const { dep, arr } of directedPairs) {
    const file = path.join(schedDir, `${date}_${dep.nodeid}_${arr.nodeid}.json`);
    try {
      const res = await fetchCached(
        `${BASE}/GetStrtpntAlocFndTrainInfo`,
        {
          _type: 'json',
          depPlaceId: dep.nodeid,
          arrPlaceId: arr.nodeid,
          depPlandTime: date,
          numOfRows: 200,
          pageNo: 1,
        },
        file,
      );
      const items = apiItemsOf(res);
      const totalCount = Number(res?.response?.body?.totalCount ?? items.length);
      if (items.length > 0) nonEmpty++;
      else empty++;

      if (totalCount > 200) {
        const pages = Math.ceil(totalCount / 200);
        for (let p = 2; p <= pages; p++) {
          await fetchCached(
            `${BASE}/GetStrtpntAlocFndTrainInfo`,
            {
              _type: 'json',
              depPlaceId: dep.nodeid,
              arrPlaceId: arr.nodeid,
              depPlandTime: date,
              numOfRows: 200,
              pageNo: p,
            },
            path.join(schedDir, `${date}_${dep.nodeid}_${arr.nodeid}_p${p}.json`),
          );
        }
      }
    } catch (err) {
      errors++;
      console.warn(`   ✗ 실패 ${date} ${dep.nodename}(${dep.nodeid})→${arr.nodename}(${arr.nodeid}): ${err.message}`);
    }
    done++;
    if (done % 50 === 0 || done === totalTasks) {
      console.log(`   진행 ${done}/${totalTasks} (운행 ${nonEmpty}, 무운행 ${empty}, 오류 ${errors}, 신규API ${apiCalls}, 캐시 ${cacheHits})`);
    }
  }
}

writeJson(path.join(outDir, 'fetch-meta.json'), {
  fetchedAt: today(),
  sampleDates: { wd, we },
  vehicleCount: vehicles.length,
  cityCount: cities.length,
  stationCount: allStations.length,
  directedPairCount: directedPairs.length,
  unresolvedNames: [...unresolved],
  nonEmpty,
  empty,
  errors,
  apiCalls,
  cacheHits,
}, true);

console.log(`완료: TAGO 열차 수집 종료 (신규 API ${apiCalls}건, 캐시 ${cacheHits}건, 오류 ${errors}건)`);
