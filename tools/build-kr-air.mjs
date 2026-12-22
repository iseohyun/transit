/**
 * 한국 항공 스케줄 통합 빌드 (TAGO 국내선 + IIAC 인천국제선 + KAC 지방국제선 CSV).
 *
 * 입력:
 *   - countries/kr/air/airports.json
 *   - global/airports.json
 *   - <캐시>/raw/api/air/tago-domestic/*
 *   - <캐시>/raw/api/air/iiac/*
 *   - <캐시>/raw/data-go-kr/한국공항공사_국제선 항공기스케줄_*.csv
 *
 * 출력:
 *   - countries/kr/air/schedules.json
 *
 * 쓰는 법:
 *   node tools/build-kr-air.mjs [--kac <csv>] [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  apiItemsOf,
  cacheDir,
  findRawDataFile,
  parseArgs,
  parseCsv,
  readJson,
  readTextAuto,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);

const airCache = path.join(cache, 'raw', 'api', 'air');
const domDir = path.join(airCache, 'tago-domestic');
const domSchedDir = path.join(domDir, 'schedules');
const iiacDir = path.join(airCache, 'iiac');
const outFile = path.join(REPO_ROOT, 'countries', 'kr', 'air', 'schedules.json');

// 1. 공항 참조 테이블 (한국 15개 공항 + 전 세계 공항)
const krAirports = readJson(path.join(REPO_ROOT, 'countries', 'kr', 'air', 'airports.json'))?.airports ?? [];
const globalAirports = readJson(path.join(REPO_ROOT, 'global', 'airports.json'))?.airports ?? [];

const krIataSet = new Set(krAirports.map((a) => a.iata));
const iataByIcao = new Map();
for (const a of globalAirports) {
  if (a.icao && a.iata) iataByIcao.set(a.icao.toUpperCase(), a.iata.toUpperCase());
}
for (const a of krAirports) {
  if (a.icao && a.iata) iataByIcao.set(a.icao.toUpperCase(), a.iata.toUpperCase());
}
const globalIataSet = new Set([...globalAirports.map((a) => a.iata), ...krIataSet]);

function toIata(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  if (c.startsWith('NAA') && c.length === 7) return iataByIcao.get(c.slice(3)) ?? null;
  if (c.length === 4 && iataByIcao.has(c)) return iataByIcao.get(c);
  if (/^[A-Z]{3}$/.test(c)) return c;
  return null;
}

// 2. 항공사 명칭 정규화
const DOMESTIC_AIRLINE_NORM = {
  '아시아나 항공': '아시아나항공',
  '에어 부산': '에어부산',
  '에어 서울': '에어서울',
  '제주 항공': '제주항공',
  '티웨이 항공': '티웨이항공',
  '에어로 K': '에어로케이',
};

/** KAC CSV 3자리 ICAO 항공사 코드 → 한글 항공사명 */
const KAC_ICAO_TO_KO = {
  AAR: '아시아나항공',
  ABL: '에어부산',
  ANA: '전일본공수',
  APJ: '피치항공',
  APZ: '에어프레미아',
  ASV: '에어서울',
  CAL: '중화항공',
  CBJ: '베이징캐피탈항공',
  CCA: '중국국제항공',
  CDC: '룽에어',
  CES: '중국동방항공',
  CHB: '서부항공',
  CQH: '춘추항공',
  CSC: '사천항공',
  CSH: '상하이항공',
  CSN: '중국남방항공',
  CSZ: '심천항공',
  CUA: '중국연합항공',
  DKH: '길상항공',
  EOK: '에어로케이',
  ESR: '이스타항공',
  EVA: '에바항공',
  HKE: '홍콩익스프레스',
  HVN: '베트남항공',
  JAL: '일본항공',
  JJA: '제주항공',
  JNA: '진에어',
  KAL: '대한항공',
  MAS: '말레이시아항공',
  MML: '훈누에어',
  PAL: '필리핀항공',
  PTA: '파라타항공',
  QDA: '청도항공',
  QNT: '카놋샤크',
  RLH: '루이리항공',
  SIA: '싱가포르항공',
  SJX: '스타럭스항공',
  TGW: '스쿠트항공',
  TTW: '타이거에어 타이완',
  TWB: '티웨이항공',
  VJC: '비엣젯항공',
  XAX: '에어아시아엑스',
  XUM: '섬에어',
};

