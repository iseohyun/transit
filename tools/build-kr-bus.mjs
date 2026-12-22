/**
 * 캐시된 TAGO 고속버스 · 시외버스 API 및 한국공항공사 전국공항 버스노선 API 원본을 가공해
 * 정적 JSON 산출물 3종을 빌드한다.
 *
 * 원본 캐시:
 *   - <캐시>/raw/api/tago-bus/  (fetch-kr-bus.mjs 출력)
 *   - <캐시>/raw/api/kac-bus/   (fetch-kr-bus.mjs 출력)
 *   - countries/kr/bus/terminals.json (Phase 1 OSM 662개 터미널 기준, 멱등 재실행 가능)
 *   - countries/kr/air/airports.json  (공항 메타 참조)
 *
 * 결과:
 *   - countries/kr/bus/terminals.json (OSM 터미널에 TAGO expressId/intercityId/tagoName/cityName 병합)
 *   - countries/kr/bus/intercity.json (고속 · 시외 주요 노선 배차·소요시간·요금 스냅샷)
 *   - countries/kr/bus/airport.json   (한국공항공사 전국공항 연계 공항버스 222개 노선)
 *
 * 쓰는 법:
 *   node tools/build-kr-bus.mjs [--date 20261223] [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  parseArgs,
  parseXmlItems,
  readJson,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const tagoDir = path.join(cache, 'raw', 'api', 'tago-bus');
const kacDir = path.join(cache, 'raw', 'api', 'kac-bus');
const fetchLog = readJson(path.join(tagoDir, 'fetch-log.json'), {});
const sampleDate = String(args.date || fetchLog.sampleDate || '20261223').replace(/-/g, '');

const busDir = path.join(REPO_ROOT, 'countries', 'kr', 'bus');
const terminalsFile = path.join(busDir, 'terminals.json');
const intercityFile = path.join(busDir, 'intercity.json');
const airportFile = path.join(busDir, 'airport.json');
const krAirportsFile = path.join(REPO_ROOT, 'countries', 'kr', 'air', 'airports.json');

// ───────────────────────── 1. 원본 캐시 읽기 ─────────────────────────

function readPagedTagoCache(prefix) {
  const files = fs.readdirSync(tagoDir)
    .filter((f) => new RegExp(`^${prefix}-p\\d+\\.json$`).test(f))
    .sort((a, b) => Number(a.match(/p(\d+)/)[1]) - Number(b.match(/p(\d+)/)[1]));
  if (!files.length) throw new Error(`TAGO 캐시가 없습니다(${prefix}): ${tagoDir} — 먼저 node tools/fetch-kr-bus.mjs 실행`);
  const items = [];
  for (const f of files) items.push(...apiItemsOf(readJson(path.join(tagoDir, f))));
  return items;
}

const expTermsRaw = readPagedTagoCache('exp-terminals');
const subTermsRaw = readPagedTagoCache('sub-terminals');
const existingTerminalsJson = readJson(terminalsFile);
if (!existingTerminalsJson?.terminals?.length) {
  throw new Error(`Phase 1 terminals.json이 없습니다: ${terminalsFile}`);
}
const krAirports = readJson(krAirportsFile)?.airports ?? [];
const airportByIata = new Map(krAirports.map((a) => [a.iata, a]));

// ───────────────────────── 2. 지리 권역 · 이름 정규화 ─────────────────────────

/** Phase 1 build-kr-osm.mjs의 터미널 분류 규칙과 동일(재실행 멱등성 보장) */
function classifyOsmTerminal(name) {
  if (/도심공항/.test(name)) return 'airport';
  if (/종합|복합|공용|고속.*시외|시외.*고속|유[·\s]?스퀘어|동대구터미널/.test(name)) return 'combined';
  if (/고속|센트럴시티/.test(name)) return 'express';
  if (/시외|남부터미널|서부터미널|동부터미널|북부터미널/.test(name)) return 'intercity';
  return 'local';
}

/** 17개 시도 넉넉한 경계 박스 [minLat, maxLat, minLng, maxLng] — 동명이명 오매칭 차단용 */
const PROVINCE_BOXES = {
  서울: [37.38, 37.73, 126.72, 127.22],
  인천: [37.15, 37.85, 124.55, 126.82],
  경기: [36.85, 38.32, 126.35, 127.88],
  강원: [37.00, 38.65, 127.05, 129.42],
  충북: [36.00, 37.28, 127.25, 128.65],
  충남: [35.95, 37.10, 125.95, 127.42],
  대전: [36.15, 36.52, 127.22, 127.58],
  세종: [36.38, 36.75, 127.10, 127.42],
  전북: [35.25, 36.18, 126.35, 127.92],
  전남: [33.85, 35.52, 125.05, 127.92],
  광주: [35.02, 35.28, 126.64, 127.02],
  경북: [35.55, 37.60, 127.78, 131.05],
  대구: [35.60, 36.32, 128.32, 128.82],
  경남: [34.55, 35.92, 127.55, 129.25],
  부산: [34.95, 35.42, 128.75, 129.32],
  울산: [35.30, 35.75, 128.95, 129.50],
  제주: [33.10, 33.65, 126.05, 127.05],
};

const PROVINCE_FULL = {
  서울: '서울특별시',
  인천: '인천광역시',
  경기: '경기도',
  강원: '강원특별자치도',
  충북: '충청북도',
  충남: '충청남도',
  대전: '대전광역시',
  세종: '세종특별자치시',
  전북: '전북특별자치도',
  전남: '전라남도',
  광주: '광주광역시',
  경북: '경상북도',
  대구: '대구광역시',
  경남: '경상남도',
  부산: '부산광역시',
  울산: '울산광역시',
  제주: '제주특별자치도',
};

function normProvinceKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith('서울')) return '서울';
  if (s.startsWith('인천')) return '인천';
  if (s.startsWith('경기')) return '경기';
  if (s.startsWith('강원')) return '강원';
  if (s.startsWith('충청북') || s.startsWith('충북')) return '충북';
  if (s.startsWith('충청남') || s.startsWith('충남')) return '충남';
  if (s.startsWith('대전')) return '대전';
  if (s.startsWith('세종')) return '세종';
  if (s.startsWith('전라북') || s.startsWith('전북')) return '전북';
  if (s.startsWith('전라남') || s.startsWith('전남')) return '전남';
  if (s.startsWith('광주')) return '광주';
  if (s.startsWith('경상북') || s.startsWith('경북')) return '경북';
  if (s.startsWith('대구')) return '대구';
  if (s.startsWith('경상남') || s.startsWith('경남')) return '경남';
  if (s.startsWith('부산')) return '부산';
  if (s.startsWith('울산')) return '울산';
  if (s.startsWith('제주')) return '제주';
  return null;
}

