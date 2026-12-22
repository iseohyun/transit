/**
 * 한국 OSM PBF(Geofabrik south-korea)에서 철도 · 도시철도 · 버스터미널 자료를 가공해
 * countries/kr/ 아래에 쓴다.
 *
 * 만드는 파일:
 *   countries/kr/rail/stations.json     KTX · KTX-이음 · SRT · ITX · 일반 간선 철도역
 *   countries/kr/rail/lines.json        고속 · 간선 열차 노선별 정차역 목록(plans 기준 포함 · 확장)
 *   countries/kr/rail/tracks.json       고속선 · 간선 철도 선로(Douglas-Peucker 30m 단순화)
 *   countries/kr/subway/networks.json   전국 5개 권역 도시철도 · 광역전철 노선 정의
 *   countries/kr/subway/stations.json   전국 도시철도 · 경전철 · 광역전철 · GTX 역
 *   countries/kr/subway/tracks.json     전국 도시철도 · 경전철 · 광역전철 · GTX 선로
 *   countries/kr/bus/terminals.json     전국 고속 · 시외버스터미널
 *   countries/kr/manifest.json          한국 교통 묶음 목록(air/airports.json 포함)
 *
 * 쓰는 법: node tools/build-kr-osm.mjs [--pbf <경로>] [--cache <폴더>]
 * 선행: node tools/build-airports.mjs (air/airports.json 포함)
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  REPO_ROOT,
  SOURCES,
  cacheDir,
  findKoreaPbf,
  haversineM,
  parseArgs,
  polylineLengthM,
  readJson,
  roundTo,
  simplifyPolyline,
  slug,
  today,
  writeJson,
} from './lib.mjs';
import { readTransitPbf } from './transit-pbf.mjs';

const TOOL = 'tools/build-kr-osm.mjs';
const args = parseArgs();
const cache = cacheDir(args);
const pbfFile = findKoreaPbf(args, cache);
const krDir = path.join(REPO_ROOT, 'countries', 'kr');

console.log(`한국 OSM PBF 읽기: ${pbfFile}`);
const osm = readTransitPbf(pbfFile);
const builtAt = today();

// ───────────────────────── 1. plans 기준 고속·간선 노선 및 기준 좌표 ─────────────────────────

/** KTX · KTX-이음 · SRT · ITX 기준 좌표(동명이역 구분용; 최종 좌표는 OSM 정밀 좌표 사용) */
const REF_RAIL_COORDS = {
  서울: [37.5547, 126.9707], 수서: [37.4873, 127.1015], 용산: [37.5299, 126.9648],
  영등포: [37.5157, 126.9071], 광명: [37.4163, 126.8848], 수원: [37.2656, 127.0000],
  동탄: [37.2002, 127.0954], 평택지제: [37.0189, 127.0703], 천안아산: [36.7944, 127.1045],
  오송: [36.6203, 127.3274], 대전: [36.3324, 127.4342], 서대전: [36.3225, 127.4039],
  '김천(구미)': [36.1137, 128.1808], 서대구: [35.8813, 128.5417], 동대구: [35.8794, 128.6286],
  경주: [35.7980, 129.1388], '울산(통도사)': [35.5514, 129.1387], 밀양: [35.4744, 128.7716],
  구포: [35.2054, 128.9966], 부산: [35.1151, 129.0420], 계룡: [36.2745, 127.2486],
  논산: [36.2007, 127.0885], 공주: [36.3322, 127.0966], 익산: [35.9405, 126.9459],
  정읍: [35.5761, 126.8433], 광주송정: [35.1374, 126.7909], 나주: [35.0154, 126.7175],
  목포: [34.7914, 126.3866], 전주: [35.8497, 127.1617], 남원: [35.4100, 127.3540],
  곡성: [35.2846, 127.2961], 구례구: [35.1964, 127.4626], 순천: [34.9459, 127.5034],
  여천: [34.7766, 127.6650], 여수EXPO: [34.7527, 127.7484], 진영: [35.2999, 128.7377],
  창원중앙: [35.2401, 128.6965], 창원: [35.2565, 128.6052], 마산: [35.2557, 128.5752],
  진주: [35.1530, 128.1179], 포항: [36.0717, 129.3418], 청량리: [37.5803, 127.0469],
  상봉: [37.5965, 127.0855], 양평: [37.4927, 127.4918], 만종: [37.3696, 127.8920],
  횡성: [37.4721, 127.9845], 둔내: [37.5070, 128.2190], 평창: [37.5662, 128.4239],
  '진부(오대산)': [37.6264, 128.5593], 강릉: [37.7638, 128.8995], 정동진: [37.6914, 129.0346],
  동해: [37.4964, 129.1240], 서원주: [37.3785, 127.8590], 원주: [37.3166, 127.9189],
  제천: [37.1311, 128.1905], 단양: [36.9970, 128.3383], 풍기: [36.8725, 128.5296],
  영주: [36.8132, 128.6252], 안동: [36.5664, 128.7067], 의성: [36.3530, 128.6970],
  영천: [35.9654, 128.9301], 태화강: [35.5390, 129.3530], 부전: [35.1647, 129.0597],
  판교: [37.3948, 127.1112], 부발: [37.2606, 127.4908], 가남: [37.2033, 127.5490],
  감곡장호원: [37.1215, 127.6383], 앙성온천: [37.1100, 127.7543], 충주: [36.9727, 127.9298],
  // ITX 추가역 기준 좌표(동명이역 보호: 안양, 대구, 천안, 아산, 춘천 등)
  안양: [37.4017, 126.9228], 평택: [36.9907, 127.0851], 천안: [36.8099, 127.1465],
  조치원: [36.6015, 127.2962], 영동: [36.1731, 127.7852], 김천: [36.1228, 128.1157],
  구미: [36.1285, 128.3310], 왜관: [35.9936, 128.4001], 대구: [35.8759, 128.5961],
  경산: [35.8200, 128.7285], 청도: [35.6471, 128.7380], 물금: [35.3071, 128.9854],
  김제: [35.8027, 126.8998], 장성: [35.3017, 126.7848], 아산: [36.7921, 127.1044],
  온양온천: [36.7805, 127.0033], 예산: [36.6780, 126.8295], 홍성: [36.6012, 126.6786],
  광천: [36.5177, 126.6033], 대천: [36.3413, 126.5880], 웅천: [36.2356, 126.5978],
  서천: [36.0731, 126.6967], 장항: [36.0265, 126.7159], 군산: [35.9879, 126.7629],
  퇴계원: [37.6484, 127.1439], 평내호평: [37.6531, 127.2441], 마석: [37.6528, 127.3119],
  청평: [37.7356, 127.4265], 가평: [37.8147, 127.5105], 강촌: [37.8056, 127.6345],
  남춘천: [37.8641, 127.7239], 춘천: [37.8851, 127.7171],
};

