/**
 * 국토교통부 TAGO 고속버스 · 시외버스 API 및 한국공항공사 전국공항 버스노선 API를
 * 캐시 폴더(<캐시>/raw/api/tago-bus/, <캐시>/raw/api/kac-bus/)로 수집한다.
 *
 * - 이미 캐시된 파일(0건 응답 포함)은 건너뛴다(--force로 강제 재수집).
 * - 인증키(DATA_GO_KR_KEY)는 lib.mjs의 fetchDataGoKr()를 통해서만 읽으며 출력·기록하지 않는다.
 *
 * 쓰는 법:
 *   node tools/fetch-kr-bus.mjs [--date 20261223] [--delay 150] [--cache <폴더>] [--force] [--only exp|sub|kac]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  fetchDataGoKr,
  parseArgs,
  parseXmlItems,
  readJson,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const sampleDate = String(args.date || '20261223').replace(/-/g, '');
if (!/^\d{8}$/.test(sampleDate)) throw new Error(`유효하지 않은 --date 형식(YYYYMMDD): ${sampleDate}`);
const force = Boolean(args.force);
const delayMs = Number(args.delay) || 150;
const only = typeof args.only === 'string' ? args.only.toLowerCase() : null;

const tagoDir = path.join(cache, 'raw', 'api', 'tago-bus');
const kacDir = path.join(cache, 'raw', 'api', 'kac-bus');
fs.mkdirSync(tagoDir, { recursive: true });
fs.mkdirSync(kacDir, { recursive: true });

const EXP_BASE = 'https://apis.data.go.kr/1613000/ExpBusInfo';
const SUB_BASE = 'https://apis.data.go.kr/1613000/SuburbsBusInfo';
const KAC_URL = 'https://apis.data.go.kr/B551178/airport-bus/info';

/** 동일 터미널명 중복 시 실제 배차 응답을 반환하는 현행 고속버스 터미널 ID 우선표 */
const EXP_PREFERRED_IDS = {
  '센트럴시티(서울)': 'NAEK021',
  '동서울': 'NAEK032',
  '성남': 'NAEK120',
  '대전복합': 'NAEK300',
  '서산': 'NAEK393',
  '태안': 'NAEK394',
  '전주': 'NAEK602',
  '진주': 'NAEK722',
  '동대구': 'NAEK801',
  '구미': 'NAEK810',
  '경주': 'NAEK815',
};

/** 페이지네이션이 있는 TAGO JSON 목록 API를 끝까지 수집해 캐시 */
async function fetchPagedTago(url, params, prefix, numOfRows) {
  const all = [];
  let pageNo = 1;
  let totalCount = Infinity;
  while (all.length < totalCount) {
    const cacheFile = path.join(tagoDir, `${prefix}-p${pageNo}.json`);
    const cached = !force && fs.existsSync(cacheFile);
    const res = await fetchDataGoKr(url, { _type: 'json', ...params, numOfRows, pageNo }, { cacheFile, force, delayMs });
    const items = apiItemsOf(res);
    const tc = Number(res?.response?.body?.totalCount);
    if (Number.isFinite(tc) && tc >= 0) totalCount = tc;
    else totalCount = items.length;
    all.push(...items);
    console.log(`  [${cached ? '캐시' : '수집'}] ${prefix}-p${pageNo}.json (${items.length}건, 누적 ${all.length}/${totalCount})`);
    if (items.length < numOfRows || all.length >= totalCount) break;
    pageNo++;
  }
  return all;
}

/** 중복 없는 방향성 페어 빌더 */
function createPairCollector() {
  const pairs = [];
  const seen = new Set();
  const add = (from, to) => {
    if (!from || !to || from === to) return;
    const k = `${from}->${to}`;
    if (seen.has(k)) return;
    seen.add(k);
    pairs.push([from, to]);
  };
  const addBi = (a, b) => { add(a, b); add(b, a); };
  const addHubBi = (hub, list) => { for (const x of list) addBi(hub, x); };
  const addHubUni = (hub, list) => { for (const x of list) add(hub, x); };
  return { pairs, add, addBi, addHubBi, addHubUni };
}

/** 고속버스 터미널명 → 현행 terminalId 동적 해석 */
function resolveExpId(expTerms, name) {
  const exact = expTerms.filter((t) => t.terminalNm === name);
  if (exact.length === 1) return exact[0].terminalId;
  if (exact.length > 1) {
    const pref = EXP_PREFERRED_IDS[name];
    const hit = pref && exact.find((t) => t.terminalId === pref);
    return (hit ?? exact[0]).terminalId;
  }
  return null;
}