function inProvinceBox(lat, lng, provKey) {
  const box = PROVINCE_BOXES[provKey];
  if (!box) return true;
  return lat >= box[0] && lat <= box[1] && lng >= box[2] && lng <= box[3];
}

function inAnyProvince(lat, lng, provKeys) {
  if (!provKeys?.length) return true;
  return provKeys.some((k) => inProvinceBox(lat, lng, k));
}

/** NAEK 고속버스 코드 첫째 자리 기반 권역 매핑 */
function expAllowedProvinces(terminalId, terminalNm) {
  if (/^경기광주/.test(terminalNm)) return ['경기'];
  if (/^전북/.test(terminalNm)) return ['전북'];
  const digit = String(terminalId || '').slice(4, 5);
  switch (digit) {
    case '0': return ['서울', '경기'];
    case '1': return ['경기', '인천', '서울'];
    case '2': return ['강원'];
    case '3': return ['대전', '세종', '충남'];
    case '4': return ['충북', '충남', '세종'];
    case '5': return ['광주', '전남'];
    case '6': return ['전북'];
    case '7': return ['부산', '울산', '경남'];
    case '8': return ['대구', '경북'];
    default: return null;
  }
}

/** OSM · TAGO 메타에서 정확한 광역시/도명 결정 (경계 인접 도시 오분류 방지) */
function inferCityName(t, exp, sub) {
  // 1) TAGO 시외버스 공식 cityName 최우선
  const fromSub = normProvinceKey(sub?.cityName);
  if (fromSub) return PROVINCE_FULL[fromSub];

  const nm = `${t.name} ${exp?.terminalNm || ''}`;
  // 2) 고속버스 NAEK 코드 및 광역시/특별시 명칭 규칙 (인접 도·광역시 정확 분리)
  if (exp?.terminalId) {
    const id = exp.terminalId;
    const d = id.slice(4, 5);
    if (d === '0') return '서울특별시';
    if (d === '1') {
      if (/인천|강화/.test(nm) && !/장유인천/.test(nm)) return '인천광역시';
      return '경기도';
    }
    if (d === '2') return '강원특별자치도';
    if (d === '3') {
      if (/대전|유성|신탄진/.test(nm)) return '대전광역시';
      if (/세종|조치원/.test(nm)) return '세종특별자치시';
      return '충청남도';
    }
    if (d === '4') {
      if (/세종/.test(nm)) return '세종특별자치시';
      if (/태안|대천|보령|서산/.test(nm)) return '충청남도';
      return '충청북도';
    }
    if (d === '5') {
      if (/광주|유[·\s]?스퀘어|송정|운암|비아|학동|소태/.test(nm) && !/경기광주/.test(nm)) return '광주광역시';
      return '전라남도';
    }
    if (d === '6') return '전북특별자치도';
    if (d === '7') {
      if (/부산|노포|사상|해운대|김해공항|기장/.test(nm)) return '부산광역시';
      if (/울산|언양|방어진/.test(nm)) return '울산광역시';
      return '경상남도';
    }
    if (d === '8') {
      if (/대구|서부정류장|군위|현풍/.test(nm)) return '대구광역시';
      return '경상북도';
    }
  }

  // 3) OSM region 필드 fallback
  const fromReg = normProvinceKey(t.region);
  if (fromReg) return PROVINCE_FULL[fromReg];

  // 4) 좌표 fallback (도 우선, 단 제주도는 명시 분리)
  if (inProvinceBox(t.lat, t.lng, '제주')) return '제주특별자치도';
  for (const k of ['경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남']) {
    if (inProvinceBox(t.lat, t.lng, k)) return PROVINCE_FULL[k];
  }
  return null;
}

const TERMINAL_SUFFIX_RE = /(시외고속|고속시외|시외버스종합|시외버스공용|시외버스|시외|고속버스|고속|종합버스|종합|복합|공용버스|공용|공영버스|공영|여객자동차|여객|버스공용|공동|시내버스|시내|임시|버스)?(터미널|정류장|정류소|승차장)$/g;

function normalizeCoreName(raw, { stripParen = false } = {}) {
  let s = String(raw || '')
    .replace(/\s+[A-Za-z][A-Za-z0-9\s\-'.()]*$/, '') // OSM 한글+영문 병기 꼬리 제거
    .trim();
  if (stripParen) s = s.replace(/\([^)]*\)/g, '');
  s = s.replace(/[\s·•\-_]/g, '');
  for (let i = 0; i < 3; i++) {
    const next = s.replace(TERMINAL_SUFFIX_RE, '');
    if (next === s) break;
    s = next;
  }
  if (s.length >= 3 && (s.endsWith('시') || s.endsWith('군'))) s = s.slice(0, -1);
  return s;
}

const GENERIC_CORES = new Set([
  '', '버스', '터미널', '정류장', '정류소', '고속', '시외', '종합', '복합',
  '서부', '동부', '남부', '북부', '중앙', '시청', '군청', '구청', '역', '공항', '공단', '시장',
]);

/** TAGO 비정규·보조 코드(수수료/통합단말/하차전용/완행/심야 중복코드 등) 필터 */
const TAGO_JUNK_RE = /통합단말|_수수료|\(하차\)|\(하행\)|\(상행\)|\(완행\)|\(심야\)|\/심야|\(일반\)|\(직통\)|\(완\)|금호직행|회송|군내|구간|공항리무진|\(공항\)|리무진\)|160번/;

/** 동일 명칭 중복 시 현행 활성 고속버스 코드 우선 */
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