/** plans/src/constants/stations.ts 기준 노선 정의 + 구조화 확장 */
const RAIL_LINE_DEFS = [
  // KTX
  {
    id: 'ktx-gyeongbu', carrier: 'KTX', operator: '한국철도공사', name: '경부선', color: '#005BAC',
    stations: ['서울', '수서', '용산', '영등포', '광명', '수원', '천안아산', '오송', '대전', '김천(구미)', '서대구', '동대구', '경주', '울산(통도사)', '밀양', '구포', '부산'],
  },
  {
    id: 'ktx-honam', carrier: 'KTX', operator: '한국철도공사', name: '호남선', color: '#005BAC',
    stations: ['용산', '광명', '천안아산', '오송', '서대전', '계룡', '논산', '공주', '익산', '정읍', '광주송정', '나주', '목포'],
  },
  {
    id: 'ktx-jeolla', carrier: 'KTX', operator: '한국철도공사', name: '전라선', color: '#005BAC',
    stations: ['용산', '광명', '천안아산', '오송', '공주', '익산', '전주', '남원', '곡성', '구례구', '순천', '여천', '여수EXPO'],
  },
  {
    id: 'ktx-gyeongjeon', carrier: 'KTX', operator: '한국철도공사', name: '경전선', color: '#005BAC',
    stations: ['서울', '광명', '천안아산', '오송', '대전', '김천(구미)', '동대구', '밀양', '진영', '창원중앙', '창원', '마산', '진주'],
  },
  {
    id: 'ktx-donghae', carrier: 'KTX', operator: '한국철도공사', name: '동해선', color: '#005BAC',
    stations: ['서울', '광명', '천안아산', '오송', '대전', '김천(구미)', '동대구', '포항'],
  },
  {
    id: 'ktx-gangneung', carrier: 'KTX-이음', operator: '한국철도공사', name: '강릉선', color: '#005BAC',
    stations: ['서울', '청량리', '상봉', '양평', '만종', '횡성', '둔내', '평창', '진부(오대산)', '강릉', '정동진', '동해'],
  },
  {
    id: 'ktx-jungang', carrier: 'KTX-이음', operator: '한국철도공사', name: '중앙선(KTX-이음)', color: '#005BAC',
    stations: ['청량리', '양평', '서원주', '원주', '제천', '단양', '풍기', '영주', '안동', '의성', '영천', '경주', '태화강', '부전'],
  },
  {
    id: 'ktx-jungbu-naeryuk', carrier: 'KTX-이음', operator: '한국철도공사', name: '중부내륙선(KTX-이음)', color: '#005BAC',
    stations: ['판교', '부발', '가남', '감곡장호원', '앙성온천', '충주'],
  },
  // SRT
  {
    id: 'srt-gyeongbu', carrier: 'SRT', operator: 'SR', name: '경부선', color: '#6F263D',
    stations: ['수서', '동탄', '평택지제', '천안아산', '오송', '대전', '김천(구미)', '서대구', '동대구', '경주', '울산(통도사)', '부산'],
  },
  {
    id: 'srt-honam', carrier: 'SRT', operator: 'SR', name: '호남선', color: '#6F263D',
    stations: ['수서', '동탄', '평택지제', '천안아산', '오송', '공주', '익산', '정읍', '광주송정', '나주', '목포'],
  },
  {
    id: 'srt-jeolla', carrier: 'SRT', operator: 'SR', name: '전라선', color: '#6F263D',
    stations: ['수서', '동탄', '평택지제', '천안아산', '오송', '공주', '익산', '전주', '남원', '곡성', '구례구', '순천', '여천', '여수EXPO'],
  },
  {
    id: 'srt-gyeongjeon', carrier: 'SRT', operator: 'SR', name: '경전선', color: '#6F263D',
    stations: ['수서', '동탄', '평택지제', '천안아산', '오송', '대전', '김천(구미)', '동대구', '밀양', '진영', '창원중앙', '창원', '마산', '진주'],
  },
  {
    id: 'srt-donghae', carrier: 'SRT', operator: 'SR', name: '동해선', color: '#6F263D',
    stations: ['수서', '동탄', '평택지제', '천안아산', '오송', '대전', '김천(구미)', '동대구', '포항'],
  },
  // ITX
  {
    id: 'itx-saemaeul-gyeongbu', carrier: 'ITX-새마을', operator: '한국철도공사', name: '경부선(ITX-새마을 · ITX-마음)', color: '#C8102E',
    stations: ['서울', '영등포', '안양', '수원', '평택', '천안', '조치원', '대전', '영동', '김천', '구미', '왜관', '대구', '동대구', '경산', '청도', '밀양', '물금', '구포', '부산'],
  },
  {
    id: 'itx-saemaeul-honam', carrier: 'ITX-새마을', operator: '한국철도공사', name: '호남선(ITX-새마을 · ITX-마음)', color: '#C8102E',
    stations: ['용산', '영등포', '수원', '천안', '서대전', '계룡', '논산', '익산', '김제', '정읍', '장성', '광주송정', '나주', '목포'],
  },
  {
    id: 'itx-saemaeul-jeolla', carrier: 'ITX-새마을', operator: '한국철도공사', name: '전라선(ITX-새마을 · ITX-마음)', color: '#C8102E',
    stations: ['용산', '영등포', '수원', '천안', '서대전', '계룡', '논산', '익산', '전주', '남원', '곡성', '구례구', '순천', '여천', '여수EXPO'],
  },
  {
    id: 'itx-saemaeul-janghang', carrier: 'ITX-새마을', operator: '한국철도공사', name: '장항선(ITX-새마을)', color: '#C8102E',
    stations: ['용산', '영등포', '수원', '천안', '아산', '온양온천', '예산', '홍성', '광천', '대천', '웅천', '서천', '장항', '군산', '익산'],
  },
  {
    id: 'itx-cheongchun-gyeongchun', carrier: 'ITX-청춘', operator: '한국철도공사', name: '경춘선(ITX-청춘)', color: '#00A88F',
    stations: ['용산', '청량리', '상봉', '퇴계원', '평내호평', '마석', '청평', '가평', '강촌', '남춘천', '춘천'],
  },
];

// ───────────────────────── 2. 전국 도시철도 권역 · 노선 마스터 ─────────────────────────

