/**
 * 행정안전부 전국주차장정보표준데이터 CSV → 17개 시도별 분할 JSON 빌드.
 *
 * 원본: <캐시>/raw/data-go-kr/전국주차장정보표준데이터*.csv (약 1.97만 건)
 * 시도 코드: geo 저장소(kr/provinces.json) · plans(regionCode)와 동일한 통계청 2자리 시도코드(11, 21~26, 29, 31~39).
 *   ※ 2026-07 행정통합 표기(「전남광주통합특별시」)는 구·시·군 및 제공기관명으로 광주(24) / 전남(36)으로 정밀 분리한다.
 *
 * 결과 (countries/kr/parking/):
 *   - index.json     : 17개 시도 목록 · 공영/민영/유료 건수 · bbox · 파일 경로
 *   - <시도코드>.json : 시도별 주차장 목록 (공영/민영 · 노상/노외/부설 구분 + 운영시간 + 주차요금 체계)
 *
 * 쓰는 법: node tools/build-kr-parking.mjs [--src <csv>] [--cache <폴더>]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  cacheDir,
  findRawDataFile,
  parseArgs,
  parseCsv,
  readTextAuto,
  roundTo,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const srcFile = findRawDataFile(cache, /전국주차장정보표준데이터.*\.csv$/i, args.src);
const outDir = path.join(REPO_ROOT, 'countries', 'kr', 'parking');

/** geo/kr/provinces.json과 동일한 17개 시도 메타 */
const PROVINCES = [
  { code: '11', name: '서울특별시', shortName: '서울' },
  { code: '21', name: '부산광역시', shortName: '부산' },
  { code: '22', name: '대구광역시', shortName: '대구' },
  { code: '23', name: '인천광역시', shortName: '인천' },
  { code: '24', name: '광주광역시', shortName: '광주' },
  { code: '25', name: '대전광역시', shortName: '대전' },
  { code: '26', name: '울산광역시', shortName: '울산' },
  { code: '29', name: '세종특별자치시', shortName: '세종' },
  { code: '31', name: '경기도', shortName: '경기' },
  { code: '32', name: '강원특별자치도', shortName: '강원' },
  { code: '33', name: '충청북도', shortName: '충북' },
  { code: '34', name: '충청남도', shortName: '충남' },
  { code: '35', name: '전북특별자치도', shortName: '전북' },
  { code: '36', name: '전라남도', shortName: '전남' },
  { code: '37', name: '경상북도', shortName: '경북' },
  { code: '38', name: '경상남도', shortName: '경남' },
  { code: '39', name: '제주특별자치도', shortName: '제주' },
];
const PROV_BY_CODE = new Map(PROVINCES.map((p) => [p.code, p]));
const GWANGJU_GU = /^(동구|서구|남구|북구|광산구)$/;

function detectSidoFromText(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (/^서울/.test(s)) return '11';
  if (/^부산/.test(s)) return '21';
  if (/^대구/.test(s)) return '22';
  if (/^인천/.test(s)) return '23';
  if (/^광주(광역|시|\s|$)/.test(s)) return '24';
  if (/^대전/.test(s)) return '25';
  if (/^울산/.test(s)) return '26';
  if (/^세종/.test(s)) return '29';
  if (/^경기/.test(s)) return '31';
  if (/^강원/.test(s)) return '32';
  if (/^충청북|^충북/.test(s)) return '33';
  if (/^충청남|^충남/.test(s)) return '34';
  if (/^전북|^전라북|^전븍/.test(s)) return '35';
  if (/^전라남|^전남(?!광주)/.test(s)) return '36';
  if (/^경상북|^경북/.test(s)) return '37';
  if (/^경상남|^경남/.test(s)) return '38';
  if (/^제주/.test(s)) return '39';
  if (/^전남광주통합/.test(s)) {
    const tok2 = s.split(/\s+/)[1] ?? '';
    return GWANGJU_GU.test(tok2) ? '24' : '36';
  }
  return null;
}