/** 명시적 별칭 매핑 (TAGO terminalId → OSM terminal id) */
const EXPLICIT_EXP_TO_OSM = {
  NAEK010: 'kr-bus-seoul-express-bus-terminal',          // 서울경부 → 서울고속버스터미널
  NAEK021: 'kr-bus-central-city-bus-terminal',           // 센트럴시티(서울) → 센트럴시티터미널
  NAEK032: 'kr-bus-east-seoul-bus-terminal',             // 동서울 → 동서울종합터미널
  NAEK050: 'kr-bus-xkdg7kr',                             // 서울남부 → 서울남부터미널
  NAEK100: 'kr-bus-incheon-bus-terminal',                // 인천 → 인천종합터미널
  NAEK110: 'kr-bus-suwon-bus-terminal-2',                // 수원 → 수원종합버스터미널
  NAEK116: 'kr-bus-goyang-bus-terminal',                 // 고양백석 → 고양종합터미널
  NAEK120: 'kr-bus-seongnam-bus-terminal',               // 성남 → 성남종합버스터미널
  NAEK151: 'kr-bus-xwiunvy',                             // 경기광주 → 광주종합터미널(경기)
  NAEK200: 'kr-bus-gangneung-express-bus-terminal',      // 강릉 → 강릉고속버스터미널
  NAEK210: 'kr-bus-donghae-bus-terminal',                // 동해 → 동해시종합버스터미널
  NAEK220: 'kr-bus-samcheok-express-intercity-bus-terminal', // 삼척 → 삼척고속버스터미널
  NAEK230: 'kr-bus-sokcho-express-bus-terminal',         // 속초 → 속초고속버스터미널
  NAEK240: 'kr-bus-wonju-bus-terminal',                  // 원주 → 원주종합버스터미널
  NAEK244: 'kr-bus-xtiu3re',                             // 원주혁신 → 원주혁신도시고속버스정류소
  NAEK247: 'kr-bus-x8140mq',                             // 원주심사평가원 → 원주심사평가원고속버스정류소
  NAEK250: 'kr-bus-chuncheon-express-bus-terminal',      // 춘천 → 춘천고속버스터미널
  NAEK300: 'kr-bus-daejeon-terminal-complex-west-building', // 대전복합 → 대전복합터미널 서관
  NAEK305: 'kr-bus-daejeoncheongsa-terminal',            // 대전청사(샘머리) → 대전청사 터미널
  NAEK310: 'kr-bus-cheonan-express-bus-terminal',        // 천안 → 천안고속버스터미널
  NAEK320: 'kr-bus-gongju-bus-terminal',                 // 공주 → 공주종합버스터미널
  NAEK340: 'kr-bus-asan-intercity-bus-terminal',         // 아산온양 → 아산시외버스터미널
  NAEK352: 'kr-bus-sejong-express-intercity-bus-terminal', // 세종터미널 → 세종고속시외버스터미널
  NAEK353: 'kr-bus-xv2mnnm',                             // 세종청사 → 정부세종청사정류장
  NAEK360: 'kr-bus-yuseong-complex-terminal',            // 유성복합 → 유성복합터미널
  NAEK393: 'kr-bus-seosan-bus-terminal',                 // 서산 → 서산공용버스터미널
  NAEK394: 'kr-bus-taean-public-bus-terminal',           // 태안 → 태안공영버스터미널
  NAEK395: 'kr-bus-boryeong-bus-terminal',               // 보령 → 보령종합터미널
  NAEK400: 'kr-bus-cheongju-express-bus-terminal',       // 청주(고속) → 청주고속버스터미널
  NAEK420: 'kr-bus-chungju-bus-terminal',                // 충주 → 충주공용버스터미널
  NAEK450: 'kr-bus-jecheon-express-bus-terminal',        // 제천 → 제천고속버스터미널
  NAEK500: 'kr-bus-u-square',                            // 광주(유·스퀘어) → 유·스퀘어
  NAEK505: 'kr-bus-x350snq',                             // 목포 → 목포종합버스터미널
  NAEK510: 'kr-bus-yeosu-intercity-bus-terminal',        // 여수 → 여수종합버스터미널
  NAEK515: 'kr-bus-suncheon-central-bus-terminal',       // 순천 → 순천종합버스터미널
  NAEK520: 'kr-bus-xtnazpr',                             // 광양 → 광양공영버스터미널
  NAEK525: 'kr-bus-east-gwangyang-bus-terminal',         // 동광양(중마) → 동광양(중마)버스터미널
  NAEK535: 'kr-bus-gangjin-intercity-bus-terminal',      // 강진(전남) → 강진시외버스터미널
  NAEK602: 'kr-bus-jeonju-express-bus-terminal',         // 전주 → 전주고속버스터미널
  NAEK609: 'kr-bus-x9msb1v',                             // 전주시외 → 전주시외버스터미널
  NAEK610: 'kr-bus-gunsan-express-bus-terminal',         // 군산 → 군산고속버스터미널
  NAEK611: 'kr-bus-daeyagosok-terminal',                 // 군산대야 → 대야고속터미널
  NAEK615: 'kr-bus-iksan-bus-terminal',                  // 익산 → 익산시외고속버스터미널
  NAEK625: 'kr-bus-namwon-express-bus-terminal',         // 남원 → 남원고속버스터미널
  NAEK630: 'kr-bus-jeongeup-bus-terminal',               // 정읍 → 정읍공용버스터미널
  NAEK644: 'kr-bus-gangjin-bus-terminal',                // 전북강진 → 강진공용버스터미널(임실)
  NAEK700: 'kr-bus-busan-central-bus-terminal',          // 부산 → 부산종합버스터미널
  NAEK703: 'kr-bus-busan-seobu-intercity-bus-terminal',  // 부산사상 → 부산서부시외버스터미널
  NAEK705: 'kr-bus-masan-express-bus-terminal',          // 마산 → 마산고속버스터미널
  NAEK710: 'kr-bus-changwon-bus-terminal',               // 창원 → 창원종합버스터미널
  NAEK714: 'kr-bus-ulsan-intercity-bus-terminal',        // 울산시외 → 울산시외버스터미널
  NAEK715: 'kr-bus-ulsan-express-bus-terminal',          // 울산 → 울산고속버스터미널
  NAEK721: 'kr-bus-jinju-intercity-bus-terminal',        // 진주시외 → 진주시외버스터미널
  NAEK722: 'kr-bus-xdaaxfs',                             // 진주 → 진주 고속버스터미널
  NAEK730: 'kr-bus-tongyeong-bus-terminal',              // 통영 → 통영종합버스터미널
  NAEK732: 'kr-bus-gohyeon-intercity-bus-terminal',      // 고현 → 고현 시외버스 터미널
  NAEK735: 'kr-bus-x1dyzbso',                            // 김해 → 김해 여객 터미널
  NAEK801: 'kr-bus-dongdaegu-bus-terminal',              // 동대구 → 동대구터미널
  NAEK805: 'kr-bus-seodaegu-express-bus-terminal',       // 서대구 → 서대구고속버스터미널
  NAEK810: 'kr-bus-gumi-bus-terminal',                   // 구미 → 구미종합터미널
  NAEK811: 'kr-bus-seobu-bus-terminal',                  // 대구서부 → 서부정류장
  NAEK815: 'kr-bus-gyeongju-express-bus-terminal',       // 경주 → 경주고속버스터미널
  NAEK830: 'kr-bus-x8bnnk3',                             // 포항 → 포항고속버스터미널
  NAEK831: 'kr-bus-pohang-intercity-bus-terminal',       // 포항시외 → 포항시외버스터미널
  NAEK840: 'kr-bus-andong-intercity-terminal',           // 안동 → 안동터미널
  NAEK850: 'kr-bus-jeomchon-intercity-bus-terminal',     // 점촌(문경시청) → 점촌시외버스터미널
};