const SUBWAY_NETWORKS = [
  {
    id: 'seoul',
    name: '수도권 전철',
    nameEn: 'Seoul Metropolitan Subway',
    region: '수도권',
    center: [126.978, 37.5665],
    lines: [
      { id: 'seoul-1', name: '수도권 전철 1호선', shortName: '1호선', nameEn: 'Line 1', color: '#0052A4', operator: '서울교통공사 · 한국철도공사', type: 'subway' },
      { id: 'seoul-2', name: '서울 지하철 2호선', shortName: '2호선', nameEn: 'Line 2', color: '#00A84D', operator: '서울교통공사', type: 'subway' },
      { id: 'seoul-3', name: '수도권 전철 3호선', shortName: '3호선', nameEn: 'Line 3', color: '#EF7C1C', operator: '서울교통공사 · 한국철도공사', type: 'subway' },
      { id: 'seoul-4', name: '수도권 전철 4호선', shortName: '4호선', nameEn: 'Line 4', color: '#00A5DE', operator: '서울교통공사 · 한국철도공사', type: 'subway' },
      { id: 'seoul-5', name: '서울 지하철 5호선', shortName: '5호선', nameEn: 'Line 5', color: '#996CAC', operator: '서울교통공사', type: 'subway' },
      { id: 'seoul-6', name: '서울 지하철 6호선', shortName: '6호선', nameEn: 'Line 6', color: '#CD7C2F', operator: '서울교통공사', type: 'subway' },
      { id: 'seoul-7', name: '서울 지하철 7호선', shortName: '7호선', nameEn: 'Line 7', color: '#747F00', operator: '서울교통공사 · 인천교통공사', type: 'subway' },
      { id: 'seoul-8', name: '서울 지하철 8호선', shortName: '8호선', nameEn: 'Line 8', color: '#E6186C', operator: '서울교통공사', type: 'subway' },
      { id: 'seoul-9', name: '서울 지하철 9호선', shortName: '9호선', nameEn: 'Line 9', color: '#BDB092', operator: '서울시메트로9호선 · 서울교통공사', type: 'subway' },
      { id: 'incheon-1', name: '인천 도시철도 1호선', shortName: '인천1호선', nameEn: 'Incheon Line 1', color: '#7CA8D5', operator: '인천교통공사', type: 'subway' },
      { id: 'incheon-2', name: '인천 도시철도 2호선', shortName: '인천2호선', nameEn: 'Incheon Line 2', color: '#ED8B00', operator: '인천교통공사', type: 'light_rail' },
      { id: 'seoul-suinbundang', name: '수인·분당선', shortName: '수인분당선', nameEn: 'Suin-Bundang Line', color: '#F5A200', operator: '한국철도공사', type: 'commuter' },
      { id: 'seoul-sinbundang', name: '신분당선', shortName: '신분당선', nameEn: 'Sinbundang Line', color: '#D4003B', operator: '네오트랜스', type: 'subway' },
      { id: 'seoul-gyeonguijungang', name: '경의·중앙선', shortName: '경의중앙선', nameEn: 'Gyeongui-Jungang Line', color: '#77C4A3', operator: '한국철도공사', type: 'commuter' },
      { id: 'seoul-arex', name: '인천국제공항철도', shortName: '공항철도', nameEn: 'AREX', color: '#0090D2', operator: '공항철도', type: 'commuter' },
      { id: 'seoul-gyeongchun', name: '경춘선', shortName: '경춘선', nameEn: 'Gyeongchun Line', color: '#0C8E72', operator: '한국철도공사', type: 'commuter' },
      { id: 'seoul-gyeonggang', name: '경강선', shortName: '경강선', nameEn: 'Gyeonggang Line', color: '#003DA5', operator: '한국철도공사', type: 'commuter' },
      { id: 'seoul-seohae', name: '서해선', shortName: '서해선', nameEn: 'Seohae Line', color: '#81A914', operator: '한국철도공사 · 서해철도', type: 'commuter' },
      { id: 'seoul-ui', name: '우이신설선', shortName: '우이신설선', nameEn: 'Ui-Sinseol LRT', color: '#B0CE18', operator: '우이신설경전철', type: 'light_rail' },
      { id: 'seoul-sillim', name: '신림선', shortName: '신림선', nameEn: 'Sillim Line', color: '#6789CA', operator: '남서울경전철', type: 'light_rail' },
      { id: 'seoul-gimpo', name: '김포골드라인', shortName: '김포골드라인', nameEn: 'Gimpo Goldline', color: '#AD8605', operator: '김포골드라인SRS', type: 'light_rail' },
      { id: 'seoul-uijeongbu', name: '의정부경전철', shortName: '의정부경전철', nameEn: 'Uijeongbu LRT', color: '#FDA600', operator: '의정부경량전철', type: 'light_rail' },
      { id: 'seoul-everline', name: '용인에버라인', shortName: '용인에버라인', nameEn: 'Yongin Everline', color: '#509F22', operator: '용인경량전철', type: 'light_rail' },
      { id: 'seoul-gtx-a', name: 'GTX-A', shortName: 'GTX-A', nameEn: 'GTX-A', color: '#9A6292', operator: 'SG레일 · 지티엑스에이운영', type: 'gtx' },
    ],
  },
  {
    id: 'busan',
    name: '부산·김해 도시철도',
    nameEn: 'Busan Metro',
    region: '부산·김해·울산',
    center: [129.0756, 35.1796],
    lines: [
      { id: 'busan-1', name: '부산 도시철도 1호선', shortName: '부산1호선', nameEn: 'Busan Line 1', color: '#F06A00', operator: '부산교통공사', type: 'subway' },
      { id: 'busan-2', name: '부산 도시철도 2호선', shortName: '부산2호선', nameEn: 'Busan Line 2', color: '#81BF48', operator: '부산교통공사', type: 'subway' },
      { id: 'busan-3', name: '부산 도시철도 3호선', shortName: '부산3호선', nameEn: 'Busan Line 3', color: '#BB8C00', operator: '부산교통공사', type: 'subway' },
      { id: 'busan-4', name: '부산 도시철도 4호선', shortName: '부산4호선', nameEn: 'Busan Line 4', color: '#217DCB', operator: '부산교통공사', type: 'light_rail' },
      { id: 'busan-bgl', name: '부산김해경전철', shortName: '부산김해경전철', nameEn: 'Busan-Gimhae LRT', color: '#8652A1', operator: '부산김해경전철', type: 'light_rail' },
      { id: 'busan-donghae', name: '동해선 광역전철', shortName: '동해선', nameEn: 'Donghae Line', color: '#0054A6', operator: '한국철도공사', type: 'commuter' },
    ],
  },
  {
    id: 'daegu',
    name: '대구 도시철도',
    nameEn: 'Daegu Metro',
    region: '대구·경북',
    center: [128.6014, 35.8714],
    lines: [
      { id: 'daegu-1', name: '대구 도시철도 1호선', shortName: '대구1호선', nameEn: 'Daegu Line 1', color: '#D93F5C', operator: '대구교통공사', type: 'subway' },
      { id: 'daegu-2', name: '대구 도시철도 2호선', shortName: '대구2호선', nameEn: 'Daegu Line 2', color: '#00AA80', operator: '대구교통공사', type: 'subway' },
      { id: 'daegu-3', name: '대구 도시철도 3호선', shortName: '대구3호선', nameEn: 'Daegu Line 3', color: '#FFB100', operator: '대구교통공사', type: 'monorail' },
      { id: 'daegu-daegyeong', name: '대경선', shortName: '대경선', nameEn: 'Daegyeong Line', color: '#0054A6', operator: '한국철도공사', type: 'commuter' },
    ],
  },
  {
    id: 'daejeon',
    name: '대전 도시철도',
    nameEn: 'Daejeon Metro',
    region: '대전',
    center: [127.3845, 36.3504],
    lines: [
      { id: 'daejeon-1', name: '대전 도시철도 1호선', shortName: '대전1호선', nameEn: 'Daejeon Line 1', color: '#007448', operator: '대전교통공사', type: 'subway' },
    ],
  },
  {
    id: 'gwangju',
    name: '광주 도시철도',
    nameEn: 'Gwangju Metro',
    region: '광주',
    center: [126.8514, 35.1595],
    lines: [
      { id: 'gwangju-1', name: '광주 도시철도 1호선', shortName: '광주1호선', nameEn: 'Gwangju Line 1', color: '#009088', operator: '광주교통공사', type: 'subway' },
    ],
  },
];

const LINE_TO_REGION = new Map();
const LINE_ORDER = new Map();
let lineOrderSeq = 0;
for (const net of SUBWAY_NETWORKS) {
  for (const l of net.lines) {
    LINE_TO_REGION.set(l.id, net.id);
    LINE_ORDER.set(l.id, lineOrderSeq++);
  }
}

// ───────────────────────── 3. 공통 헬퍼 ─────────────────────────

const isKoreaCoord = (lat, lng) => lat >= 33.0 && lat <= 38.65 && lng >= 124.5 && lng <= 132.0;
const isDprkTags = (tags) => /조선민주주의인민공화국|평양|개성/.test(`${tags.network || ''} ${tags.operator || ''}`);
const isInactiveTags = (tags) => Boolean(
  tags.construction || tags.disused || tags.abandoned || tags.proposed
  || tags.state === 'in_progress' || tags.state === 'proposed' || tags.state === 'construction',
);

const cleanStationName = (raw) => String(raw || '')
  .replace(/\s*\([^)]*호선[^)]*\)\s*/g, '')
  .replace(/\s*\(GTX[^)]*\)\s*/gi, '')
  .replace(/\s*GTX\s*$/i, '')
  .replace(/역$/, '')
  .trim();

const normName = (raw) => cleanStationName(raw)
  .replace(/\s+/g, '')
  .replace(/[·･・.\-]/g, '')
  .replace(/\(.*?\)/g, '')
  .toLowerCase();

const getKoName = (tags) => (tags['name:ko'] || tags.name || '').trim();
const getEnName = (tags) => (tags['name:en'] || tags['name:ko-Latn'] || '').trim();