function resolveSido(r) {
  const road = (r['소재지도로명주소'] ?? '').trim();
  const jibun = (r['소재지지번주소'] ?? '').trim();
  const provOrg = (r['제공기관명'] ?? '').trim();
  const mgmtOrg = (r['관리기관명'] ?? '').trim();

  // 1) 도로명 · 지번 주소 우선
  let code = detectSidoFromText(road) ?? detectSidoFromText(jibun);
  if (code) return code;
  // 2) 제공기관명 · 관리기관명
  code = detectSidoFromText(provOrg) ?? detectSidoFromText(mgmtOrg);
  if (code) return code;
  // 3) 제공기관명/주소 내부 키워드 검색 (예: "광주광역시 광산구", "전라남도 여수시", "부산시설공단")
  const blob = `${road} ${jibun} ${provOrg} ${mgmtOrg}`;
  const pairs = [
    [/서울/, '11'], [/부산/, '21'], [/대구/, '22'], [/인천/, '23'],
    [/광주(광역시|도시|동구|서구|남구|북구|광산구)/, '24'], [/대전/, '25'], [/울산/, '26'], [/세종/, '29'],
    [/경기|수원|성남|고양|용인|부천|안산|안양|남양주|화성|평택|의정부|시흥|파주|김포|광명|군포|오산|이천|안성|의왕|하남|여주|양평|동두천|과천|구리|포천|양주|가평|연천/, '31'],
    [/강원|춘천|원주|강릉|동해|태백|속초|삼척|홍천|횡성|영월|평창|정선|철원|화천|양구|인제|고성군|양양/, '32'],
    [/충북|충청북|청주|충주|제천|보은|옥천|영동|증평|진천|괴산|음성|단양/, '33'],
    [/충남|충청남|천안|공주|보령|아산|서산|논산|계룡|당진|금산|부여|서천|청양|홍성|예산|태안/, '34'],
    [/전북|전라북|전주|군산|익산|정읍|남원|김제|완주|진안|무주|장수|임실|순창|고창|부안/, '35'],
    [/전남|전라남|목포|여수|순천|나주|광양|담양|곡성|구례|고흥|보성|화순|장흥|강진|해남|영암|무안|함평|영광|장성|완도|진도|신안/, '36'],
    [/경북|경상북|포항|경주|김천|안동|구미|영주|영천|상주|문경|경산|의성|청송|영양|영덕|청도|고령|성주|칠곡|예천|봉화|울진|울릉/, '37'],
    [/경남|경상남|창원|진주|통영|사천|김해|밀양|거제|양산|의령|함안|창녕|남해|하동|산청|함양|거창|합천/, '38'],
    [/제주|서귀포/, '39'],
  ];
  for (const [re, c] of pairs) if (re.test(blob)) return c;
  return null;
}