/** 시외버스 터미널(이름 + 시도 힌트) → terminalId 동적 해석 */
function resolveSubId(subTerms, spec) {
  const [name, cityHint] = Array.isArray(spec) ? spec : [spec, null];
  const hits = subTerms.filter((t) => t.terminalNm === name && (!cityHint || String(t.cityName || '').includes(cityHint)));
  if (hits.length > 0) return hits[0].terminalId;
  return null;
}

/** 일정 조회 API(고속 · 시외 공용) 1쌍 수집 (빈 결과도 캐시) */
async function fetchSchedulePair(endpoint, subFolder, depId, arrId) {
  const cacheFile = path.join(tagoDir, subFolder, sampleDate, `${depId}_${arrId}.json`);
  const wasCached = !force && fs.existsSync(cacheFile);
  const res = await fetchDataGoKr(
    endpoint,
    { _type: 'json', depTerminalId: depId, arrTerminalId: arrId, depPlandTime: sampleDate, numOfRows: 200, pageNo: 1 },
    { cacheFile, force, delayMs },
  );
  const items = apiItemsOf(res);
  const totalCount = Number(res?.response?.body?.totalCount ?? items.length);
  // 드물게 200건 초과 시 2페이지 추가 수집
  if (totalCount > items.length && items.length > 0) {
    const page2File = path.join(tagoDir, subFolder, sampleDate, `${depId}_${arrId}_p2.json`);
    const res2 = await fetchDataGoKr(
      endpoint,
      { _type: 'json', depTerminalId: depId, arrTerminalId: arrId, depPlandTime: sampleDate, numOfRows: 200, pageNo: 2 },
      { cacheFile: page2File, force, delayMs },
    );
    items.push(...apiItemsOf(res2));
  }
  return { count: items.length, cached: wasCached };
}

const stats = {
  sampleDate,
  fetchedAt: today(),
  express: { terminals: 0, queriedPairs: 0, activePairs: 0, departures: 0, cacheHits: 0 },
  intercity: { terminals: 0, queriedPairs: 0, activePairs: 0, departures: 0, cacheHits: 0 },
  kac: { airports: 0, routes: 0, cacheHits: 0 },
};