/** OSM route 릴레이션 → 정규 도시철도 노선 ID 매핑 (공사중/관광 노선은 null) */
function classifyMetroRoute(tags) {
  if (isInactiveTags(tags) || isDprkTags(tags)) return null;
  const route = tags.route || '';
  const net = tags.network || '';
  const ref = (tags.ref || '').trim();
  const fullName = tags.name || tags['name:ko'] || '';
  // 목적지 표기(": 개화 → 중앙보훈병원", ": 의정부 → 인천")로 인한 오분류를 막기 위해 콜론 앞 노선명만 사용
  const baseName = fullName.split(':')[0].replace(/\([^)]*\)/g, '').trim();
  const all = `${net} ${ref} ${baseName}`;

  if (/셔틀트레인|월미바다열차|자기부상/.test(fullName)) return null;
  if (route === 'tram') return null;

  // 부산 · 김해
  if (/부산|BGL|김해경전철|동해선 광역/.test(all)) {
    if (/김해경전철|BGL/i.test(all)) return 'busan-bgl';
    if (/동해/.test(all)) return 'busan-donghae';
    if (ref === '1' || /1호선/.test(baseName)) return 'busan-1';
    if (ref === '2' || /2호선/.test(baseName)) return 'busan-2';
    if (ref === '3' || /3호선/.test(baseName)) return 'busan-3';
    if (ref === '4' || /4호선/.test(baseName)) return 'busan-4';
    return null;
  }
  // 대구
  if (/대구|대경/.test(all)) {
    if (/대경/.test(all)) return 'daegu-daegyeong';
    if (ref === '1' || /1호선/.test(baseName)) return 'daegu-1';
    if (ref === '2' || /2호선/.test(baseName)) return 'daegu-2';
    if (ref === '3' || /3호선/.test(baseName)) return 'daegu-3';
    return null;
  }
  // 대전
  if (/대전/.test(all)) {
    if (ref === '1' || /1호선/.test(baseName)) return 'daejeon-1';
    return null;
  }
  // 광주
  if (/광주/.test(all)) {
    if (ref === '1' || /1호선/.test(baseName)) return 'gwangju-1';
    return null;
  }
  // 수도권 전용 · 광역 노선 (정확한 노선명/ref 기준)
  if (/GTX-?A|광역급행철도\s*A/i.test(all)) return 'seoul-gtx-a';
  if (/인천.*1호선|인천1/.test(all) || (net.includes('인천') && ref === '1')) return 'incheon-1';
  if (/인천.*2호선|^I2$/i.test(ref) || /인천.*2호선/.test(baseName)) return 'incheon-2';
  if (/수인[·\s]?분당/.test(all)) return 'seoul-suinbundang';
  if (/신분당/.test(all)) return 'seoul-sinbundang';
  if (/경의[·\s]?중앙/.test(all)) return 'seoul-gyeonguijungang';
  if (/공항철도|AREX/i.test(all)) return 'seoul-arex';
  if (/경춘/.test(all) && /수도권|경춘/.test(all)) return 'seoul-gyeongchun';
  if (/경강/.test(all) && /수도권|경강/.test(all)) return 'seoul-gyeonggang';
  if (/서해선/.test(baseName) && (/수도권/.test(net) || /대곡|원시|소사/.test(fullName))) return 'seoul-seohae';
  if (/우이신설/.test(all) || ref === 'W') return 'seoul-ui';
  if (/신림|Silim/i.test(all)) return 'seoul-sillim';
  if (/김포\s*골드/.test(all)) return 'seoul-gimpo';
  if (/의정부\s*경전철/.test(baseName) || (net.includes('수도권') && ref === 'U')) return 'seoul-uijeongbu';
  if (/용인|에버라인/.test(all)) return 'seoul-everline';
  // 수도권 1~9호선
  if (/수도권|서울/.test(all) || route === 'subway') {
    if (ref === '1' || /1호선/.test(baseName)) return 'seoul-1';
    if (ref === '2' || /2호선/.test(baseName)) return 'seoul-2';
    if (ref === '3' || /3호선/.test(baseName)) return 'seoul-3';
    if (ref === '4' || /4호선/.test(baseName)) return 'seoul-4';
    if (ref === '5' || /5호선/.test(baseName)) return 'seoul-5';
    if (ref === '6' || /6호선/.test(baseName)) return 'seoul-6';
    if (ref === '7' || /7호선/.test(baseName)) return 'seoul-7';
    if (ref === '8' || /8호선/.test(baseName)) return 'seoul-8';
    if (ref === '9' || /9호선/.test(baseName)) return 'seoul-9';
  }
  return null;
}

/** 좌표 기반 도시철도 권역 추정 */
function inferMetroRegion(lat, lng) {
  if (lat >= 36.7) return 'seoul';
  if (lat >= 36.1 && lng < 127.8) return 'daejeon';
  if (lat >= 35.6 && lng >= 128.0) return 'daegu';
  if (lat < 35.65 && lng >= 128.4) return 'busan';
  if (lat < 35.4 && lng < 127.4) return 'gwangju';
  return 'seoul';
}

// ───────────────────────── 4. OSM 인덱스 구축 (stop_area · route 연결) ─────────────────────────

const nodeById = new Map(osm.nodes.map((n) => [n.id, n]));
const stWayById = new Map(osm.stationWays.map((w) => [w.id, w]));
const trackWayById = new Map(osm.trackWays.map((w) => [w.id, w]));

// stop_position 등 멤버 노드 ID → 같은 stop_area에 속한 정거장 노드 ID 집합
const memberToStationIds = new Map();
// 정거장 노드 ID → 속한 stop_area 이름들
const stationStopAreaNames = new Map();
for (const rel of osm.relations) {
  if (rel.tags.public_transport !== 'stop_area') continue;
  const stIds = [];
  for (const m of rel.members) {
    if (m.type === 'n' && nodeById.has(m.ref)) {
      const n = nodeById.get(m.ref);
      if (n.tags.railway === 'station' || n.tags.railway === 'halt' || n.tags.public_transport === 'station') {
        stIds.push(m.ref);
      }
    }
  }
  if (!stIds.length) continue;
  const saName = getKoName(rel.tags);
  for (const sid of stIds) {
    if (saName) {
      if (!stationStopAreaNames.has(sid)) stationStopAreaNames.set(sid, new Set());
      stationStopAreaNames.get(sid).add(saName);
    }
  }
  for (const m of rel.members) {
    if (m.type !== 'n') continue;
    let set = memberToStationIds.get(m.ref);
    if (!set) { set = new Set(); memberToStationIds.set(m.ref, set); }
    for (const sid of stIds) set.add(sid);
  }
}

// 도시철도/광역전철 route 릴레이션 분석: 정거장 노드 ID → 노선 ID 집합, 선로 웨이 ID → 노선 ID 집합
const metroLinesByNodeId = new Map(); // stationNodeId -> Set<lineId>
const metroLinesByWayId = new Map();  // trackWayId -> Set<lineId>
const metroStopPoints = [];           // fallback 매칭용 { lineId, lon, lat }
const mainlineRouteNodeIds = new Set(); // 간선 열차 route(비광역전철)에 포함된 정거장 노드 ID
const mainlineRouteWayIds = new Set();  // 간선 열차 route에 포함된 선로 웨이 ID

const addToSetMap = (map, k, v) => {
  let s = map.get(k);
  if (!s) { s = new Set(); map.set(k, s); }
  s.add(v);
};

for (const rel of osm.relations) {
  if (rel.tags.type !== 'route' || isInactiveTags(rel.tags) || isDprkTags(rel.tags)) continue;
  const metroLine = classifyMetroRoute(rel.tags);
  if (metroLine) {
    for (const m of rel.members) {
      if (m.type === 'w' && trackWayById.has(m.ref)) {
        addToSetMap(metroLinesByWayId, m.ref, metroLine);
      } else if (m.type === 'n') {
        let linked = false;
        if (nodeById.has(m.ref)) {
          addToSetMap(metroLinesByNodeId, m.ref, metroLine);
          linked = true;
        }
        const saStations = memberToStationIds.get(m.ref);
        if (saStations) {
          for (const sid of saStations) {
            addToSetMap(metroLinesByNodeId, sid, metroLine);
            linked = true;
          }
        }
        if (!linked) {
          const p = osm.nodeCoords.get(m.ref);
          if (p && isKoreaCoord(p[1], p[0])) metroStopPoints.push({ lineId: metroLine, lon: p[0], lat: p[1] });
        }
      }
    }
  } else if (rel.tags.route === 'train' || rel.tags.route === 'railway') {
    // 간선 열차 route (KTX · 경부선 · 호남선 · 전라선 · 경전선 · 영동선 · 태백선 · 경북선 등)
    const nm = `${rel.tags.name || ''} ${rel.tags.network || ''}`;
    if (/운곡길|셔틀트레인|월미바다/.test(nm)) continue;
    for (const m of rel.members) {
      if (m.type === 'w' && trackWayById.has(m.ref)) mainlineRouteWayIds.add(m.ref);
      else if (m.type === 'n') {
        if (nodeById.has(m.ref)) mainlineRouteNodeIds.add(m.ref);
        const saStations = memberToStationIds.get(m.ref);
        if (saStations) for (const sid of saStations) mainlineRouteNodeIds.add(sid);
      }
    }
  }
}

// ───────────────────────── 5. 한국 도시철도 역 (subway/stations.json) ─────────────────────────

const allPointCandidates = [
  ...osm.nodes.map((n) => ({ ...n, osmKind: 'n' })),
  ...osm.stationWays.map((w) => ({ ...w, osmKind: 'w' })),
];

const isMetroStationNode = (x) => {
  if (!isKoreaCoord(x.lat, x.lon) || isInactiveTags(x.tags) || isDprkTags(x.tags)) return false;
  if (x.tags.amenity === 'bus_station' || x.tags.amenity === 'ferry_terminal') return false;
  // 실제 영업 중인 역만 포함 (railway=construction/proposed 등은 railway !== station|halt)
  const hasActiveRailTag = x.tags.railway === 'station' || x.tags.railway === 'halt';
  const onMetroRoute = x.osmKind === 'n' && metroLinesByNodeId.has(x.id);
  if (!hasActiveRailTag && !onMetroRoute) return false;
  const st = x.tags.station || '';
  const op = x.tags.operator || '';
  const nm = getKoName(x.tags);
  if (/^\d+$/.test(nm)) return false;
  if (/셔틀트레인|자기부상|모노레일.*공원|케이블카|스카이|에버랜드.*역/.test(nm) && !/전대/.test(nm)) return false;
  if (onMetroRoute) return true;
  if (st.includes('subway') || st.includes('light_rail') || st.includes('monorail')) return true;
  if (x.tags.subway === 'yes' || x.tags.light_rail === 'yes' || x.tags.monorail === 'yes') return true;
  if (/지티엑스에이|서울교통공사|부산교통공사|대구교통공사|대전교통공사|광주교통공사|인천교통공사|네오트랜스|우이신설|남서울경전철|김포골드|의정부경|용인.*경전철|부산김해경전철/.test(op)) {
    return true;
  }
  return false;
};