/** 동일 물리 터미널의 보조 고속코드(노선 엔드포인트 해석 전용, 기본 expressId는 덮어쓰지 않음) */
const SECONDARY_EXP_TO_OSM = {
  NAEK401: 'kr-bus-cheongju-express-bus-terminal',       // 청주(센트럴) → 청주고속버스터미널
};

const EXPLICIT_SUB_TO_OSM = {
  NAI6193701: 'kr-bus-u-square',                         // 광주(유·스퀘어) → 유·스퀘어
  NAI4696901: 'kr-bus-busan-seobu-intercity-bus-terminal', // 부산서부(사상) → 부산서부시외버스터미널
  NAI4620402: 'kr-bus-busan-central-bus-terminal',       // 노포 → 부산종합버스터미널
  NAI3455101: 'kr-bus-daejeon-terminal-complex-west-building', // 대전복합 → 대전복합터미널 서관
  NAI3417501: 'kr-bus-yuseong-complex-terminal',         // 유성복합 → 유성복합터미널
  NAI3015401: 'kr-bus-sejong-express-intercity-bus-terminal', // 세종시 → 세종고속시외버스터미널
  NAI3010701: 'kr-bus-xv2mnnm',                          // 세종청사 → 정부세종청사정류장
  NAI5325101: 'kr-bus-gohyeon-intercity-bus-terminal',   // 거제(고현) → 고현 시외버스 터미널
  NAI5275903: 'kr-bus-jinju-intercity-bus-terminal',     // 진주(경전) → 진주시외버스터미널
  NAI5139301: 'kr-bus-changwon-bus-terminal',            // 창원 → 창원종합버스터미널
  NAI5093801: 'kr-bus-x1dyzbso',                         // 김해 → 김해 여객 터미널
  NAI5493303: 'kr-bus-x9msb1v',                          // 전주 → 전주시외버스터미널
  NAI5403701: 'kr-bus-gunsan-intercity-bus-terminal',    // 군산 → 군산시외버스터미널
  NAI5467402: 'kr-bus-iksan-bus-terminal',               // 익산고속 → 익산시외고속버스터미널
  NAI5615801: 'kr-bus-jeongeup-bus-terminal',            // 정읍 → 정읍공용버스터미널
  NAI5864201: 'kr-bus-x350snq',                          // 목포 → 목포종합버스터미널
  NAI5971501: 'kr-bus-yeosu-intercity-bus-terminal',     // 여수 → 여수종합버스터미널
  NAI5796001: 'kr-bus-suncheon-central-bus-terminal',    // 순천 → 순천종합버스터미널
  NAI5775801: 'kr-bus-xtnazpr',                          // 광양 → 광양공영버스터미널
  NAI5794001: 'kr-bus-xrxyldk',                          // 순천북부 → 순천북부시외버스정류장
  NAI5903801: 'kr-bus-haenam-jonghab-bus-terminal',      // 해남 → 해남종합버스터미널
  NAI5911401: 'kr-bus-wando-terminal',                   // 완도 → 완도공용버스터미널
  NAI5892201: 'kr-bus-jindo-terminal',                   // 진도 → 진도공용터미널
  NAI5734401: 'kr-bus-damyang-bus-terminal',             // 담양 → 담양공용버스터미널
  NAI5945801: 'kr-bus-boseong-terminal',                 // 보성 → 보성공용터미널
  NAI5954001: 'kr-bus-goheung-bus-terminal',             // 고흥 → 고흥공용정류장
  NAI5825501: 'kr-bus-naju-intercity-bus-terminal',      // 나주 → 나주시외버스터미널
  NAI3776001: 'kr-bus-pohang-intercity-bus-terminal',    // 포항 → 포항시외버스터미널
  NAI3815701: 'kr-bus-gyeongju-intercity-bus-terminal',  // 경주시외 → 경주시외버스터미널
  NAI3888501: 'kr-bus-yeongcheon-bus-terminal',          // 영천 → 영천버스터미널
  NAI3643101: 'kr-bus-xcoa829',                          // 영덕 → 영덕버스터미널
  NAI2638201: 'kr-bus-wonju-bus-terminal',               // 원주 → 원주종합버스터미널
  NAI2443501: 'kr-bus-chuncheon-bus-terminal',           // 춘천 → 춘천시외버스터미널
  NAI2592901: 'kr-bus-samcheok-terminal',                // 삼척 → 삼척 터미널
  NAI2600701: 'kr-bus-taebaek-bus-terminal',             // 태백 → 태백버스정류장
  NAI2574902: 'kr-bus-donghae-bus-terminal',             // 동해(직) → 동해시종합버스터미널
  NAI2613201: 'kr-bus-jeongseon-bus-terminal',           // 정선 → 정선공영버스터미널
  NAI2615508: 'kr-bus-gohansabuk-intercity-bus-terminal', // 고한 → 고한사북시외버스터미널
  NAI2812001: 'kr-bus-x1gsi9e7',                         // 청주북부터미널 → 청주북부터미널
  NAI2891101: 'kr-bus-boeun-bus-terminal',               // 보은 → 보은버스공용터미널
  NAI3151704: 'kr-bus-asan-intercity-bus-terminal',      // 아산(온양) → 아산시외버스터미널
  NAI3112003: 'kr-bus-cheonan-express-bus-terminal',     // 천안고속 → 천안고속버스터미널
  NAI3253801: 'kr-bus-gongju-sanseong-dong-intercity-bus-stop', // 공주(산성) → 공주산성정류소
  NAI5255901: 'kr-bus-samcheonpo-intercity-bus-terminal', // 삼천포 → 삼천포 시외버스 터미널
  NAI5023301: 'kr-bus-hapcheon-terminal',                // 합천 → 합천정류장
  NAI5222501: 'kr-bus-sancheong-intercity-bus-terminal', // 산청 → 산청시외버스터미널
  NAI5032301: 'kr-bus-xd89ku9',                          // 창녕 → 창녕 시외버스 터미널
  NAI6314601: 'kr-bus-jeju-intercity-bus-terminal',      // 제주종합 → 제주시외버스터미널
  NAI3695102: 'kr-bus-jeomchon-intercity-bus-terminal',  // 점촌(문경시청) → 점촌시외버스터미널
  NAI6111601: 'kr-bus-unam-dong-intercity-bus-stop',     // 운암동 → 운암동시외버스정류소
  NAI6150401: 'kr-bus-x9lfnrw',                          // 소태역 → 소태역시외버스정류장
  NAI6145601: 'kr-bus-x1qqdnm1',                         // 학동 → 학동시외버스정류장
};