// ───────────────────────── 1. TAGO 고속버스 ─────────────────────────
if (!only || only === 'exp') {
  console.log('\n[1/3] TAGO 고속버스(ExpBusInfo) 수집 중...');
  await fetchDataGoKr(`${EXP_BASE}/GetCtyCodeList`, { _type: 'json', numOfRows: 200, pageNo: 1 }, {
    cacheFile: path.join(tagoDir, 'exp-cities.json'), force, delayMs,
  });
  await fetchDataGoKr(`${EXP_BASE}/GetExpBusGradList`, { _type: 'json', numOfRows: 100, pageNo: 1 }, {
    cacheFile: path.join(tagoDir, 'exp-grades.json'), force, delayMs,
  });
  const expTerms = await fetchPagedTago(`${EXP_BASE}/GetExpBusTrminlList`, {}, 'exp-terminals', 500);
  stats.express.terminals = expTerms.length;

  const expCol = createPairCollector();
  // 서울권 ↔ 전국 주요 거점
  expCol.addHubBi('서울경부', [
    '부산', '부산사상', '동대구', '서대구', '대전복합', '천안', '청주(고속)', '세종터미널', '세종청사',
    '울산', '창원', '마산', '진주', '통영', '김해', '포항', '경주', '구미', '안동',
    '강릉', '속초', '동해', '삼척', '원주', '춘천', '제천',
  ]);
  expCol.addHubBi('센트럴시티(서울)', [
    '광주(유·스퀘어)', '전주', '목포', '여수', '순천', '광양', '군산', '익산', '정읍', '남원',
    '청주(센트럴)', '충주', '서산', '태안', '보령', '공주', '유성복합',
  ]);
  expCol.addHubBi('동서울', [
    '부산', '동대구', '대전복합', '광주(유·스퀘어)', '전주',
    '강릉', '속초', '동해', '삼척', '창원', '마산', '진주',
  ]);
  // 수도권 거점 ↔ 지방 주요 도시
  expCol.addHubBi('인천', [
    '부산', '동대구', '대전복합', '광주(유·스퀘어)', '전주',
    '강릉', '속초', '여수', '순천', '목포', '울산', '창원', '진주',
  ]);
  expCol.addHubBi('수원', [
    '부산', '동대구', '광주(유·스퀘어)', '전주', '대전복합', '강릉', '울산', '창원', '진주',
  ]);
  expCol.addHubBi('성남', [
    '부산', '동대구', '광주(유·스퀘어)', '전주', '강릉', '울산',
  ]);
  expCol.addHubBi('고양백석', ['광주(유·스퀘어)', '전주']);
  // 지방 광역·거점 간 교차 노선
  expCol.addHubBi('부산', [
    '동대구', '광주(유·스퀘어)', '대전복합', '전주', '울산', '여수', '순천', '청주(고속)', '강릉',
  ]);
  expCol.addHubBi('동대구', [
    '광주(유·스퀘어)', '대전복합', '전주', '울산', '진주', '청주(고속)', '천안',
  ]);
  expCol.addHubBi('대전복합', [
    '광주(유·스퀘어)', '전주', '울산', '강릉', '포항', '경주',
  ]);

  const missingExp = new Set();
  const resolvedExpPairs = [];
  for (const [fromNm, toNm] of expCol.pairs) {
    const depId = resolveExpId(expTerms, fromNm);
    const arrId = resolveExpId(expTerms, toNm);
    if (!depId) missingExp.add(fromNm);
    if (!arrId) missingExp.add(toNm);
    if (depId && arrId) resolvedExpPairs.push([depId, arrId, fromNm, toNm]);
  }
  if (missingExp.size) console.warn(`  [주의] 고속버스 터미널 ID 미해석: ${[...missingExp].join(', ')}`);

  console.log(`  고속버스 노선 조회: ${resolvedExpPairs.length}쌍 (기준일 ${sampleDate})`);
  let idx = 0;
  for (const [depId, arrId] of resolvedExpPairs) {
    idx++;
    const { count, cached } = await fetchSchedulePair(`${EXP_BASE}/GetStrtpntAlocFndExpbusInfo`, 'exp-routes', depId, arrId);
    stats.express.queriedPairs++;
    if (cached) stats.express.cacheHits++;
    if (count > 0) {
      stats.express.activePairs++;
      stats.express.departures += count;
    }
    if (idx % 40 === 0 || idx === resolvedExpPairs.length) {
      console.log(`    진행 ${idx}/${resolvedExpPairs.length} (운행 노선 ${stats.express.activePairs}개 · 배차 ${stats.express.departures}건 · 캐시 ${stats.express.cacheHits}건)`);
    }
  }
}