const normAirline = (s) => {
  const t = String(s || '').trim().replace(/\s+/g, ' ');
  return DOMESTIC_AIRLINE_NORM[t] ?? t;
};

const isoDate = (s) => {
  const t = String(s || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};

const hhmmFromCompact = (s) => {
  const t = String(s || '').trim();
  if (/^\d{2}:\d{2}$/.test(t)) return t;
  if (/^\d{4}$/.test(t)) return `${t.slice(0, 2)}:${t.slice(2, 4)}`;
  if (/^\d{12,14}$/.test(t)) return `${t.slice(8, 10)}:${t.slice(10, 12)}`;
  return '';
};

const parseTagoDateTimeMs = (s) => {
  const t = String(s || '').trim();
  if (!/^\d{12,14}$/.test(t)) return null;
  const y = Number(t.slice(0, 4));
  const mo = Number(t.slice(4, 6)) - 1;
  const d = Number(t.slice(6, 8));
  const h = Number(t.slice(8, 10));
  const mi = Number(t.slice(10, 12));
  return Date.UTC(y, mo, d, h, mi);
};

const normTerminal = (v) => {
  const t = String(v || '').trim().toUpperCase();
  if (!t) return '';
  if (t === 'P01' || t === 'T1') return 'T1';
  if (t === 'P02' || t === 'C') return 'C';
  if (t === 'P03' || t === 'T2') return 'T2';
  return t;
};

const KO_DAY_MAP = { 월: '1', 화: '2', 수: '3', 목: '4', 금: '5', 토: '6', 일: '7' };
const parseKoDays = (s) => {
  const digits = new Set();
  for (const ch of String(s || '')) {
    if (KO_DAY_MAP[ch]) digits.add(KO_DAY_MAP[ch]);
  }
  return [...digits].sort().join('');
};

const mergeDays = (a, b) => [...new Set([...String(a || ''), ...String(b || '')])].sort().join('');

// ───────────────────────── 1. TAGO 국내선 ─────────────────────────
const fetchMeta = readJson(path.join(airCache, 'fetch-meta.json'), {});
const sampleWd = String(fetchMeta?.sampleDates?.wd || '20261223');
const sampleWe = String(fetchMeta?.sampleDates?.we || '20261226');

const domFlightMap = new Map(); // key -> { no, airline, from, to, dep, arr, wd, we, durations, fares }
let domRawCount = 0;

if (fs.existsSync(domSchedDir)) {
  for (const file of fs.readdirSync(domSchedDir).filter((f) => f.endsWith('.json')).sort()) {
    const m = file.match(/^(\d{8})_(NAA[A-Z0-9]{4})_(NAA[A-Z0-9]{4})(?:_p\d+)?\.json$/);
    if (!m) continue;
    const [, dayStr, depId, arrId] = m;
    const from = toIata(depId);
    const to = toIata(arrId);
    if (!from || !to) continue;
    const isWd = dayStr === sampleWd;
    const isWe = dayStr === sampleWe;
    const items = apiItemsOf(readJson(path.join(domSchedDir, file)));
    for (const it of items) {
      domRawCount++;
      const no = String(it.vihicleId ?? it.vehicleId ?? '').trim();
      const airline = normAirline(it.airlineNm);
      const dep = hhmmFromCompact(it.depPlandTime);
      const arr = hhmmFromCompact(it.arrPlandTime);
      if (!no || !dep || !arr) continue;

      const depMs = parseTagoDateTimeMs(it.depPlandTime);
      const arrMs = parseTagoDateTimeMs(it.arrPlandTime);
      const dur = depMs !== null && arrMs !== null && arrMs > depMs ? Math.round((arrMs - depMs) / 60000) : null;
      const econ = Number(it.economyCharge) || 0;

      const key = `${no}|${airline}|${from}|${to}|${dep}|${arr}`;
      let rec = domFlightMap.get(key);
      if (!rec) {
        rec = { no, airline, from, to, dep, arr, wd: false, we: false, durations: [], fares: [] };
        domFlightMap.set(key, rec);
      }
      if (isWd) rec.wd = true;
      if (isWe) rec.we = true;
      if (dur && dur > 10 && dur < 300) rec.durations.push(dur);
      if (econ > 0) rec.fares.push(econ);
    }
  }
}

const domFlights = [];
const domRouteStats = new Map(); // from|to -> { durations, fares }
for (const r of domFlightMap.values()) {
  const days = r.wd && r.we ? 'DAILY' : r.wd ? 'WD' : 'WE';
  const validFrom = r.wd ? isoDate(sampleWd) : isoDate(sampleWe);
  const validTo = r.we ? isoDate(sampleWe) : isoDate(sampleWd);
  domFlights.push({
    no: r.no,
    airline: r.airline,
    from: r.from,
    to: r.to,
    dep: r.dep,
    arr: r.arr,
    days,
    validFrom,
    validTo,
    terminal: '',
    scope: 'domestic',
    master: '',
    source: 'tago-domestic-air',
  });
  const rk = `${r.from}|${r.to}`;
  if (!domRouteStats.has(rk)) domRouteStats.set(rk, { durations: [], fares: [] });
  const st = domRouteStats.get(rk);
  st.durations.push(...r.durations);
  st.fares.push(...r.fares);
}

console.log(`TAGO 국내선: 원본 ${domRawCount.toLocaleString()}건 → 중복제거 ${domFlights.length.toLocaleString()}편`);

// ───────────────────────── 2. IIAC 인천국제공항 정기편 ─────────────────────────
const iiacMerged = new Map(); // (no|airline|from|to|dep|arr|days|terminal|master) -> rec
const iiacSeasons = new Set();
let iiacRawCount = 0;
let iiacSkipped = 0;
const iiacUnknownIata = new Set();

const DAY_KEYS = [
  ['monday', '1'],
  ['tuesday', '2'],
  ['wednesday', '3'],
  ['thursday', '4'],
  ['friday', '5'],
  ['saturday', '6'],
  ['sunday', '7'],
];

if (fs.existsSync(iiacDir)) {
  for (const file of fs.readdirSync(iiacDir).filter((f) => /^(dep|arr)-p\d+\.json$/.test(f)).sort()) {
    const isDep = file.startsWith('dep-');
    const items = apiItemsOf(readJson(path.join(iiacDir, file)));
    for (const it of items) {
      iiacRawCount++;
      const no = String(it.flightid || '').trim().toUpperCase();
      const airline = normAirline(it.airline);
      const other = toIata(it.airportcode);
      const time = hhmmFromCompact(it.st);
      if (!no || !other || !time) { iiacSkipped++; continue; }
      if (!globalIataSet.has(other)) iiacUnknownIata.add(other);

      let days = '';
      for (const [k, d] of DAY_KEYS) {
        if (String(it[k] || '').trim().toUpperCase() === 'Y') days += d;
      }
      if (!days) { iiacSkipped++; continue; }

      const from = isDep ? 'ICN' : other;
      const to = isDep ? other : 'ICN';
      const dep = isDep ? time : '';
      const arr = isDep ? '' : time;
      const validFrom = isoDate(it.firstdate);
      const validTo = isoDate(it.lastdate);
      const terminal = normTerminal(it.terminalid || it.terminal || '');
      const rawMaster = String(it.masterflightid || '').trim().toUpperCase();
      const master = rawMaster && rawMaster !== no ? rawMaster : '';
      if (it.season) iiacSeasons.add(String(it.season).trim());

      const key = `${no}|${airline}|${from}|${to}|${dep}|${arr}|${days}|${terminal}|${master}`;
      const prev = iiacMerged.get(key);
      if (!prev) {
        iiacMerged.set(key, {
          no, airline, from, to, dep, arr, days, validFrom, validTo, terminal,
          scope: 'international', master, source: 'iiac-schedule',
        });
      } else {
        if (validFrom && (!prev.validFrom || validFrom < prev.validFrom)) prev.validFrom = validFrom;
        if (validTo && (!prev.validTo || validTo > prev.validTo)) prev.validTo = validTo;
      }
    }
  }
}

const iiacFlights = [...iiacMerged.values()];
console.log(`IIAC 인천국제선: 원본 ${iiacRawCount.toLocaleString()}건 → 병합 ${iiacFlights.length.toLocaleString()}편 (제외 ${iiacSkipped}건, 시즌 ${[...iiacSeasons].join(',')})`);

// ───────────────────────── 3. KAC 지방공항 국제선 CSV ─────────────────────────
const kacFile = findRawDataFile(cache, /국제선.*스케줄.*\.csv$/i, args.kac);
const kacDateMatch = path.basename(kacFile).match(/(20\d{2})(\d{2})(\d{2})/);
const kacDataDate = kacDateMatch ? `${kacDateMatch[1]}-${kacDateMatch[2]}-${kacDateMatch[3]}` : today();

const kacRows = parseCsv(readTextAuto(kacFile));
const kacMerged = new Map(); // (no|airline|from|to|dep|arr) -> rec (병합: 요일 합집합 + 기간 span)
let kacSkippedNonKr = 0;
let kacSkippedInvalid = 0;
let kacMinDate = '';
let kacMaxDate = '';
const kacUnknownIata = new Set();
const kacUnmappedAirlines = new Set();

for (const r of kacRows) {
  const rawAl = String(r['항공사'] || '').trim().toUpperCase();
  const no = String(r['운항편명'] || '').trim().toUpperCase();
  const from = toIata(r['출발공항']);
  const to = toIata(r['도착공항']);
  const dep = hhmmFromCompact(r['출발시간']);
  const arr = hhmmFromCompact(r['도착시간']);
  const days = parseKoDays(r['운항요일']);
  const validFrom = isoDate(r['시작일자']);
  const validTo = isoDate(r['종료일자']);

  if (!no || !from || !to || !dep || !arr || !days) { kacSkippedInvalid++; continue; }
  // 한국 공항 발/착 노선만 유지 (제5자유 이원구간 예: KIX->GUM 제외)
  if (!krIataSet.has(from) && !krIataSet.has(to)) { kacSkippedNonKr++; continue; }
  if (!globalIataSet.has(from)) kacUnknownIata.add(from);
  if (!globalIataSet.has(to)) kacUnknownIata.add(to);

  const airline = KAC_ICAO_TO_KO[rawAl] ?? rawAl;
  if (!KAC_ICAO_TO_KO[rawAl] && rawAl) kacUnmappedAirlines.add(rawAl);

  if (validFrom && (!kacMinDate || validFrom < kacMinDate)) kacMinDate = validFrom;
  if (validTo && (!kacMaxDate || validTo > kacMaxDate)) kacMaxDate = validTo;

  const key = `${no}|${airline}|${from}|${to}|${dep}|${arr}`;
  const prev = kacMerged.get(key);
  if (!prev) {
    kacMerged.set(key, {
      no, airline, from, to, dep, arr, days, validFrom, validTo,
      terminal: '', scope: 'international', master: '', source: 'kac-schedule',
    });
  } else {
    prev.days = mergeDays(prev.days, days);
    if (validFrom && (!prev.validFrom || validFrom < prev.validFrom)) prev.validFrom = validFrom;
    if (validTo && (!prev.validTo || validTo > prev.validTo)) prev.validTo = validTo;
  }
}

const kacFlights = [...kacMerged.values()];
console.log(
  `KAC 지방국제선(${path.basename(kacFile)}): 원본 ${kacRows.length.toLocaleString()}행 → 병합 ${kacFlights.length.toLocaleString()}편`
  + ` (비한국구간 제외 ${kacSkippedNonKr}건, 무효 ${kacSkippedInvalid}건, 기간 ${kacMinDate}~${kacMaxDate})`,
);
if (kacUnmappedAirlines.size) console.log(`   미매핑 KAC 항공사 ICAO: ${[...kacUnmappedAirlines].join(', ')}`);
if (kacUnknownIata.size || iiacUnknownIata.size) {
  console.log(`   global/airports.json 미등록 IATA: ${[...new Set([...iiacUnknownIata, ...kacUnknownIata])].join(', ')}`);
}

// ───────────────────────── 4. 통합 · 노선 집계 · 출력 ─────────────────────────
const allFlights = [...domFlights, ...iiacFlights, ...kacFlights];
allFlights.sort((a, b) =>
  a.scope.localeCompare(b.scope)
  || a.from.localeCompare(b.from)
  || a.to.localeCompare(b.to)
  || (a.dep || a.arr).localeCompare(b.dep || b.arr)
  || a.no.localeCompare(b.no),
);

const routeMap = new Map(); // from|to|scope
for (const f of allFlights) {
  const rk = `${f.from}|${f.to}|${f.scope}`;
  let rt = routeMap.get(rk);
  if (!rt) {
    rt = {
      from: f.from,
      to: f.to,
      scope: f.scope,
      airlines: new Set(),
      sources: new Set(),
      domWeekly: 0,
      intlFlightDays: new Map(), // flightNo -> Set(1..7)
    };
    routeMap.set(rk, rt);
  }
  if (f.airline) rt.airlines.add(f.airline);
  rt.sources.add(f.source);
  if (f.scope === 'domestic') {
    rt.domWeekly += f.days === 'DAILY' ? 7 : f.days === 'WD' ? 5 : 2;
  } else {
    let dset = rt.intlFlightDays.get(f.no);
    if (!dset) {
      dset = new Set();
      rt.intlFlightDays.set(f.no, dset);
    }
    for (const ch of f.days) dset.add(ch);
  }
}

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

const routes = [...routeMap.values()]
  .map((rt) => {
    let weeklyCount = rt.domWeekly;
    if (rt.scope !== 'domestic') {
      weeklyCount = 0;
      for (const dset of rt.intlFlightDays.values()) weeklyCount += dset.size;
    }
    const out = {
      from: rt.from,
      to: rt.to,
      scope: rt.scope,
      airlines: [...rt.airlines].sort((a, b) => a.localeCompare(b, 'ko')),
      weeklyCount,
    };
    if (rt.scope === 'domestic') {
      const st = domRouteStats.get(`${rt.from}|${rt.to}`);
      const dur = st ? median(st.durations) : null;
      const fare = st && st.fares.length ? Math.min(...st.fares) : null;
      if (dur !== null) out.durationMin = dur;
      if (fare !== null) out.minFare = fare;
    }
    out.source = [...rt.sources].sort().join(',');
    return out;
  })
  .sort((a, b) =>
    a.scope.localeCompare(b.scope)
    || a.from.localeCompare(b.from)
    || a.to.localeCompare(b.to),
  );

const flightFields = [
  'no', 'airline', 'from', 'to', 'dep', 'arr', 'days', 'validFrom', 'validTo', 'terminal', 'scope', 'master',
];
const flights = allFlights.map((f) => {
  const row = [f.no, f.airline, f.from, f.to, f.dep, f.arr, f.days, f.validFrom, f.validTo, f.terminal, f.scope];
  if (f.master) row.push(f.master);
  return row;
});

const payload = {
  v: 1,
  builtAt: today(),
  sources: {
    domestic: { id: 'tago-domestic-air', sampleDates: { wd: sampleWd, we: sampleWe } },
    iiac: { id: 'iiac-schedule', seasons: [...iiacSeasons].sort() },
    kac: { id: 'kac-schedule', dataDate: kacDataDate, validRange: [kacMinDate, kacMaxDate] },
  },
  routeCount: routes.length,
  flightCount: flights.length,
  routes,
  flightFields,
  flights,
};

const bytes = writeJson(outFile, payload, false);
const gz = zlib.gzipSync(fs.readFileSync(outFile)).length;

const domRouteCount = routes.filter((r) => r.scope === 'domestic').length;
const intlRouteCount = routes.filter((r) => r.scope === 'international').length;
console.log(
  `완료: ${path.relative(REPO_ROOT, outFile)} — 노선 ${routes.length}개(국내 ${domRouteCount}, 국제 ${intlRouteCount}), `
  + `항공편 ${flights.length.toLocaleString()}편 | ${(bytes / 1024).toFixed(1)}KB (gzip ${(gz / 1024).toFixed(1)}KB)`,
);