// ───────────────────────── 3. Phase 1 OSM 662 터미널 ↔ TAGO 매칭 ─────────────────────────

// Phase 1 OSM 터미널만 추출(멱등 재실행)
const osmTerminals = existingTerminalsJson.terminals
  .filter((t) => Boolean(t.osmId))
  .map((t) => ({
    id: t.id,
    name: t.name,
    ...(t.nameEn ? { nameEn: t.nameEn } : {}),
    type: classifyOsmTerminal(t.name),
    ...(t.region ? { region: t.region } : {}),
    ...(t.operator ? { operator: t.operator } : {}),
    lat: t.lat,
    lng: t.lng,
    osmId: t.osmId,
  }));

const osmById = new Map(osmTerminals.map((t) => [t.id, t]));
const osmCoreIndex = new Map();
for (const t of osmTerminals) {
  const c = normalizeCoreName(t.name, { stripParen: false });
  const c2 = normalizeCoreName(t.name, { stripParen: true });
  for (const key of new Set([c, c2])) {
    if (!key || key.length < 2 || GENERIC_CORES.has(key)) continue;
    if (!osmCoreIndex.has(key)) osmCoreIndex.set(key, []);
    osmCoreIndex.get(key).push(t);
  }
}

/** 자동 매칭 시 OSM 후보 점수화 (시외/고속 분리 및 시내정류장 회피) */
function scoreOsmCandidate(osm, mode, tagoNm) {
  if (/시내버스|하차전용|임시승차장|종점/.test(osm.name)) return -100;
  let score = 0;
  const tagoIsIntercity = /시외/.test(tagoNm);
  const tagoIsExpress = /고속/.test(tagoNm);
  if (mode === 'express' && !tagoIsIntercity) {
    if (osm.type === 'express') score += 40;
    else if (osm.type === 'combined') score += 30;
    else if (osm.type === 'local') score += 15;
    else if (osm.type === 'intercity') score += 5;
  } else if (mode === 'intercity' && !tagoIsExpress) {
    if (osm.type === 'intercity') score += 40;
    else if (osm.type === 'combined') score += 30;
    else if (osm.type === 'local') score += 15;
    else if (osm.type === 'express') score += 5;
  } else if (tagoIsExpress) {
    if (osm.type === 'express') score += 40;
    else if (osm.type === 'combined') score += 25;
  } else if (tagoIsIntercity) {
    if (osm.type === 'intercity') score += 40;
    else if (osm.type === 'combined') score += 25;
  }
  if (/터미널/.test(osm.name)) score += 10;
  else if (/정류장|정류소/.test(osm.name)) score += 3;
  if (osm.nameEn) score += 2;
  if (/방면\)|방향\)/.test(osm.name)) score -= 25;
  return score;
}

const expTermById = new Map(expTermsRaw.map((t) => [t.terminalId, t]));
const subTermById = new Map(subTermsRaw.map((t) => [t.terminalId, t]));

const expIdToOsmId = new Map();
const subIdToOsmId = new Map();
const matchedOsmExp = new Map(); // osmId -> TAGO exp item
const matchedOsmSub = new Map(); // osmId -> TAGO sub item

// 3-1) 고속버스 명시적 매핑 먼저 적용
for (const [expId, osmId] of Object.entries(EXPLICIT_EXP_TO_OSM)) {
  const exp = expTermById.get(expId);
  const osm = osmById.get(osmId);
  if (exp && osm) {
    expIdToOsmId.set(expId, osmId);
    matchedOsmExp.set(osmId, exp);
  }
}
for (const [expId, osmId] of Object.entries(SECONDARY_EXP_TO_OSM)) {
  if (expTermById.has(expId) && osmById.has(osmId)) expIdToOsmId.set(expId, osmId);
}

// 중복 명칭이 있는 NAEK 코드 중 비활성 코드는 자동 매칭에서 제외
const expDupGroups = new Map();
for (const t of expTermsRaw) {
  if (!expDupGroups.has(t.terminalNm)) expDupGroups.set(t.terminalNm, []);
  expDupGroups.get(t.terminalNm).push(t.terminalId);
}
const expSkippedInactive = new Set();
for (const [nm, ids] of expDupGroups) {
  if (ids.length <= 1) continue;
  const keep = EXP_PREFERRED_IDS[nm] && ids.includes(EXP_PREFERRED_IDS[nm]) ? EXP_PREFERRED_IDS[nm] : ids[0];
  for (const id of ids) if (id !== keep) expSkippedInactive.add(id);
}

// 3-2) 고속버스 일반 정규화 매칭
for (const exp of expTermsRaw) {
  if (expIdToOsmId.has(exp.terminalId) || expSkippedInactive.has(exp.terminalId)) continue;
  if (TAGO_JUNK_RE.test(exp.terminalNm) || /^NAEK9/.test(exp.terminalId)) continue;
  const allowedProvs = expAllowedProvinces(exp.terminalId, exp.terminalNm);
  const core = normalizeCoreName(exp.terminalNm, { stripParen: false });
  if (!core || core.length < 2 || GENERIC_CORES.has(core)) continue;
  const cands = (osmCoreIndex.get(core) ?? []).filter((o) => {
    if (matchedOsmExp.has(o.id)) return false;
    if (!inAnyProvince(o.lat, o.lng, allowedProvs)) return false;
    if (o.region) {
      const rp = normProvinceKey(o.region);
      if (rp && allowedProvs && !allowedProvs.includes(rp)) return false;
    }
    return true;
  });
  if (!cands.length) continue;
  cands.sort((a, b) => scoreOsmCandidate(b, 'express', exp.terminalNm) - scoreOsmCandidate(a, 'express', exp.terminalNm));
  const best = cands[0];
  if (scoreOsmCandidate(best, 'express', exp.terminalNm) < 0) continue;
  expIdToOsmId.set(exp.terminalId, best.id);
  matchedOsmExp.set(best.id, exp);
}