// ───────────────────────── 2. TAGO 시외버스 ─────────────────────────
if (!only || only === 'sub') {
  console.log('\n[2/3] TAGO 시외버스(SuburbsBusInfo) 수집 중...');
  await fetchDataGoKr(`${SUB_BASE}/GetCtyCodeList`, { _type: 'json', numOfRows: 200, pageNo: 1 }, {
    cacheFile: path.join(tagoDir, 'sub-cities.json'), force, delayMs,
  });
  await fetchDataGoKr(`${SUB_BASE}/GetSuberbsBusGradList`, { _type: 'json', numOfRows: 100, pageNo: 1 }, {
    cacheFile: path.join(tagoDir, 'sub-grades.json'), force, delayMs,
  });
  const subTerms = await fetchPagedTago(`${SUB_BASE}/GetSuberbsBusTrminlList`, {}, 'sub-terminals', 1000);
  stats.intercity.terminals = subTerms.length;

  // 시외버스 주요 거점(이름, 시도 힌트) — 동명이명 충돌 방지
  const SUB_HUBS = {
    광주: ['광주(유·스퀘어)', '광주'],
    목포: ['목포', '전라남도'],
    여수: ['여수', '전라남도'],
    순천: ['순천', '전라남도'],
    광양: ['광양', '전라남도'],
    전주: ['전주', '전라북'],
    군산: ['군산', '전라북'],
    정읍: ['정읍', '전라북'],
    해남: ['해남', '전라남도'],
    완도: ['완도', '전라남도'],
    진도: ['진도', '전라남도'],
    담양: ['담양', '전라남도'],
    보성: ['보성', '전라남도'],
    고흥: ['고흥', '전라남도'],
    나주: ['나주', '전라남도'],
    영광: ['영광', '전라남도'],
    부산서부: ['부산서부(사상)', '부산'],
    노포: ['노포', '부산'],
    창원: ['창원', '경상남도'],
    거제고현: ['거제(고현)', '경상남도'],
    김해: ['김해', '경상남도'],
    마산남부: ['마산남부', '경상남도'],
    진주: ['진주(경전)', '경상남도'],
    삼천포: ['삼천포', '경상남도'],
    합천: ['합천', '경상남도'],
    거창: ['거창', '경상남도'],
    산청: ['산청', '경상남도'],
    창녕: ['창녕', '경상남도'],
    울산공업탑: ['울산공업탑', '울산'],
    포항: ['포항', '경상북도'],
    경주: ['경주시외', '경상북도'],
    영천: ['영천', '경상북도'],
    영덕: ['영덕', '경상북도'],
    원주: ['원주', '강원'],
    춘천: ['춘천', '강원'],
    삼척: ['삼척', '강원'],
    태백: ['태백', '강원'],
    동해: ['동해(직)', '강원'],
    정선: ['정선', '강원'],
    고한: ['고한', '강원'],
    대전복합: ['대전복합', '대전'],
    유성복합: ['유성복합', '대전'],
    세종시: ['세종시', '세종'],
    청주북부: ['청주북부터미널', '충청북'],
    보은: ['보은', '충청북'],
    아산온양: ['아산(온양)', '충청남'],
    천안고속: ['천안고속', '충청남'],
    공주산성: ['공주(산성)', '충청남'],
    인천공항T1: ['인천공항1터미널', '인천'],
  };

  const subIdByKey = new Map();
  const missingSub = [];
  for (const [key, spec] of Object.entries(SUB_HUBS)) {
    const id = resolveSubId(subTerms, spec);
    if (id) subIdByKey.set(key, id);
    else missingSub.push(`${key}(${spec[0]})`);
  }
  if (missingSub.length) console.warn(`  [주의] 시외버스 터미널 ID 미해석: ${missingSub.join(', ')}`);

  const subCol = createPairCollector();
  // 호남권 양방향 핵심망
  subCol.addHubBi('광주', [
    '목포', '여수', '순천', '광양', '군산', '정읍',
    '해남', '완도', '진도', '담양', '보성', '고흥', '나주', '영광',
  ]);
  subCol.addHubBi('목포', ['여수', '순천', '해남', '완도', '진도', '나주', '영광']);
  subCol.addHubBi('순천', ['여수', '광양']);
  // 호남권 광역·관광 연계
  subCol.addHubUni('광주', ['전주', '대전복합', '부산서부', '노포', '창원', '인천공항T1']);
  subCol.addHubUni('여수', ['부산서부', '전주', '대전복합', '창원']);
  subCol.addHubUni('순천', ['부산서부', '전주', '대전복합', '보성', '고흥']);
  subCol.addHubUni('목포', ['부산서부', '전주']);
  subCol.addHubUni('군산', ['전주', '정읍']);

  // 경남 · 부산 · 경북권 양방향 및 부산/동해안 연계
  subCol.addHubBi('창원', ['거제고현', '김해', '마산남부', '진주', '삼천포']);
  subCol.addHubBi('거제고현', ['마산남부', '김해', '진주']);
  subCol.addHubBi('김해', ['마산남부', '진주']);
  subCol.addHubUni('창원', ['부산서부', '노포', '포항', '경주', '울산공업탑', '대전복합', '원주', '광주', '전주']);
  subCol.addHubUni('거제고현', ['부산서부', '노포', '대전복합', '광주']);
  subCol.addHubUni('김해', ['부산서부', '노포', '포항', '경주', '울산공업탑']);
  subCol.addHubUni('마산남부', ['부산서부', '노포', '울산공업탑']);
  subCol.addHubUni('삼천포', ['부산서부', '진주']);
  subCol.addHubUni('진주', ['부산서부', '노포']);
  subCol.add('합천', '부산서부');
  subCol.add('거창', '부산서부');
  subCol.add('산청', '부산서부');
  subCol.add('창녕', '부산서부');
  subCol.addHubUni('영천', ['포항', '경주']);
  subCol.addHubUni('영덕', ['포항', '노포']);

  // 강원 · 충청권 핵심망
  subCol.addHubBi('원주', ['삼척', '태백', '정선', '고한', '동해', '청주북부']);
  subCol.addHubBi('삼척', ['태백', '동해']);
  subCol.addHubUni('원주', ['춘천', '대전복합', '노포', '인천공항T1']);
  subCol.addHubUni('삼척', ['춘천', '포항', '노포']);
  subCol.addHubUni('태백', ['춘천', '노포']);
  subCol.addHubUni('대전복합', ['보은', '세종시', '청주북부', '공주산성', '유성복합']);
  subCol.addHubUni('유성복합', ['세종시', '공주산성', '보은']);
  subCol.addHubUni('아산온양', ['대전복합', '천안고속']);
  subCol.add('세종시', '대전복합');
  subCol.add('청주북부', '대전복합');
  subCol.add('보은', '대전복합');

  const resolvedSubPairs = [];
  for (const [fromKey, toKey] of subCol.pairs) {
    const depId = subIdByKey.get(fromKey);
    const arrId = subIdByKey.get(toKey);
    if (depId && arrId) resolvedSubPairs.push([depId, arrId, fromKey, toKey]);
  }

  console.log(`  시외버스 노선 조회: ${resolvedSubPairs.length}쌍 (기준일 ${sampleDate})`);
  let idx = 0;
  for (const [depId, arrId] of resolvedSubPairs) {
    idx++;
    const { count, cached } = await fetchSchedulePair(`${SUB_BASE}/GetStrtpntAlocFndSuberbsBusInfo`, 'sub-routes', depId, arrId);
    stats.intercity.queriedPairs++;
    if (cached) stats.intercity.cacheHits++;
    if (count > 0) {
      stats.intercity.activePairs++;
      stats.intercity.departures += count;
    }
    if (idx % 35 === 0 || idx === resolvedSubPairs.length) {
      console.log(`    진행 ${idx}/${resolvedSubPairs.length} (운행 노선 ${stats.intercity.activePairs}개 · 배차 ${stats.intercity.departures}건 · 캐시 ${stats.intercity.cacheHits}건)`);
    }
  }
}