// 1차 수집
const rawMetroNodes = allPointCandidates.filter(isMetroStationNode);

// fallback: route stop 좌표와 280m 이내 매칭 (stop_area에 누락된 역 보강)
for (const x of rawMetroNodes) {
  const lines = new Set(x.osmKind === 'n' ? (metroLinesByNodeId.get(x.id) || []) : []);
  if (lines.size === 0) {
    // 280m 이내 stop point 매칭
    for (const sp of metroStopPoints) {
      if (Math.abs(sp.lat - x.lat) < 0.003 && Math.abs(sp.lon - x.lon) < 0.0035) {
        if (haversineM(x.lat, x.lon, sp.lat, sp.lon) <= 280) lines.add(sp.lineId);
      }
    }
  }
  // 직접 태그 보강 (GTX-A, 인천1/2, 부산/대구/대전/광주 ref 등)
  const op = x.tags.operator || '';
  const ref = (x.tags.ref || '').trim();
  const net = x.tags.network || '';
  const lineTag = x.tags.line || '';
  if (/지티엑스에이/.test(op)) lines.add('seoul-gtx-a');
  if (lines.size === 0) {
    const reg = inferMetroRegion(x.lat, x.lon);
    if (reg === 'busan') {
      if (/김해/.test(op + net)) lines.add('busan-bgl');
      else if (/^1\d\d$/.test(ref)) lines.add('busan-1');
      else if (/^2\d\d$/.test(ref)) lines.add('busan-2');
      else if (/^3\d\d$/.test(ref)) lines.add('busan-3');
      else if (/^4\d\d$/.test(ref)) lines.add('busan-4');
      else if (/^K1\d\d$/.test(ref)) lines.add('busan-donghae');
    } else if (reg === 'daegu') {
      if (/^1\d\d$/.test(ref)) lines.add('daegu-1');
      else if (/^2\d\d$/.test(ref)) lines.add('daegu-2');
      else if (/^3\d\d$/.test(ref)) lines.add('daegu-3');
    } else if (reg === 'daejeon' && /^1\d\d$/.test(ref)) {
      lines.add('daejeon-1');
    } else if (reg === 'gwangju' && /^1\d\d$/.test(ref)) {
      lines.add('gwangju-1');
    } else if (reg === 'seoul') {
      if (/^I1\d\d$/.test(ref)) lines.add('incheon-1');
      else if (/^I2\d\d$/.test(ref)) lines.add('incheon-2');
      else if (/^A\d\d$/.test(ref)) lines.add('seoul-arex');
      else if (/^D\d\d$/.test(ref)) lines.add('seoul-sinbundang');
      else if (/^K2\d\d$/.test(ref)) lines.add('seoul-suinbundang');
      else if (/^K3\d\d$|^K1\d\d$/.test(ref)) lines.add('seoul-gyeonguijungang');
      else if (/^K4\d\d$/.test(ref)) lines.add('seoul-gyeonggang');
      else if (/^S\d\d$/.test(ref)) lines.add('seoul-seohae');
      else if (/^P?1\d\d$/.test(ref)) lines.add('seoul-1');
      else if (/^2\d\d$/.test(ref)) lines.add('seoul-2');
      else if (/^3\d\d$/.test(ref)) lines.add('seoul-3');
      else if (/^4\d\d$/.test(ref)) lines.add('seoul-4');
      else if (/^5\d\d$/.test(ref)) lines.add('seoul-5');
      else if (/^6\d\d$/.test(ref)) lines.add('seoul-6');
      else if (/^7\d\d$/.test(ref)) lines.add('seoul-7');
      else if (/^8\d\d$/.test(ref)) lines.add('seoul-8');
      else if (/^9\d\d$/.test(ref)) lines.add('seoul-9');
      else if (/우이신설/.test(op + net + lineTag)) lines.add('seoul-ui');
      else if (/신림/.test(op + net + lineTag)) lines.add('seoul-sillim');
      else if (/김포/.test(op + net + lineTag)) lines.add('seoul-gimpo');
      else if (/의정부/.test(op + net + lineTag)) lines.add('seoul-uijeongbu');
      else if (/용인|에버라인/.test(op + net + lineTag)) lines.add('seoul-everline');
    }
  }
  x._lines = lines;
}

// 이름 있는 역만 유지하고 같은 권역 · 같은 이름(450m 이내) 환승역 통합
const metroClusters = [];
for (const x of rawMetroNodes) {
  const rawKo = getKoName(x.tags);
  if (!rawKo) continue;
  const name = cleanStationName(rawKo);
  if (!name) continue;
  // 비도시철도(인천공항 셔틀 · 월미바다열차 · 자기부상철도) 제외
  if (x._lines.size === 0 && /자기부상|인천공항|용유|합동청사|파라다이스시티|워터파크|월미|박물관/.test(name) && !/인천공항[12]터미널|화물청사/.test(name)) {
    continue;
  }
  const region = x._lines.size > 0
    ? (LINE_TO_REGION.get([...x._lines][0]) || inferMetroRegion(x.lat, x.lon))
    : inferMetroRegion(x.lat, x.lon);
  const nk = normName(name);
  const nameEn = getEnName(x.tags);

  let cluster = metroClusters.find(
    (c) => c.region === region && c.nk === nk && haversineM(c.lat, c.lng, x.lat, x.lon) <= 550,
  );
  if (!cluster) {
    cluster = {
      name,
      nk,
      nameEn,
      region,
      lat: x.lat,
      lng: x.lon,
      lines: new Set(),
      lats: [],
      lngs: [],
      refs: new Set(),
    };
    metroClusters.push(cluster);
  }
  for (const l of x._lines) cluster.lines.add(l);
  if (!cluster.nameEn && nameEn) cluster.nameEn = nameEn;
  if (x.tags.ref) cluster.refs.add(x.tags.ref.trim());
  // node가 면적(way)보다 정확하므로 가중치
  const w = x.osmKind === 'n' ? 2 : 1;
  for (let i = 0; i < w; i++) { cluster.lats.push(x.lat); cluster.lngs.push(x.lon); }
  cluster.lat = cluster.lats.reduce((s, v) => s + v, 0) / cluster.lats.length;
  cluster.lng = cluster.lngs.reduce((s, v) => s + v, 0) / cluster.lngs.length;
}

// 노선이 하나도 없는 잡음(폐역 · 공원 미니열차 등) 제외
const subwayStationsRaw = metroClusters
  .filter((c) => c.lines.size > 0)
  .map((c) => {
    const lines = [...c.lines].sort((a, b) => (LINE_ORDER.get(a) ?? 999) - (LINE_ORDER.get(b) ?? 999));
    const avgLat = c.lats.reduce((s, v) => s + v, 0) / c.lats.length;
    const avgLng = c.lngs.reduce((s, v) => s + v, 0) / c.lngs.length;
    return {
      name: c.name,
      ...(c.nameEn ? { nameEn: c.nameEn } : {}),
      region: c.region,
      lines,
      transfer: lines.length >= 2,
      lat: roundTo(avgLat, 5),
      lng: roundTo(avgLng, 5),
    };
  })
  .sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name, 'ko') || a.lat - b.lat);

// 안정적 ID 부여 (kr-sub-<region>-<slug>)
const usedSubIds = new Set();
const subwayStations = subwayStationsRaw.map((st) => {
  const base = `kr-sub-${st.region}-${slug(st.nameEn || st.name)}`;
  let id = base;
  let seq = 2;
  while (usedSubIds.has(id)) id = `${base}-${seq++}`;
  usedSubIds.add(id);
  return { id, ...st };
});

// 권역별 노선 역 수 집계
const lineStCounts = new Map();
for (const st of subwayStations) {
  for (const lid of st.lines) lineStCounts.set(lid, (lineStCounts.get(lid) || 0) + 1);
}
const networksOut = SUBWAY_NETWORKS.map((net) => ({
  ...net,
  lines: net.lines.map((l) => ({ ...l, stationCount: lineStCounts.get(l.id) || 0 })),
}));