// 3-3) 시외버스 명시적 매핑 먼저 적용
for (const [subId, osmId] of Object.entries(EXPLICIT_SUB_TO_OSM)) {
  const sub = subTermById.get(subId);
  const osm = osmById.get(osmId);
  if (sub && osm) {
    subIdToOsmId.set(subId, osmId);
    matchedOsmSub.set(osmId, sub);
  }
}

// 3-4) 시외버스 일반 정규화 매칭 (시도 경계 검증 필수, 괄호 지명 오매칭 방지)
for (const sub of subTermsRaw) {
  if (subIdToOsmId.has(sub.terminalId)) continue;
  if (TAGO_JUNK_RE.test(sub.terminalNm)) continue;
  // 괄호로 다른 시/군이 붙은 정류소(예: 대구(강진), 마산(해남), 동해(전남))는 괄호 제거 매칭 금지
  const provKey = normProvinceKey(sub.cityName);
  if (!provKey) continue;
  const core = normalizeCoreName(sub.terminalNm, { stripParen: false });
  if (!core || core.length < 2 || GENERIC_CORES.has(core)) continue;
  // 너무 흔한 마을/일반 명칭이나 공항/병원/역 하위 정류장 오매칭 방지
  if (/\(/.test(sub.terminalNm) && !/터미널|정류장|정류소/.test(sub.terminalNm)) continue;

  const cands = (osmCoreIndex.get(core) ?? []).filter((o) => {
    if (matchedOsmSub.has(o.id)) return false;
    if (!inProvinceBox(o.lat, o.lng, provKey)) return false;
    if (o.region) {
      const rp = normProvinceKey(o.region);
      if (rp && rp !== provKey) return false;
    }
    return true;
  });
  if (!cands.length) continue;
  cands.sort((a, b) => scoreOsmCandidate(b, 'intercity', sub.terminalNm) - scoreOsmCandidate(a, 'intercity', sub.terminalNm));
  const best = cands[0];
  if (scoreOsmCandidate(best, 'intercity', sub.terminalNm) < 0) continue;
  subIdToOsmId.set(sub.terminalId, best.id);
  matchedOsmSub.set(best.id, sub);
}

// 3-5) OSM 터미널에 TAGO 속성 병합 및 type 보강
let osmMatchedExpCount = 0;
let osmMatchedSubCount = 0;
let osmMatchedBothCount = 0;
let osmTypeUpgraded = 0;

for (const t of osmTerminals) {
  const exp = matchedOsmExp.get(t.id);
  const sub = matchedOsmSub.get(t.id);
  if (!exp && !sub) continue;

  if (exp) osmMatchedExpCount++;
  if (sub) osmMatchedSubCount++;
  if (exp && sub) osmMatchedBothCount++;

  const prevType = t.type;
  if (t.type !== 'airport') {
    if (exp && sub) t.type = 'combined';
    else if (exp && t.type === 'local') t.type = 'express';
    else if (sub && t.type === 'local') t.type = 'intercity';
  }
  if (t.type !== prevType) osmTypeUpgraded++;

  if (exp) t.expressId = exp.terminalId;
  if (sub) t.intercityId = sub.terminalId;
  t.tagoName = exp ? exp.terminalNm : sub.terminalNm;
  const cityName = inferCityName(t, exp, sub);
  if (cityName) t.cityName = cityName;
}

// ───────────────────────── 4. 고속 · 시외버스 노선(intercity.json) ─────────────────────────

/** TAGO YYYYMMDDHHMM(12자리) 또는 YYYYMMDDHHMMSS(14자리) 파싱 */
function parseTagoDateTime(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const epochMin = Math.floor(Date.UTC(y, mo - 1, d, h, mi) / 60000);
  const hhmm = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  return { epochMin, hhmm };
}

/** 노선별 미매칭 TAGO 종점 → lat: null 보조 터미널 자동 등록 */
const addedTagoTerminals = new Map();

function ensureRouteTerminalId(kind, tagoId, fallbackName) {
  if (kind === 'express') {
    const hit = expIdToOsmId.get(tagoId);
    if (hit) return hit;
  } else {
    const hit = subIdToOsmId.get(tagoId);
    if (hit) return hit;
  }
  const synId = `kr-bus-tago-${tagoId.toLowerCase()}`;
  if (!addedTagoTerminals.has(synId)) {
    const meta = kind === 'express' ? expTermById.get(tagoId) : subTermById.get(tagoId);
    const name = meta?.terminalNm || fallbackName || tagoId;
    const prov = kind === 'intercity' ? normProvinceKey(meta?.cityName) : null;
    addedTagoTerminals.set(synId, {
      id: synId,
      name,
      type: kind,
      lat: null,
      lng: null,
      ...(kind === 'express' ? { expressId: tagoId } : { intercityId: tagoId }),
      tagoName: name,
      ...(prov ? { cityName: PROVINCE_FULL[prov] } : (meta?.cityName ? { cityName: meta.cityName } : {})),
    });
  }
  return synId;
}

function loadRouteBucket(subFolder, kind) {
  const dir = path.join(tagoDir, subFolder, sampleDate);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const grouped = new Map(); // "dep_arr" -> raw items[]
  for (const f of files) {
    const m = f.match(/^([A-Z0-9]+)_([A-Z0-9]+)(?:_p\d+)?\.json$/);
    if (!m) continue;
    const key = `${m[1]}_${m[2]}`;
    const items = apiItemsOf(readJson(path.join(dir, f)));
    if (!grouped.has(key)) grouped.set(key, { depId: m[1], arrId: m[2], items: [] });
    grouped.get(key).items.push(...items);
  }

  const routes = [];
  for (const { depId, arrId, items } of grouped.values()) {
    if (!items.length) continue;

    const depMeta = kind === 'express' ? expTermById.get(depId) : subTermById.get(depId);
    const arrMeta = kind === 'express' ? expTermById.get(arrId) : subTermById.get(arrId);
    const fromName = String(items[0].depPlaceNm || depMeta?.terminalNm || depId).trim();
    const toName = String(items[0].arrPlaceNm || arrMeta?.terminalNm || arrId).trim();

    const seenDep = new Set();
    const departures = [];
    const durations = [];
    const gradeFareCounts = new Map(); // grade -> Map(fare -> count)

    for (const it of items) {
      const depT = parseTagoDateTime(it.depPlandTime);
      const arrT = parseTagoDateTime(it.arrPlandTime);
      if (!depT || !arrT) continue;
      const grade = String(it.gradeNm || '일반').trim();
      const fare = Number.isFinite(Number(it.charge)) ? Math.round(Number(it.charge)) : 0;
      const sig = `${depT.hhmm}|${arrT.hhmm}|${grade}|${fare}`;
      if (seenDep.has(sig)) continue;
      seenDep.add(sig);

      const dur = arrT.epochMin - depT.epochMin;
      if (dur >= 5 && dur <= 720) durations.push(dur);
      if (fare > 0) {
        if (!gradeFareCounts.has(grade)) gradeFareCounts.set(grade, new Map());
        const m = gradeFareCounts.get(grade);
        m.set(fare, (m.get(fare) || 0) + 1);
      }
      departures.push([depT.hhmm, arrT.hhmm, grade, fare]);
    }
    if (!departures.length) continue;

    departures.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2], 'ko'));

    // 등급별 대표 운임(최빈값, 동률이면 최소값)
    const fares = {};
    for (const [grade, fareMap] of [...gradeFareCounts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ko'))) {
      const top = [...fareMap.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      if (top) fares[grade] = top[0];
    }

    const fromId = ensureRouteTerminalId(kind, depId, fromName);
    const toId = ensureRouteTerminalId(kind, arrId, toName);
    const minMin = durations.length ? Math.min(...durations) : null;
    const maxMin = durations.length ? Math.max(...durations) : null;

    routes.push({
      kind,
      fromId,
      toId,
      fromTerminalId: depId,
      toTerminalId: arrId,
      from: fromName,
      to: toName,
      count: departures.length,
      ...(minMin !== null ? { minMin } : {}),
      ...(maxMin !== null ? { maxMin } : {}),
      first: departures[0][0],
      last: departures[departures.length - 1][0],
      fares,
      departures,
    });
  }

  return routes;
}