// ───────────────────────── 3. KAC 전국공항 버스노선 ─────────────────────────
if (!only || only === 'kac') {
  console.log('\n[3/3] 한국공항공사 전국공항 버스노선(airport-bus/info) 수집 중...');
  const krAirports = readJson(path.join(REPO_ROOT, 'countries', 'kr', 'air', 'airports.json'))?.airports ?? [];
  const kacAirports = krAirports.filter((a) => a.iata !== 'ICN');
  stats.kac.airports = kacAirports.length;

  const perAirportCounts = {};
  for (const a of kacAirports) {
    let pageNo = 1;
    let totalCount = Infinity;
    let got = 0;
    const numOfRows = 100;
    while (got < totalCount) {
      const cacheFile = path.join(kacDir, `${a.iata}-p${pageNo}.xml`);
      const wasCached = !force && fs.existsSync(cacheFile);
      const xml = await fetchDataGoKr(
        KAC_URL,
        { schAirport: a.iata, numOfRows, pageNo },
        { cacheFile, force, delayMs, format: 'xml' },
      );
      if (wasCached) stats.kac.cacheHits++;
      const items = parseXmlItems(xml);
      const tcMatch = xml.match(/<totalCount>(\d+)<\/totalCount>/);
      totalCount = tcMatch ? Number(tcMatch[1]) : items.length;
      got += items.length;
      if (items.length < numOfRows || got >= totalCount) break;
      pageNo++;
    }
    perAirportCounts[a.iata] = got;
    stats.kac.routes += got;
    console.log(`  ${a.iata} (${a.name}): ${got}개 노선`);
  }

  writeJson(path.join(kacDir, 'fetch-log.json'), {
    source: 'kac-airport-bus',
    fetchedAt: today(),
    airportCount: kacAirports.length,
    totalRoutes: stats.kac.routes,
    perAirportCounts,
  }, true);
}

writeJson(path.join(tagoDir, 'fetch-log.json'), {
  sources: ['tago-express-bus', 'tago-intercity-bus'],
  sampleDate,
  fetchedAt: today(),
  express: stats.express,
  intercity: stats.intercity,
}, true);

console.log('\n=== 버스 API 수집 완료 ===');
console.log(`  고속버스: 터미널 ${stats.express.terminals}개 · 조회 ${stats.express.queriedPairs}쌍 → 운행 ${stats.express.activePairs}노선 (${stats.express.departures.toLocaleString()}배차)`);
console.log(`  시외버스: 터미널 ${stats.intercity.terminals}개 · 조회 ${stats.intercity.queriedPairs}쌍 → 운행 ${stats.intercity.activePairs}노선 (${stats.intercity.departures.toLocaleString()}배차)`);
console.log(`  공항버스: ${stats.kac.airports}개 공항 · 총 ${stats.kac.routes}개 노선`);