const cleanStr = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const parseIntOrNull = (s) => {
  const t = String(s ?? '').replace(/,/g, '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};
const parseNumOrNull = (s) => {
  const t = String(s ?? '').replace(/,/g, '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? roundTo(n, 2) : null;
};

function normTimePair(start, end) {
  const a = cleanStr(start);
  const b = cleanStr(end);
  if (!a || !b) return null;
  if (a === '00:00' && b === '00:00') return null;
  return [a, b];
}

function mapDiv(s) {
  const t = cleanStr(s);
  if (t.includes('민영')) return 'private';
  return 'public';
}

function mapType(s) {
  const t = cleanStr(s);
  if (t.includes('노상')) return 'onstreet';
  if (t.includes('부설')) return 'attached';
  return 'offstreet';
}

function mapFee(s) {
  const t = cleanStr(s);
  if (t.includes('혼합') || (t.includes('유료') && t.includes('무료'))) return 'mixed';
  if (t.includes('유료')) return 'paid';
  return 'free';
}

const isValidKoreaCoord = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && lat >= 32.8 && lat <= 38.9 && lng >= 124.2 && lng <= 132.1;

console.log(`읽는 중: ${path.basename(srcFile)}`);
const rows = parseCsv(readTextAuto(srcFile));
console.log(`원본 행: ${rows.length.toLocaleString()}건`);

const buckets = new Map(
  PROVINCES.map((p) => [
    p.code,
    {
      ...p,
      lots: [],
      seen: new Set(),
      publicCount: 0,
      privateCount: 0,
      freeCount: 0,
      paidCount: 0,
      mixedCount: 0,
      withCoord: 0,
      minLng: Infinity,
      minLat: Infinity,
      maxLng: -Infinity,
      maxLat: -Infinity,
    },
  ]),
);

let maxDataDate = '';
let unresolvedSido = 0;
let dupSkipped = 0;

for (const r of rows) {
  const id = cleanStr(r['주차장관리번호']);
  const name = cleanStr(r['주차장명']);
  if (!name) continue;

  const sido = resolveSido(r);
  if (!sido || !buckets.has(sido)) {
    unresolvedSido++;
    continue;
  }
  const b = buckets.get(sido);
  const addrKey = cleanStr(r['소재지도로명주소'] || r['소재지지번주소']);
  // 일부 지자체가 서로 다른 주차장에 같은 관리번호를 부여하는 경우가 있어 관리번호+이름+주소 복합 키로 진짜 중복만 거른다
  const key = `${id}|${name}|${addrKey}`;
  if (b.seen.has(key)) { dupSkipped++; continue; }
  b.seen.add(key);

  const div = mapDiv(r['주차장구분']);
  const type = mapType(r['주차장유형']);
  const fee = mapFee(r['요금정보']);
  const roadAddr = cleanStr(r['소재지도로명주소']);
  const jibunAddr = cleanStr(r['소재지지번주소']);
  const addr = roadAddr || jibunAddr;
  const spots = parseIntOrNull(r['주차구획수']);
  const days = cleanStr(r['운영요일']);
  const wd = normTimePair(r['평일운영시작시각'], r['평일운영종료시각']);
  const sat = normTimePair(r['토요일운영시작시각'], r['토요일운영종료시각']);
  const hol = normTimePair(r['공휴일운영시작시각'], r['공휴일운영종료시각']);
  const hours = {};
  if (wd) hours.wd = wd;
  if (sat) hours.sat = sat;
  if (hol) hours.hol = hol;

  const baseMin = parseIntOrNull(r['주차기본시간']);
  const baseWon = parseIntOrNull(r['주차기본요금']);
  const addMin = parseIntOrNull(r['추가단위시간']);
  const addWon = parseIntOrNull(r['추가단위요금']);
  const dayHours = parseNumOrNull(r['1일주차권요금적용시간']);
  const dayWon = parseIntOrNull(r['1일주차권요금']);
  const monthWon = parseIntOrNull(r['월정기권요금']);

  const rate = {};
  if (baseMin !== null && baseMin > 0) rate.baseMin = baseMin;
  if (baseWon !== null && (fee !== 'free' || baseWon > 0)) rate.baseWon = baseWon;
  if (addMin !== null && addMin > 0) rate.addMin = addMin;
  if (addWon !== null && (fee !== 'free' || addWon > 0)) rate.addWon = addWon;
  if (dayHours !== null && dayHours > 0) rate.dayHours = dayHours;
  if (dayWon !== null && dayWon > 0) rate.dayWon = dayWon;
  if (monthWon !== null && monthWon > 0) rate.monthWon = monthWon;

  const pay = cleanStr(r['결제방법']);
  const note = cleanStr(r['특기사항']);
  const org = cleanStr(r['관리기관명'] || r['제공기관명']);
  const phone = cleanStr(r['전화번호']);
  const disabled = /^y$/i.test(cleanStr(r['장애인전용주차구역보유여부']));
  const dDate = cleanStr(r['데이터기준일자']);
  if (dDate && dDate > maxDataDate) maxDataDate = dDate;

  const rawLat = Number(r['위도']);
  const rawLng = Number(r['경도']);
  const hasCoord = isValidKoreaCoord(rawLat, rawLng);
  const lat = hasCoord ? roundTo(rawLat, 5) : null;
  const lng = hasCoord ? roundTo(rawLng, 5) : null;

  if (hasCoord) {
    b.withCoord++;
    if (lng < b.minLng) b.minLng = lng;
    if (lat < b.minLat) b.minLat = lat;
    if (lng > b.maxLng) b.maxLng = lng;
    if (lat > b.maxLat) b.maxLat = lat;
  }

  if (div === 'public') b.publicCount++;
  else b.privateCount++;
  if (fee === 'free') b.freeCount++;
  else if (fee === 'paid') b.paidCount++;
  else b.mixedCount++;

  const item = {
    ...(id ? { id } : {}),
    name,
    div,
    type,
    fee,
    lat,
    lng,
    ...(addr ? { addr } : {}),
    ...(spots !== null ? { spots } : {}),
    ...(days ? { days } : {}),
    ...(Object.keys(hours).length ? { hours } : {}),
    ...(fee !== 'free' && Object.keys(rate).length ? { rate } : {}),
    ...(pay ? { pay } : {}),
    ...(note ? { note } : {}),
    ...(disabled ? { disabled: true } : {}),
    ...(phone ? { phone } : {}),
    ...(org ? { org } : {}),
  };
  b.lots.push(item);
}

// 기존 파일 정리
if (fs.existsSync(outDir)) {
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith('.json')) fs.rmSync(path.join(outDir, f));
  }
}
fs.mkdirSync(outDir, { recursive: true });

const builtAt = today();
const dataDate = /^\d{4}-\d{2}-\d{2}$/.test(maxDataDate) ? maxDataDate : builtAt;
const provincesSummary = [];
let totalCount = 0;
let totalPublic = 0;
let totalPrivate = 0;
let totalFree = 0;
let totalPaid = 0;
let totalMixed = 0;
let totalWithCoord = 0;
let totalRaw = 0;
let totalGz = 0;

for (const p of PROVINCES) {
  const b = buckets.get(p.code);
  b.lots.sort((a, z) => a.name.localeCompare(z.name, 'ko') || String(a.id ?? '').localeCompare(String(z.id ?? '')));
  const bbox = b.withCoord > 0 ? [b.minLng, b.minLat, b.maxLng, b.maxLat] : null;
  const fileName = `${p.code}.json`;
  const filePath = path.join(outDir, fileName);
  const payload = {
    v: 1,
    builtAt,
    dataDate,
    code: p.code,
    name: p.name,
    shortName: p.shortName,
    count: b.lots.length,
    stats: {
      public: b.publicCount,
      private: b.privateCount,
      free: b.freeCount,
      paid: b.paidCount,
      mixed: b.mixedCount,
      withCoord: b.withCoord,
    },
    ...(bbox ? { bbox } : {}),
    lots: b.lots,
  };
  const bytes = writeJson(filePath, payload, false);
  const gz = zlib.gzipSync(fs.readFileSync(filePath)).length;
  totalCount += b.lots.length;
  totalPublic += b.publicCount;
  totalPrivate += b.privateCount;
  totalFree += b.freeCount;
  totalPaid += b.paidCount;
  totalMixed += b.mixedCount;
  totalWithCoord += b.withCoord;
  totalRaw += bytes;
  totalGz += gz;

  provincesSummary.push({
    code: p.code,
    name: p.name,
    shortName: p.shortName,
    count: b.lots.length,
    publicCount: b.publicCount,
    privateCount: b.privateCount,
    paidCount: b.paidCount + b.mixedCount,
    ...(bbox ? { bbox } : {}),
    file: `parking/${fileName}`,
    bytes,
    gz,
  });
}

const indexPath = path.join(outDir, 'index.json');
const indexPayload = {
  v: 1,
  builtAt,
  dataDate,
  source: 'kr-parking-standard',
  divisions: { public: '공영', private: '민영' },
  types: { offstreet: '노외', onstreet: '노상', attached: '부설' },
  feeTypes: { free: '무료', paid: '유료', mixed: '혼합' },
  totalCount,
  stats: {
    public: totalPublic,
    private: totalPrivate,
    free: totalFree,
    paid: totalPaid,
    mixed: totalMixed,
    withCoord: totalWithCoord,
  },
  provinceCount: provincesSummary.length,
  provinces: provincesSummary,
};
const idxBytes = writeJson(indexPath, indexPayload, false);
const idxGz = zlib.gzipSync(fs.readFileSync(indexPath)).length;

const mb = (n) => `${(n / 1048576).toFixed(2)}MB`;
console.log(`완료: 17개 시도 · 주차장 ${totalCount.toLocaleString()}곳 (공영 ${totalPublic.toLocaleString()} · 민영 ${totalPrivate.toLocaleString()} / 무료 ${totalFree.toLocaleString()} · 유료 ${totalPaid.toLocaleString()} · 혼합 ${totalMixed.toLocaleString()})`);
console.log(`좌표 보유: ${totalWithCoord.toLocaleString()}/${totalCount.toLocaleString()} · 중복제외 ${dupSkipped} · 시도미분류 ${unresolvedSido}`);
console.log(`크기: 17개 파일 합계 ${mb(totalRaw)} (gzip ${mb(totalGz)}), index.json ${(idxBytes / 1024).toFixed(1)}KB (gzip ${(idxGz / 1024).toFixed(1)}KB)`);
for (const s of provincesSummary) {
  console.log(`  ${s.code} ${s.shortName.padEnd(2, ' ')} : ${String(s.count).padStart(5)}곳 (공영 ${String(s.publicCount).padStart(4)} · 민영 ${String(s.privateCount).padStart(3)} · 유료/혼합 ${String(s.paidCount).padStart(4)}) · gzip ${(s.gz / 1024).toFixed(1)}KB`);
}