// ───────────────────────── 6. 한국 철도역 · 노선 (rail/stations.json · rail/lines.json) ─────────────────────────

// plans 노선에서 역별 운행 등급과 노선명 매핑
const planStationMeta = new Map(); // ticketName -> { types: Set, lines: Set, operators: Set }
for (const def of RAIL_LINE_DEFS) {
  for (const stName of def.stations) {
    let m = planStationMeta.get(stName);
    if (!m) { m = { types: new Set(), lines: new Set(), operators: new Set() }; planStationMeta.set(stName, m); }
    m.types.add(def.carrier);
    m.lines.add(def.name);
    m.operators.add(def.operator);
  }
}

// OSM 철도역 후보군 (실제 영업 중인 남한 railway=station|halt)
const osmRailCandidates = allPointCandidates.filter((x) => {
  if (!isKoreaCoord(x.lat, x.lon) || isInactiveTags(x.tags) || isDprkTags(x.tags)) return false;
  if (x.tags.amenity === 'bus_station' || x.tags.amenity === 'ferry_terminal') return false;
  return x.tags.railway === 'station' || x.tags.railway === 'halt';
});

// plans 101개 역을 OSM 정밀 좌표로 매칭 (REF_RAIL_COORDS 근접도 + train 태그 우선)
const matchedOsmIdsForPlans = new Set();
const railStationsMap = new Map(); // canonical key -> station obj
const planNameToStationId = new Map();

const usedRailIds = new Set();
function makeRailId(nameEn, nameKo) {
  const base = `kr-rail-${slug(nameEn || nameKo)}`;
  let id = base;
  let seq = 2;
  while (usedRailIds.has(id)) id = `${base}-${seq++}`;
  usedRailIds.add(id);
  return id;
}

const PLAN_ALIASES = {
  '김천(구미)': ['김천(구미)', '김천구미'],
  '울산(통도사)': ['울산', '울산(통도사)', '울산통도사'],
  '진부(오대산)': ['진부', '진부(오대산)', '진부오대산'],
  여수EXPO: ['여수엑스포', '여수expo'],
  천안아산: ['천안아산', '천안·아산'],
  경주: ['경주', '신경주'],
};

const planMatchWarnings = [];
for (const [ticketName, meta] of planStationMeta.entries()) {
  const refCoord = REF_RAIL_COORDS[ticketName];
  const aliasNorms = new Set([normName(ticketName), ...(PLAN_ALIASES[ticketName] || []).map(normName)]);

  let best = null;
  let bestScore = -Infinity;
  for (const x of osmRailCandidates) {
    const names = [x.tags['name:ko'], x.tags.name, x.tags.official_name, x.tags.alt_name].filter(Boolean);
    const hits = names.some((nm) => aliasNorms.has(normName(nm)));
    if (!hits) continue;
    const distM = refCoord ? haversineM(refCoord[0], refCoord[1], x.lat, x.lon) : 0;
    if (refCoord && distM > 10000) continue; // 동명이역 방지 (예: 서울 5호선 양평 vs 경기 양평, 충남 판교 vs 성남 판교)
    const st = x.tags.station || '';
    const isTrain = st.includes('train') || (!st && x.tags.railway === 'station');
    const score = (isTrain ? 1000 : 0) + (x.osmKind === 'n' ? 200 : 0) + (x.tags['name:en'] ? 50 : 0) - distM / 10;
    if (score > bestScore) { bestScore = score; best = x; }
  }

  let lat, lng, nameEn = '', operator = [...meta.operators][0] || '한국철도공사', altName = '';
  if (best) {
    matchedOsmIdsForPlans.add(`${best.osmKind}/${best.id}`);
    lat = roundTo(best.lat, 5);
    lng = roundTo(best.lon, 5);
    nameEn = getEnName(best.tags);
    const osmKo = cleanStationName(getKoName(best.tags));
    if (osmKo && osmKo !== ticketName) altName = osmKo;
  } else if (refCoord) {
    planMatchWarnings.push(`${ticketName}: OSM 미매칭(기준 좌표 사용)`);
    lat = roundTo(refCoord[0], 5);
    lng = roundTo(refCoord[1], 5);
  } else {
    throw new Error(`철도역 좌표를 찾지 못했습니다: ${ticketName}`);
  }

  const id = makeRailId(nameEn, ticketName);
  planNameToStationId.set(ticketName, id);
  const types = [...meta.types].sort();
  const lines = [...meta.lines];
  railStationsMap.set(id, {
    id,
    name: ticketName,
    ...(altName ? { altName } : {}),
    ...(nameEn ? { nameEn } : {}),
    lat,
    lng,
    types,
    lines,
    operator: [...meta.operators].join(' · '),
    ...(best ? { osmId: `${best.osmKind}/${best.id}` } : {}),
  });
}

// 일반 간선 철도역 추가 (무궁화호 등 일반열차역; 순수 도시철도 전용역 제외)
const SUBWAY_ONLY_OPERATORS = /서울교통공사|부산교통공사|대구교통공사|대전교통공사|광주교통공사|인천교통공사|네오트랜스|우이신설|남서울경전철|김포골드|의정부경|용인.*경전철|부산김해경전철|서울시메트로9호선|지티엑스에이|공항철도|서해철도/;

const extraRailClusters = [];
for (const x of osmRailCandidates) {
  if (matchedOsmIdsForPlans.has(`${x.osmKind}/${x.id}`)) continue;
  const st = x.tags.station || '';
  const op = x.tags.operator || '';
  // 순수 도시철도/경전철/모노레일 전용 제외
  if ((st === 'subway' || st === 'light_rail' || st === 'monorail') && !mainlineRouteNodeIds.has(x.id)) continue;
  if (SUBWAY_ONLY_OPERATORS.test(op)) continue;
  const rawKo = getKoName(x.tags);
  if (!rawKo || /^\d+$/.test(rawKo)) continue;
  const name = cleanStationName(rawKo);
  if (!name || /^\d+$/.test(name) || /차량기지|신호장|신호소|조차장|기지|검수|화물|항역$|셔틀|자기부상|레일바이크|레일파크|바다열차|해변열차|스카이캡슐|전망대/.test(name)) continue;

  // 이미 매칭된 plans 역과 같은 이름 1.5km 이내면 중복으로 건너뜀
  const nk = normName(name);
  let dupOfPlan = false;
  for (const ps of railStationsMap.values()) {
    if ((normName(ps.name) === nk || (ps.altName && normName(ps.altName) === nk)) && haversineM(ps.lat, ps.lng, x.lat, x.lon) <= 1500) {
      dupOfPlan = true;
      break;
    }
  }
  if (dupOfPlan) continue;

  // 수도권/부산/대구 광역전철 전용역 제외 (간선 route에 속하지 않으면서 metro 역과 겹치는 역)
  const isOnMetro = x.osmKind === 'n' && metroLinesByNodeId.has(x.id);
  const isOnMainline = x.osmKind === 'n' && mainlineRouteNodeIds.has(x.id);
  const overlapsSubway = subwayStations.some(
    (s) => normName(s.name) === nk && haversineM(s.lat, s.lng, x.lat, x.lon) <= 450,
  );
  if ((isOnMetro || overlapsSubway) && !isOnMainline) continue;

  // 같은 이름 800m 이내 중복 통합
  let c = extraRailClusters.find((e) => e.nk === nk && haversineM(e.lat, e.lng, x.lat, x.lon) <= 800);
  if (!c) {
    c = { name, nk, nameEn: getEnName(x.tags), lat: x.lat, lng: x.lon, operator: op || '한국철도공사', osmId: `${x.osmKind}/${x.id}`, isNode: x.osmKind === 'n' };
    extraRailClusters.push(c);
  } else {
    if (!c.nameEn && getEnName(x.tags)) c.nameEn = getEnName(x.tags);
    if (!c.isNode && x.osmKind === 'n') { c.lat = x.lat; c.lng = x.lon; c.osmId = `${x.osmKind}/${x.id}`; c.isNode = true; }
  }
}

for (const c of extraRailClusters) {
  const id = makeRailId(c.nameEn, c.name);
  railStationsMap.set(id, {
    id,
    name: c.name,
    ...(c.nameEn ? { nameEn: c.nameEn } : {}),
    lat: roundTo(c.lat, 5),
    lng: roundTo(c.lng, 5),
    types: ['general'],
    lines: [],
    operator: c.operator,
    osmId: c.osmId,
  });
}

