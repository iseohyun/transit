/**
 * OurAirports CSV(airports.csv · countries.csv)에서 전 세계 공항 목록(global/airports.json)과
 * 한국 민간·민군공용 15개 공항 상세 마스터(countries/kr/air/airports.json)를 만든다.
 *
 * 쓰는 법: node tools/build-airports.mjs [--cache <폴더>]
 * 선행: node tools/fetch-airports.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, SOURCES, cacheDir, parseArgs, parseCsv, readJson, roundTo, today, writeJson } from './lib.mjs';

const TOOL = 'tools/build-airports.mjs';
const args = parseArgs();
const cache = cacheDir(args);
const rawDir = path.join(cache, 'raw', 'ourairports');
const airportsCsv = path.join(rawDir, 'airports.csv');
const countriesCsv = path.join(rawDir, 'countries.csv');
const fetchLog = readJson(path.join(rawDir, 'fetch-log.json'), {});

if (!fs.existsSync(airportsCsv)) {
  throw new Error(`OurAirports CSV가 없습니다: ${airportsCsv}\n먼저: node tools/fetch-airports.mjs`);
}

/** 한국 15개 민간 · 민군공용 공항 상세 마스터(좌표는 OurAirports에서 결합) */
const KR_AIRPORTS_META = [
  {
    iata: 'ICN', icao: 'RKSI', name: '인천국제공항', nameEn: 'Incheon International Airport',
    city: '인천', cityEn: 'Incheon', region: '인천광역시',
    scope: ['international', 'domestic'], jointMilitary: false, operator: '인천국제공항공사',
    terminals: [
      { code: 'T1', name: '제1여객터미널', nameEn: 'Terminal 1' },
      { code: 'C', name: '탑승동', nameEn: 'Concourse' },
      { code: 'T2', name: '제2여객터미널', nameEn: 'Terminal 2' },
    ],
    railLinks: [
      { mode: 'subway', line: '공항철도', station: '인천공항1터미널', terminal: 'T1' },
      { mode: 'subway', line: '공항철도', station: '인천공항2터미널', terminal: 'T2' },
    ],
  },
  {
    iata: 'GMP', icao: 'RKSS', name: '김포국제공항', nameEn: 'Gimpo International Airport',
    city: '서울', cityEn: 'Seoul', region: '서울특별시',
    scope: ['domestic', 'international'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'D', name: '국내선청사', nameEn: 'Domestic Terminal' },
      { code: 'I', name: '국제선청사', nameEn: 'International Terminal' },
    ],
    railLinks: [
      { mode: 'subway', line: '5호선', station: '김포공항' },
      { mode: 'subway', line: '9호선', station: '김포공항' },
      { mode: 'subway', line: '공항철도', station: '김포공항' },
      { mode: 'subway', line: '김포골드라인', station: '김포공항' },
      { mode: 'subway', line: '서해선', station: '김포공항' },
    ],
  },
  {
    iata: 'CJU', icao: 'RKPC', name: '제주국제공항', nameEn: 'Jeju International Airport',
    city: '제주', cityEn: 'Jeju', region: '제주특별자치도',
    scope: ['domestic', 'international'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'PUS', icao: 'RKPK', name: '김해국제공항', nameEn: 'Gimhae International Airport',
    city: '부산', cityEn: 'Busan', region: '부산광역시',
    scope: ['domestic', 'international'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'D', name: '국내선청사', nameEn: 'Domestic Terminal' },
      { code: 'I', name: '국제선청사', nameEn: 'International Terminal' },
    ],
    railLinks: [
      { mode: 'subway', line: '부산김해경전철', station: '공항' },
    ],
  },
  {
    iata: 'CJJ', icao: 'RKTU', name: '청주국제공항', nameEn: 'Cheongju International Airport',
    city: '청주', cityEn: 'Cheongju', region: '충청북도',
    scope: ['domestic', 'international'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [
      { mode: 'rail', line: '충북선', station: '청주공항' },
    ],
  },
  {
    iata: 'TAE', icao: 'RKTN', name: '대구국제공항', nameEn: 'Daegu International Airport',
    city: '대구', cityEn: 'Daegu', region: '대구광역시',
    scope: ['domestic', 'international'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'KWJ', icao: 'RKJJ', name: '광주공항', nameEn: 'Gwangju Airport',
    city: '광주', cityEn: 'Gwangju', region: '광주광역시',
    scope: ['domestic'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [
      { mode: 'subway', line: '광주 1호선', station: '공항' },
    ],
  },
  {
    iata: 'MWX', icao: 'RKJB', name: '무안국제공항', nameEn: 'Muan International Airport',
    city: '무안', cityEn: 'Muan', region: '전라남도',
    scope: ['international', 'domestic'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'RSU', icao: 'RKJY', name: '여수공항', nameEn: 'Yeosu Airport',
    city: '여수', cityEn: 'Yeosu', region: '전라남도',
    scope: ['domestic'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'USN', icao: 'RKPU', name: '울산공항', nameEn: 'Ulsan Airport',
    city: '울산', cityEn: 'Ulsan', region: '울산광역시',
    scope: ['domestic'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'KPO', icao: 'RKTH', name: '포항경주공항', nameEn: 'Pohang Gyeongju Airport',
    city: '포항', cityEn: 'Pohang', region: '경상북도',
    scope: ['domestic'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'HIN', icao: 'RKPS', name: '사천공항', nameEn: 'Sacheon Airport',
    city: '사천', cityEn: 'Sacheon', region: '경상남도',
    scope: ['domestic'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'WJU', icao: 'RKNW', name: '원주공항', nameEn: 'Wonju Airport',
    city: '원주', cityEn: 'Wonju', region: '강원특별자치도',
    scope: ['domestic'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'YNY', icao: 'RKNY', name: '양양국제공항', nameEn: 'Yangyang International Airport',
    city: '양양', cityEn: 'Yangyang', region: '강원특별자치도',
    scope: ['international', 'domestic'], jointMilitary: false, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
  {
    iata: 'KUV', icao: 'RKJK', name: '군산공항', nameEn: 'Gunsan Airport',
    city: '군산', cityEn: 'Gunsan', region: '전북특별자치도',
    scope: ['domestic'], jointMilitary: true, operator: '한국공항공사',
    terminals: [
      { code: 'M', name: '여객터미널', nameEn: 'Passenger Terminal' },
    ],
    railLinks: [],
  },
];

const KR_BY_IATA = new Map(KR_AIRPORTS_META.map((a) => [a.iata, a]));

/** 주요 한국 · 일본 · 글로벌 허브 공항 한국어 이름 */
const AIRPORT_NAME_KO = {
  // 대한민국
  ...Object.fromEntries(KR_AIRPORTS_META.map((a) => [a.iata, a.name])),
  // 일본 주요 공항
  NRT: '도쿄 나리타 국제공항', HND: '도쿄 하네다 국제공항', KIX: '오사카 간사이 국제공항',
  ITM: '오사카 이타미 공항', UKB: '고베 공항', FUK: '후쿠오카 공항',
  CTS: '삿포로 신치토세 공항', OKA: '오키나와 나하 공항', NGO: '나고야 주부 센트레아 국제공항',
  KOJ: '가고시마 공항', KMI: '미야자키 공항', HIJ: '히로시마 공항',
  TAK: '다카마쓰 공항', SDJ: '센다이 공항', OKJ: '오카야마 공항',
  KMJ: '구마모토 공항', OIT: '오이타 공항', NGS: '나가사키 공항',
  MYJ: '마쓰야마 공항', KMQ: '고마쓰 공항', TOY: '도야마 공항',
  MMY: '미야코 공항', ISG: '신이시가키 공항', HSG: '사가 공항',
  AOJ: '아오모리 공항', AXT: '아키타 공항', HKD: '하코다테 공항',
  AKJ: '아사히카와 공항', OBO: '오비히로 공항', KUH: '구시로 공항',
  KKJ: '기타큐슈 공항', UBJ: '야마구치 우베 공항', KCZ: '고치 공항',
  TKS: '도쿠시마 공항', FSZ: '시즈오카 공항', YGJ: '요나고 공항',
  KIJ: '니가타 공항', IZO: '이즈모 공항', SHM: '난키 시라하마 공항',
  // 중화권
  TPE: '타이베이 타오위안 국제공항', TSA: '타이베이 숭산 공항', KHH: '가오슝 국제공항',
  RMQ: '타이중 국제공항', HKG: '홍콩 국제공항', MFM: '마카오 국제공항',
  PVG: '상하이 푸둥 국제공항', SHA: '상하이 훙차오 국제공항', PEK: '베이징 수도 국제공항',
  PKX: '베이징 다싱 국제공항', CAN: '광저우 바이윈 국제공항', SZX: '선전 바오안 국제공항',
  TAO: '칭다오 자오둥 국제공항', DLC: '다롄 저우수이쯔 국제공항', SHE: '선양 타오셴 국제공항',
  HGH: '항저우 샤오산 국제공항', NKG: '난징 루커우 국제공항', XIY: '시안 셴양 국제공항',
  CTU: '청두 솽류 국제공항', TFU: '청두 톈푸 국제공항', CKG: '충칭 장베이 국제공항',
  XMN: '샤먼 가오치 국제공항', KMG: '쿤밍 창수이 국제공항', WUH: '우한 톈허 국제공항',
  CSX: '창사 황화 국제공항', HRB: '하얼빈 타이핑 국제공항', YNT: '옌타이 펑라이 국제공항',
  // 동남아 · 남아시아 · 중앙아시아
  BKK: '방콕 수완나품 국제공항', DMK: '방콕 돈므앙 국제공항', HKT: '푸껫 국제공항',
  CNX: '치앙마이 국제공항', USM: '코사무이 공항', KBV: '끄라비 국제공항',
  SIN: '싱가포르 창이 국제공항', KUL: '쿠알라룸푸르 국제공항', PEN: '페낭 국제공항',
  BKI: '코타키나발루 국제공항', LGK: '랑카위 국제공항',
  HAN: '하노이 노이바이 국제공항', SGN: '호찌민 탄손누트 국제공항', DAD: '다낭 국제공항',
  CXR: '나트랑 깜라인 국제공항', PQC: '푸꾸옥 국제공항', HPH: '하이퐁 깟비 국제공항',
  DLI: '달랏 리엔크엉 국제공항',
  MNL: '마닐라 니노이 아키노 국제공항', CEB: '세부 막탄 국제공항', KLO: '칼리보 국제공항',
  MPH: '카티클란(보라카이) 공항', CRK: '클라크 국제공항', TAG: '보홀 팡라오 국제공항',
  CGK: '자카르타 수카르노하타 국제공항', DPS: '발리 응우라라이 국제공항', SUB: '수라바야 주안다 국제공항',
  PNH: '프놈펜 국제공항', SAI: '시엠립 앙코르 국제공항', VTE: '비엔티안 왓타이 국제공항',
  RGN: '양곤 국제공항', DEL: '델리 인디라 간디 국제공항', BOM: '뭄바이 차트라파티 시바지 국제공항',
  BLR: '벵갈루루 켐페고우다 국제공항', CMB: '콜롬보 반다라나이케 국제공항', MLE: '말레 벨라나 국제공항',
  KTM: '카트만두 트리부반 국제공항', UBN: '울란바토르 칭기즈 칸 국제공항',
  ALA: '알마티 국제공항', TAS: '타슈켄트 국제공항',
  // 중동 · 튀르키예 · 아프리카
  DXB: '두바이 국제공항', AUH: '아부다비 자이드 국제공항', DOH: '도하 하마드 국제공항',
  IST: '이스탄불 공항', SAW: '이스탄불 사비하 괵첸 국제공항',
  RUH: '리야드 킹 칼리드 국제공항', JED: '제다 킹 압둘아지즈 국제공항',
  CAI: '카이로 국제공항', TLV: '텔아비브 벤구리온 국제공항',
  JNB: '요하네스버그 OR 탐보 국제공항', CPT: '케이프타운 국제공항', ADD: '아디스아바바 볼레 국제공항',
  // 유럽
  LHR: '런던 히스로 공항', LGW: '런던 개트윅 공항', STN: '런던 스탠스테드 공항',
  MAN: '맨체스터 공항', EDI: '에든버러 공항',
  CDG: '파리 샤를 드골 공항', ORY: '파리 오를리 공항', NCE: '니스 코트다쥐르 공항',
  FRA: '프랑크푸르트 공항', MUC: '뮌헨 공항', BER: '베를린 브란덴부르크 공항',
  DUS: '뒤셀도르프 공항', HAM: '함부르크 공항',
  AMS: '암스테르담 스키폴 공항', BRU: '브뤼셀 공항',
  FCO: '로마 피우미치노 공항', MXP: '밀라노 말펜사 공항', VCE: '베네치아 마르코 폴로 공항',
  NAP: '나폴리 국제공항', FLR: '피렌체 공항',
  MAD: '마드리드 바라하스 공항', BCN: '바르셀로나 엘프라트 공항', AGP: '말라가 공항', PMI: '팔마 데 마요르카 공항',
  ZRH: '취리히 공항', GVA: '제네바 공항', VIE: '빈 국제공항',
  PRG: '프라하 바츨라프 하벨 공항', WAW: '바르샤바 쇼팽 공항', BUD: '부다페스트 리스트 페렌츠 국제공항',
  ATH: '아테네 국제공항', LIS: '리스본 공항', OPO: '포르투 공항', DUB: '더블린 공항',
  CPH: '코펜하겐 공항', ARN: '스톡홀름 알란다 공항', OSL: '오슬로 가르데르모엔 공항',
  HEL: '헬싱키 반타 공항', ZAG: '자그레브 공항', DBV: '두브로브니크 공항', KEF: '레이캬비크 케플라비크 국제공항',
  // 미주 · 태평양
  JFK: '뉴욕 존 F. 케네디 국제공항', EWR: '뉴어크 리버티 국제공항', LGA: '뉴욕 라과디아 공항',
  LAX: '로스앤젤레스 국제공항', SFO: '샌프란시스코 국제공항', SEA: '시애틀 타코마 국제공항',
  ORD: '시카고 오헤어 국제공항', DFW: '댈러스 포트워스 국제공항', ATL: '애틀랜타 하츠필드 잭슨 국제공항',
  IAD: '워싱턴 덜레스 국제공항', DCA: '워싱턴 로널드 레이건 공항', BOS: '보스턴 로건 국제공항',
  MIA: '마이애미 국제공항', MCO: '올랜도 국제공항', LAS: '라스베이거스 해리 리드 국제공항',
  DEN: '덴버 국제공항', PHX: '피닉스 스카이 하버 국제공항', MSP: '미니애폴리스 세인트폴 국제공항',
  DTW: '디트로이트 메트로폴리탄 공항', SAN: '샌디에이고 국제공항', PDX: '포틀랜드 국제공항',
  HNL: '호놀룰루 대니얼 K. 이노우에 국제공항', OGG: '마우이 카훌루이 공항',
  GUM: '괌 앤토니오 B. 원 팻 국제공항', SPN: '사이판 국제공항', ANC: '앵커리지 테드 스티븐스 국제공항',
  YVR: '밴쿠버 국제공항', YYZ: '토론토 피어슨 국제공항', YUL: '몬트리올 트뤼도 국제공항', YYC: '캘거리 국제공항',
  MEX: '멕시코시티 국제공항', CUN: '칸쿤 국제공항',
  GRU: '상파울루 과룰류스 국제공항', GIG: '리우데자네이루 갈레앙 국제공항',
  EZE: '부에노스아이레스 에세이사 국제공항', SCL: '산티아고 국제공항', LIM: '리마 호르헤 차베스 국제공항', BOG: '보고타 엘도라도 국제공항',
  // 오세아니아
  SYD: '시드니 킹스포드 스미스 공항', MEL: '멜버른 공항', BNE: '브리즈번 공항',
  PER: '퍼스 공항', CNS: '케언스 공항', OOL: '골드코스트 공항',
  AKL: '오클랜드 공항', CHC: '크라이스트처치 공항', ZQN: '퀸스타운 공항', NAN: '피지 난디 국제공항',
};

const MILITARY_RE = /\b(air ?base|air ?force ?base|afb|naval air station|naval air facility|nas\b|army airfield|military|air station|raf |mcaf|mcas|usaf|joint base|air reserve base)\b/i;

const rows = parseCsv(fs.readFileSync(airportsCsv, 'utf8'));
const countryRows = fs.existsSync(countriesCsv) ? parseCsv(fs.readFileSync(countriesCsv, 'utf8')) : [];
const knownCountries = new Set(countryRows.map((c) => c.code?.toLowerCase()).filter(Boolean));

const rawByIata = new Map();
const typeRank = { large_airport: 4, medium_airport: 3, small_airport: 2, seaplane_base: 1, heliport: 1 };

let skippedMilitary = 0;
let skippedKrNonCivilian = 0;

for (const r of rows) {
  const iata = (r.iata_code || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(iata)) continue;
  if (r.type === 'closed') continue;
  const isScheduled = r.scheduled_service === 'yes';
  const isMajorType = r.type === 'large_airport' || r.type === 'medium_airport';
  if (!isMajorType && !isScheduled) continue;

  const country = (r.iso_country || '').trim().toLowerCase();
  // 한국은 민간 · 민군공용 15개 공항만 포함(군 전용 비행장 · 훈련장 제외)
  if (country === 'kr' && !KR_BY_IATA.has(iata)) {
    skippedKrNonCivilian++;
    continue;
  }
  // 해외 군 전용 기지(정기편 없음) 제외
  if (!isScheduled && MILITARY_RE.test(r.name || '')) {
    skippedMilitary++;
    continue;
  }

  const lat = Number(r.latitude_deg);
  const lng = Number(r.longitude_deg);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

  const icaoRaw = (r.icao_code || '').trim().toUpperCase() || (/^[A-Z0-9]{4}$/.test((r.ident || '').trim()) ? r.ident.trim() : '');
  const krMeta = country === 'kr' ? KR_BY_IATA.get(iata) : null;
  const entry = {
    iata,
    ...(icaoRaw ? { icao: icaoRaw } : {}),
    name: krMeta ? krMeta.nameEn : (r.name || '').trim(),
    ...(AIRPORT_NAME_KO[iata] ? { nameKo: AIRPORT_NAME_KO[iata] } : {}),
    country: knownCountries.size && !knownCountries.has(country) ? country : country,
    region: (r.iso_region || '').trim(),
    city: krMeta ? krMeta.cityEn : (r.municipality || '').trim(),
    type: r.type,
    lat: roundTo(lat, 5),
    lng: roundTo(lng, 5),
    _score: (typeRank[r.type] || 0) * 10 + (isScheduled ? 5 : 0),
  };

  const prev = rawByIata.get(iata);
  if (!prev || entry._score > prev._score) rawByIata.set(iata, entry);
}

const airports = [...rawByIata.values()]
  .sort((a, b) => a.iata.localeCompare(b.iata))
  .map(({ _score, ...rest }) => rest);

const builtAt = today();
const globalDir = path.join(REPO_ROOT, 'global');
const globalAirportsFile = path.join(globalDir, 'airports.json');
const globalBytes = writeJson(globalAirportsFile, {
  v: 1,
  builtAt,
  count: airports.length,
  airports,
});

const src = SOURCES.sources.ourairports;
writeJson(path.join(globalDir, 'manifest.json'), {
  title: '전 세계 공항 목록',
  builtAt,
  tool: TOOL,
  source: {
    id: 'ourairports',
    name: src.name,
    url: src.home,
    fetchedAt: fetchLog.fetchedAt ?? builtAt,
    license: src.license,
    licenseUrl: src.licenseUrl,
    attribution: src.attribution,
  },
  filter: '유효 3자리 IATA 코드, closed 제외, large_airport · medium_airport 또는 scheduled_service=yes (정기편 없는 군 전용 비행장 제외)',
  files: [
    {
      file: 'airports.json',
      kind: 'airports',
      count: airports.length,
      nameKoCount: airports.filter((a) => a.nameKo).length,
      bytes: globalBytes,
    },
  ],
}, true);

// ───────────────────────── 한국 15개 공항 상세 마스터 ─────────────────────────
const csvByIata = new Map(rows.filter((r) => r.iso_country === 'KR' && r.iata_code).map((r) => [r.iata_code.trim().toUpperCase(), r]));
const krAirports = KR_AIRPORTS_META.map((meta) => {
  const r = csvByIata.get(meta.iata);
  if (!r) throw new Error(`OurAirports에서 한국 공항을 찾지 못했습니다: ${meta.iata}`);
  return {
    iata: meta.iata,
    icao: meta.icao,
    name: meta.name,
    nameEn: meta.nameEn,
    city: meta.city,
    cityEn: meta.cityEn,
    region: meta.region,
    lat: roundTo(Number(r.latitude_deg), 5),
    lng: roundTo(Number(r.longitude_deg), 5),
    scope: meta.scope,
    jointMilitary: meta.jointMilitary,
    operator: meta.operator,
    terminals: meta.terminals,
    railLinks: meta.railLinks,
  };
});

const krAirFile = path.join(REPO_ROOT, 'countries', 'kr', 'air', 'airports.json');
const krAirBytes = writeJson(krAirFile, {
  v: 1,
  builtAt,
  count: krAirports.length,
  airports: krAirports,
});

console.log(`전 세계 공항: ${airports.length}개 (한국어 이름 ${airports.filter((a) => a.nameKo).length}개, 군 비행장 제외 ${skippedMilitary} + 한국 비민간 제외 ${skippedKrNonCivilian}) → global/airports.json (${(globalBytes / 1024).toFixed(0)}KB)`);
console.log(`한국 민간·공용 공항: ${krAirports.length}개 → countries/kr/air/airports.json (${(krAirBytes / 1024).toFixed(1)}KB)`);