const expRoutes = loadRouteBucket('exp-routes', 'express');
const subRoutes = loadRouteBucket('sub-routes', 'intercity');
const allIntercityRoutes = [...expRoutes, ...subRoutes].sort(
  (a, b) => a.kind.localeCompare(b.kind)
    || a.from.localeCompare(b.from, 'ko')
    || a.to.localeCompare(b.to, 'ko')
    || a.fromTerminalId.localeCompare(b.fromTerminalId)
    || a.toTerminalId.localeCompare(b.toTerminalId),
);

const builtAt = today();

// 최종 terminals.json 조립 (OSM 662 + 노선 종점 중 미매칭 TAGO 보조 터미널)
const finalTerminals = [
  ...osmTerminals,
  ...[...addedTagoTerminals.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id)),
];

// 참조 무결성 검사: intercity.json의 모든 fromId/toId가 terminals.json에 존재하는지 확인
const finalTermIdSet = new Set(finalTerminals.map((t) => t.id));
for (const r of allIntercityRoutes) {
  if (!finalTermIdSet.has(r.fromId) || !finalTermIdSet.has(r.toId)) {
    throw new Error(`터미널 ID 무결성 오류: ${r.fromId} -> ${r.toId}`);
  }
}

const terminalsPayload = {
  v: 1,
  builtAt,
  ...(existingTerminalsJson.osmTime ? { osmTime: existingTerminalsJson.osmTime } : {}),
  types: existingTerminalsJson.types,
  count: finalTerminals.length,
  terminals: finalTerminals,
};

const intercityPayload = {
  v: 1,
  builtAt,
  sampleDate: `${sampleDate.slice(0, 4)}-${sampleDate.slice(4, 6)}-${sampleDate.slice(6, 8)}`,
  routeCount: allIntercityRoutes.length,
  departureFields: ['dep', 'arr', 'grade', 'fare'],
  routes: allIntercityRoutes,
};

// ───────────────────────── 5. 한국공항공사 전국공항 버스(airport.json) ─────────────────────────