const railStations = [...railStationsMap.values()].sort(
  (a, b) => (a.types.includes('general') ? 1 : 0) - (b.types.includes('general') ? 1 : 0) || a.name.localeCompare(b.name, 'ko') || a.lat - b.lat,
);

const railLines = RAIL_LINE_DEFS.map((def) => ({
  id: def.id,
  carrier: def.carrier,
  operator: def.operator,
  name: def.name,
  color: def.color,
  stations: def.stations.map((nm) => {
    const id = planNameToStationId.get(nm);
    if (!id) throw new Error(`rail/lines.json 역 ID 누락: ${nm}`);
    return { id, name: nm };
  }),
}));

// ───────────────────────── 7. 선로 병합 · 단순화 (rail/tracks.json · subway/tracks.json) ─────────────────────────

/**
 * 같은 key를 가진 연속 선로 조각(degree-2 끝점 공유)을 하나의 polyline으로 이어 붙인 뒤
 * Douglas-Peucker 단순화 + 소수 5자리 반올림을 적용한다.
 */
function mergeAndSimplifyTracks(segments, tolM = 30) {
  const ptKey = (p) => `${Math.round(p[0] * 1e6)},${Math.round(p[1] * 1e6)}`;
  const groups = new Map();
  for (const seg of segments) {
    if (seg.pts.length < 2) continue;
    let list = groups.get(seg.key);
    if (!list) { list = []; groups.set(seg.key, list); }
    list.push(seg);
  }

  const result = [];
  for (const [key, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const meta = list[0].meta;
    // 끝점 연결 인덱스
    const adj = new Map();
    const addAdj = (k, idx) => {
      let a = adj.get(k);
      if (!a) { a = []; adj.set(k, a); }
      a.push(idx);
    };
    const ends = list.map((s) => [ptKey(s.pts[0]), ptKey(s.pts[s.pts.length - 1])]);
    ends.forEach(([a, b], i) => {
      addAdj(a, i);
      if (b !== a) addAdj(b, i);
    });

    const used = new Uint8Array(list.length);
    const chains = [];

    const walkChain = (startIdx, startKey) => {
      used[startIdx] = 1;
      let pts = ends[startIdx][0] === startKey ? [...list[startIdx].pts] : [...list[startIdx].pts].reverse();
      let curKey = ptKey(pts[pts.length - 1]);
      for (;;) {
        const inc = adj.get(curKey);
        if (!inc || inc.length !== 2) break;
        const nextIdx = used[inc[0]] ? (used[inc[1]] ? -1 : inc[1]) : inc[0];
        if (nextIdx < 0) break;
        used[nextIdx] = 1;
        const nextPts = ends[nextIdx][0] === curKey ? list[nextIdx].pts : [...list[nextIdx].pts].reverse();
        for (let k = 1; k < nextPts.length; k++) pts.push(nextPts[k]);
        curKey = ptKey(pts[pts.length - 1]);
      }
      return pts;
    };

    // 1) 분기점/끝점(degree !== 2)에서 먼저 시작
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      const [ka, kb] = ends[i];
      if ((adj.get(ka)?.length ?? 0) !== 2) chains.push(walkChain(i, ka));
      else if ((adj.get(kb)?.length ?? 0) !== 2) chains.push(walkChain(i, kb));
    }
    // 2) 남은 순환 고리
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      chains.push(walkChain(i, ends[i][0]));
    }

    for (const ch of chains) {
      const simp = simplifyPolyline(ch, tolM);
      const coords = [];
      for (const [lon, lat] of simp) {
        const rx = roundTo(lon, 5);
        const ry = roundTo(lat, 5);
        const prev = coords[coords.length - 1];
        if (!prev || prev[0] !== rx || prev[1] !== ry) coords.push([rx, ry]);
      }
      if (coords.length >= 2 && polylineLengthM(coords) >= 15) {
        result.push({ ...meta, coords });
      }
    }
  }
  return result;
}

// 7-1) 간선 철도 선로 (highspeed=yes 또는 usage=main 또는 여객 간선 route=train에 포함된 usage=branch)
const PASSENGER_BRANCH_RE = /대구선|광주선|정선선|교외선|목포보성선|평택선|미전선|건천연결선|부전선|가야선|용산선|태백선|영동본선|보성연결선/;
const railTrackSegs = [];
for (const w of osm.trackWays) {
  if (w.tags.railway !== 'rail') continue;
  if (w.tags.service || isInactiveTags(w.tags) || isDprkTags(w.tags)) continue;
  if (['tourism', 'industrial', 'military', 'test'].includes(w.tags.usage)) continue;
  if (!isKoreaCoord(w.pts[0][1], w.pts[0][0])) continue;

  const isHs = w.tags.highspeed === 'yes';
  const isMain = w.tags.usage === 'main';
  const isPassBranch = !isHs && !isMain && (mainlineRouteWayIds.has(w.id) || PASSENGER_BRANCH_RE.test(w.tags.name || ''));
  if (!isHs && !isMain && !isPassBranch) continue;

  const tier = isHs ? 'hs' : isMain ? 'main' : 'branch';
  const lineName = (w.tags['name:ko'] || w.tags.name || '').trim();
  railTrackSegs.push({
    key: `${tier}|${lineName}`,
    meta: { tier, ...(lineName ? { name: lineName } : {}) },
    pts: w.pts,
  });
}
const railTracks = mergeAndSimplifyTracks(railTrackSegs, 30);

// 7-2) 도시철도 · 경전철 · 광역전철 · GTX 선로
const subTrackSegs = [];
for (const w of osm.trackWays) {
  if (w.tags.service || isInactiveTags(w.tags) || isDprkTags(w.tags)) continue;
  if (['tourism', 'industrial', 'military', 'test'].includes(w.tags.usage)) continue;
  if (!isKoreaCoord(w.pts[0][1], w.pts[0][0])) continue;

  const isDirectSub = w.tags.railway === 'subway' || w.tags.railway === 'light_rail' || w.tags.railway === 'monorail';
  const routeLines = metroLinesByWayId.get(w.id);
  if (!isDirectSub && !routeLines) continue;
  const wName = (w.tags['name:ko'] || w.tags.name || '').trim();
  if (/셔틀트레인|월미바다|자기부상/.test(wName)) continue;

  const sortedLines = routeLines
    ? [...routeLines].sort((a, b) => (LINE_ORDER.get(a) ?? 999) - (LINE_ORDER.get(b) ?? 999))
    : [];
  const primaryLine = sortedLines[0] || '';
  const region = primaryLine ? (LINE_TO_REGION.get(primaryLine) || inferMetroRegion(w.pts[0][1], w.pts[0][0])) : inferMetroRegion(w.pts[0][1], w.pts[0][0]);
  const mode = w.tags.railway === 'rail' ? 'commuter' : w.tags.railway;
  const key = `${region}|${sortedLines.join(',') || mode}`;
  subTrackSegs.push({
    key,
    meta: {
      region,
      ...(sortedLines.length ? { lines: sortedLines } : { mode }),
    },
    pts: w.pts,
  });
}
const subwayTracks = mergeAndSimplifyTracks(subTrackSegs, 25);

// ───────────────────────── 8. 전국 버스터미널 (bus/terminals.json) ─────────────────────────

const GARAGE_RE = /차고지|공영차고|영업소|기점지|회차장|정비소|박차장|garage|depot|환승주차/i;
const OLD_TERMINAL_RE = /^\(구\)|폐쇄|폐지|^\s*구[\s·]+(터미널|정류)|\(구\s*터미널\)/;

function classifyBusTerminal(name) {
  if (/도심공항/.test(name)) return 'airport';
  if (/종합|복합|공용|고속.*시외|시외.*고속|유[·\s]?스퀘어|동대구터미널/.test(name)) return 'combined';
  if (/고속|센트럴시티/.test(name)) return 'express';
  if (/시외|남부터미널|서부터미널|동부터미널|북부터미널/.test(name)) return 'intercity';
  return 'local';
}

const rawBusCandidates = allPointCandidates.filter((x) => {
  if (x.tags.amenity !== 'bus_station') return false;
  if (!isKoreaCoord(x.lat, x.lon) || isInactiveTags(x.tags) || isDprkTags(x.tags)) return false;
  const nm = getKoName(x.tags);
  if (!nm) return false;
  if (GARAGE_RE.test(nm) || OLD_TERMINAL_RE.test(nm)) return false;
  return true;
});

// 같은 이름 또는 괄호 표기만 다른 인접(400m 이내) 터미널 중복 제거
const busClusters = [];
for (const x of rawBusCandidates) {
  const name = getKoName(x.tags).replace(/\s*\([^)]*[A-Za-z]{3,}[^)]*\)\s*$/, '').trim();
  const nameEn = getEnName(x.tags);
  const nk = name.replace(/\s+/g, '').toLowerCase();
  const type = classifyBusTerminal(name);
  const operator = (x.tags.operator || '').trim();
  const regionHint = (x.tags['addr:province'] || x.tags['addr:city'] || '').trim();
  const score = (x.osmKind === 'n' ? 2 : 1) + (nameEn ? 2 : 0) + (operator ? 1 : 0) + (regionHint ? 1 : 0);

  const existing = busClusters.find(
    (c) => (c.nk === nk || (c.nk.slice(0, 4) === nk.slice(0, 4) && c.type === type && haversineM(c.lat, c.lng, x.lat, x.lon) <= 150))
      && haversineM(c.lat, c.lng, x.lat, x.lon) <= 400,
  );
  if (!existing) {
    busClusters.push({
      name,
      nk,
      nameEn,
      type,
      operator,
      regionHint,
      lat: x.lat,
      lng: x.lon,
      osmId: `${x.osmKind}/${x.id}`,
      score,
    });
  } else {
    if (score > existing.score) {
      existing.lat = x.lat;
      existing.lng = x.lon;
      existing.osmId = `${x.osmKind}/${x.id}`;
      existing.score = score;
    }
    if (!existing.nameEn && nameEn) existing.nameEn = nameEn;
    if (!existing.operator && operator) existing.operator = operator;
    if (!existing.regionHint && regionHint) existing.regionHint = regionHint;
  }
}

const usedBusIds = new Set();
const busTerminals = busClusters
  .sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.lat - b.lat)
  .map((c) => {
    const base = `kr-bus-${slug(c.nameEn || c.name)}`;
    let id = base;
    let seq = 2;
    while (usedBusIds.has(id)) id = `${base}-${seq++}`;
    usedBusIds.add(id);
    return {
      id,
      name: c.name,
      ...(c.nameEn ? { nameEn: c.nameEn } : {}),
      type: c.type,
      ...(c.regionHint ? { region: c.regionHint } : {}),
      ...(c.operator ? { operator: c.operator } : {}),
      lat: roundTo(c.lat, 5),
      lng: roundTo(c.lng, 5),
      osmId: c.osmId,
    };
  });

// ───────────────────────── 9. 파일 쓰기 및 countries/kr/manifest.json ─────────────────────────

const writeOut = (relPath, data) => {
  const file = path.join(krDir, relPath);
  const bytes = writeJson(file, data);
  return { relPath, bytes };
};

const fRailStations = writeOut('rail/stations.json', {
  v: 1, builtAt, osmTime: osm.time, count: railStations.length, stations: railStations,
});
const fRailLines = writeOut('rail/lines.json', {
  v: 1,
  builtAt,
  carriers: ['KTX', 'KTX-이음', 'SRT', 'ITX-새마을', 'ITX-청춘', 'ITX-마음', '무궁화호'],
  count: railLines.length,
  lines: railLines,
});
const fRailTracks = writeOut('rail/tracks.json', {
  v: 1,
  builtAt,
  osmTime: osm.time,
  toleranceM: 30,
  digits: 5,
  tiers: { hs: '고속철도(KTX · SRT)', main: '간선철도', branch: '여객 지선 · 연결선' },
  count: railTracks.length,
  tracks: railTracks,
});
const fSubNetworks = writeOut('subway/networks.json', {
  v: 1, builtAt, count: networksOut.length, networks: networksOut,
});
const fSubStations = writeOut('subway/stations.json', {
  v: 1, builtAt, osmTime: osm.time, count: subwayStations.length, stations: subwayStations,
});
const fSubTracks = writeOut('subway/tracks.json', {
  v: 1,
  builtAt,
  osmTime: osm.time,
  toleranceM: 25,
  digits: 5,
  count: subwayTracks.length,
  tracks: subwayTracks,
});
const fBusTerminals = writeOut('bus/terminals.json', {
  v: 1,
  builtAt,
  osmTime: osm.time,
  types: { combined: '종합 · 공용터미널', express: '고속버스터미널', intercity: '시외버스터미널', airport: '도심공항터미널', local: '일반 버스터미널 · 정류장' },
  count: busTerminals.length,
  terminals: busTerminals,
});

// air/airports.json 확인
const airFile = path.join(krDir, 'air', 'airports.json');
const airData = readJson(airFile);
if (!airData) throw new Error(`countries/kr/air/airports.json이 없습니다. 먼저: node tools/build-airports.mjs`);
const airBytes = fs.statSync(airFile).size;

const srcAir = SOURCES.sources.ourairports;
const srcOsm = SOURCES.sources.geofabrik;

writeJson(path.join(krDir, 'manifest.json'), {
  title: '대한민국 교통 자료(공항 · 철도 · 도시철도 · 버스터미널)',
  country: 'kr',
  name: '대한민국',
  nameEn: 'South Korea',
  builtAt,
  tool: TOOL,
  osm: {
    pbf: path.basename(pbfFile),
    osmTime: osm.time,
  },
  sources: [
    {
      id: 'ourairports',
      name: srcAir.name,
      categories: ['air'],
      license: srcAir.license,
      licenseUrl: srcAir.licenseUrl,
      attribution: srcAir.attribution,
    },
    {
      id: 'geofabrik',
      name: srcOsm.name,
      categories: ['rail', 'subway', 'bus'],
      license: srcOsm.license,
      licenseUrl: srcOsm.licenseUrl,
      attribution: srcOsm.attribution,
      shareAlike: 'ODbL 1.0',
    },
  ],
  files: [
    { file: 'air/airports.json', category: 'air', kind: 'airports', count: airData.count, source: 'ourairports', bytes: airBytes },
    { file: 'rail/stations.json', category: 'rail', kind: 'stations', count: railStations.length, source: 'geofabrik', bytes: fRailStations.bytes },
    { file: 'rail/lines.json', category: 'rail', kind: 'lines', count: railLines.length, source: 'geofabrik', bytes: fRailLines.bytes },
    { file: 'rail/tracks.json', category: 'rail', kind: 'tracks', count: railTracks.length, source: 'geofabrik', bytes: fRailTracks.bytes },
    { file: 'subway/networks.json', category: 'subway', kind: 'networks', count: networksOut.length, source: 'geofabrik', bytes: fSubNetworks.bytes },
    { file: 'subway/stations.json', category: 'subway', kind: 'stations', count: subwayStations.length, source: 'geofabrik', bytes: fSubStations.bytes },
    { file: 'subway/tracks.json', category: 'subway', kind: 'tracks', count: subwayTracks.length, source: 'geofabrik', bytes: fSubTracks.bytes },
    { file: 'bus/terminals.json', category: 'bus', kind: 'terminals', count: busTerminals.length, source: 'geofabrik', bytes: fBusTerminals.bytes },
  ],
}, true);

const kb = (b) => `${(b / 1024).toFixed(1)}KB`;
console.log('\n=== 생성 결과 (countries/kr/) ===');
console.log(`  rail/stations.json   : ${railStations.length}역 (plans 기준 ${planStationMeta.size}역 100% 포함) · ${kb(fRailStations.bytes)}`);
console.log(`  rail/lines.json      : ${railLines.length}노선 · ${kb(fRailLines.bytes)}`);
console.log(`  rail/tracks.json     : ${railTracks.length}구간 · ${kb(fRailTracks.bytes)}`);
console.log(`  subway/networks.json : ${networksOut.length}권역 ${networksOut.reduce((s, n) => s + n.lines.length, 0)}노선 · ${kb(fSubNetworks.bytes)}`);
console.log(`  subway/stations.json : ${subwayStations.length}역 (환승역 ${subwayStations.filter((s) => s.transfer).length}역) · ${kb(fSubStations.bytes)}`);
console.log(`  subway/tracks.json   : ${subwayTracks.length}구간 · ${kb(fSubTracks.bytes)}`);
console.log(`  bus/terminals.json   : ${busTerminals.length}터미널 · ${kb(fBusTerminals.bytes)}`);
if (planMatchWarnings.length) {
  console.warn(`  [참고] plans 기준 좌표 fallback: ${planMatchWarnings.join(', ')}`);
}