function cleanMultiline(s) {
  return String(s || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function parseKrw(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  if (/^[\d,\s]+$/.test(t)) return Number(t.replace(/[,\s]/g, ''));
  return null;
}

function normalizeBusTime(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  // KAC 원본에 분이 누락된 임시값("01:" 등)은 무효 처리
  if (/^\d{1,2}:$/.test(t)) return null;
  return t;
}

function parseCompanyAndPhone(raw) {
  const text = cleanMultiline(raw).replace(/\n/g, ' ').trim();
  if (!text) return { company: null, phone: null };
  // 전화번호 패턴: 02)2667-0386, 043) 235-3167, 053-746 - 6407, 061-283-5507~5508, 064-120, 1588-7946, 443-3077
  const phoneRe = /(?:\d{2,4}\s*[)-]\s*\d{3,4}\s*-\s*\d{4}(?:\s*[~-]\s*\d{1,4})?|\d{2,3}-120|\d{3,4}-\d{4})/g;
  const phones = [...text.matchAll(phoneRe)].map((m) => m[0].replace(/\s*[)-]\s*/g, '-').replace(/\s*-\s*/g, '-').replace(/\s*~\s*/g, '~'));
  const phone = phones.length ? [...new Set(phones)].join(', ') : null;
  let company = text
    .replace(phoneRe, '')
    .replace(/\bTEL\s*:?/gi, '')
    .replace(/문의전화\s*:?/g, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s*[,/]\s*[,/]\s*/g, ', ')
    .replace(/^[\s,/:·\-()]+|[\s,/:·\-()]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  company = company.replace(/\s*,\s*/g, ', ').replace(/,\s*$/, '').trim();
  return { company: company || null, phone };
}

function parseRouteStops(routeText) {
  if (!routeText) return [];
  // 안내문이 섞인 경우 첫/가장 긴 경유지 체인 줄 선택
  const lines = routeText.split('\n').filter((l) => !/^[`*※]/.test(l) && !/운행중단|공지사항|항공기\s*(출발|도착)/.test(l));
  const chainLine = lines.find((l) => /[↔⇒→\-]/.test(l)) || '';
  if (!chainLine) return [];
  const sep = chainLine.includes('↔')
    ? /\s*↔\s*/
    : chainLine.includes('⇒')
      ? /\s*⇒\s*/
      : chainLine.includes('→')
        ? /\s*→\s*/
        : /\s*-\s*/;
  const parts = chainLine
    .split(sep)
    .map((p) => p.replace(/^[◎●•·\s]+/, '').trim())
    .filter(Boolean);
  return parts.length >= 2 ? parts : [];
}

const kacFiles = fs.existsSync(kacDir)
  ? fs.readdirSync(kacDir).filter((f) => /^[A-Z]{3}-p\d+\.xml$/.test(f)).sort()
  : [];
if (!kacFiles.length) throw new Error(`KAC 공항버스 XML 캐시가 없습니다: ${kacDir} — 먼저 node tools/fetch-kr-bus.mjs 실행`);

const kacByIata = new Map();
for (const f of kacFiles) {
  const iata = f.slice(0, 3);
  if (!kacByIata.has(iata)) kacByIata.set(iata, []);
  const xml = fs.readFileSync(path.join(kacDir, f), 'utf8');
  kacByIata.get(iata).push(...parseXmlItems(xml));
}

const airportRouteMap = {};
const airportRoutes = [];

for (const iata of [...kacByIata.keys()].sort()) {
  const ap = airportByIata.get(iata);
  const airportName = ap?.name || iata;
  const items = kacByIata.get(iata);
  const ids = [];
  let seq = 0;

  for (const it of items) {
    seq++;
    const id = `kr-abus-${iata.toLowerCase()}-${String(seq).padStart(3, '0')}`;
    const busNo = cleanMultiline(it.BUS_DATA_BUS_NUM).replace(/\n/g, ' ');
    const category = cleanMultiline(it.BUS_CATEGORY_KOR_NAME).replace(/\n/g, ' ');
    const boarding = cleanMultiline(it.BUS_DATA_GETON_KOR);
    const routeText = cleanMultiline(it.BUS_DATA_ROUTE_KOR);
    const stops = parseRouteStops(routeText);
    const cashFare = parseKrw(it.BUS_DATA_MONEY);
    const cardFare = parseKrw(it.BUS_DATA_CARD);
    const first = normalizeBusTime(it.BUS_DATA_FIRST_TIME);
    const last = normalizeBusTime(it.BUS_DATA_END_TIME);
    const interval = cleanMultiline(it.BUS_DATA_ETC_KOR);
    const { company, phone } = parseCompanyAndPhone(it.BUS_DATA_COMNAME_KOR);

    ids.push(id);
    airportRoutes.push({
      id,
      airport: iata,
      airportName,
      busNo,
      ...(category ? { category } : {}),
      ...(boarding ? { boarding } : {}),
      ...(stops.length ? { stops } : {}),
      ...(routeText ? { routeText } : {}),
      ...(cashFare !== null ? { cashFare } : {}),
      ...(cardFare !== null ? { cardFare } : {}),
      ...(first ? { first } : {}),
      ...(last ? { last } : {}),
      ...(interval ? { interval } : {}),
      ...(company ? { company } : {}),
      ...(phone ? { phone } : {}),
    });
  }
  airportRouteMap[iata] = ids;
}

const airportPayload = {
  v: 1,
  builtAt,
  count: airportRoutes.length,
  airports: airportRouteMap,
  routes: airportRoutes,
};

// ───────────────────────── 6. 파일 쓰기 및 통계 출력 ─────────────────────────

function writeAndMeasure(file, data) {
  const bytes = writeJson(file, data, false);
  const gz = zlib.gzipSync(fs.readFileSync(file)).length;
  return { bytes, gz };
}

const fTerm = writeAndMeasure(terminalsFile, terminalsPayload);
const fInter = writeAndMeasure(intercityFile, intercityPayload);
const fAir = writeAndMeasure(airportFile, airportPayload);

const tagoUnmatched = {
  expressTotal: expTermsRaw.length,
  expressMatchedToOsm: expIdToOsmId.size,
  expressUnmatched: expTermsRaw.length - expIdToOsmId.size,
  intercityTotal: subTermsRaw.length,
  intercityMatchedToOsm: subIdToOsmId.size,
  intercityUnmatched: subTermsRaw.length - subIdToOsmId.size,
  addedRouteEndpointsNoCoord: addedTagoTerminals.size,
};

const kb = (n) => `${(n / 1024).toFixed(1)}KB`;
const totalDepartures = allIntercityRoutes.reduce((s, r) => s + r.count, 0);

console.log('\n=== 한국 버스 Phase 2 빌드 완료 (countries/kr/bus/) ===');
console.log(`  terminals.json : 총 ${finalTerminals.length}개 (OSM ${osmTerminals.length}개 + 미매칭 노선종점 ${addedTagoTerminals.size}개) · ${kb(fTerm.bytes)} (gz ${kb(fTerm.gz)})`);
console.log(`    - OSM↔TAGO 매칭: 고속 ${osmMatchedExpCount}개 · 시외 ${osmMatchedSubCount}개 · 양쪽 모두 ${osmMatchedBothCount}개 · 유형 보강 ${osmTypeUpgraded}개`);
console.log(`    - tagoUnmatched:`, JSON.stringify(tagoUnmatched));
if (addedTagoTerminals.size) {
  console.log(`    - 미매칭 노선종점(lat:null):`, [...addedTagoTerminals.values()].map((t) => `${t.id}:${t.name}(${t.expressId || t.intercityId})`).join(', '));
}
console.log(`  intercity.json : ${allIntercityRoutes.length}개 노선 (고속 ${expRoutes.length} · 시외 ${subRoutes.length}, 배차 ${totalDepartures.toLocaleString()}건, 기준일 ${intercityPayload.sampleDate}) · ${kb(fInter.bytes)} (gz ${kb(fInter.gz)})`);
console.log(`  airport.json   : ${airportRoutes.length}개 노선 (${Object.keys(airportRouteMap).length}개 KAC 공항) · ${kb(fAir.bytes)} (gz ${kb(fAir.gz)})`);
