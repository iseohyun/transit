# 정적 교통 자료 저장소 (transit)

웹 앱에서 오프라인 친화적으로 바로 내려받아 쓸 수 있는 정적 교통 데이터베이스입니다. `geo` 저장소와 같은 구조(`catalog.json` · 묶음별 `manifest.json` · SHA-256 앞 16자리 검증 · `?v=<hash>` 캐시 무효화)를 따릅니다.

앱은 원본(OurAirports · OpenStreetMap · 공공데이터포털)에 직접 요청하지 않고, 이 저장소가 정리한 정적 JSON만 받습니다. GitHub Pages로 정적 배포하며(CORS 허용), 앱은 배포 주소를 `base`로 두고 `client/transit-store.js`로 필요한 묶음만 나눠 받습니다.

- 주소(`base`): https://iseohyun.github.io/transit/
- 자료 목록: https://iseohyun.github.io/transit/catalog.json

## 무엇이 있나

전체 194개 파일 · **약 25MB raw (gzip 약 5.1MB)** — 이 중 기본 핵심 16개 파일(`global` 1 + `kr` 핵심 15)은 **gzip 약 0.68MB**, 나머지 178개(도시별 시내버스 정류장 161 + 17개 시도별 공영·민영 주차장 17)는 `lazy: true`로 필요할 때만 온디맨드로 받습니다.

| 경로 | 내용 | 원본 |
|---|---|---|
| `catalog.json` | **자료 목록.** 앱이 맨 먼저 받는 파일. 묶음별 판(`ver`) · `hash` · `core`/`lazy` 크기 · 출처 요약 | `tools/catalog.mjs` |
| `sources.json` | **원본 목록.** 원본 주소 · 판 · 라이선스 · 화면 출처 표기 | 사람이 관리 |
| `global/airports.json` | **전 세계 공항 목록.** 민간 공항 **5,275곳**(한국어명 222개 포함) | OurAirports |
| `countries/kr/air/airports.json` | **한국 공항 상세.** 국내 15개 공항, 터미널 · 연계 철도/도시철도 | OurAirports + 자체 정리 |
| `countries/kr/air/schedules.json` | **한국 국내·국제 정기 항공편.** **727개 노선 · 5,267편** (국내 574 + 인천 국제 3,307 + 지방 국제 1,386) | TAGO 국내항공 · 인천공항공사 · 한국공항공사 CSV |
| `countries/kr/rail/stations.json` | **한국 철도역.** **274역** (OSM 정밀 좌표 + TAGO `nodeId` 94.9% 매칭 · 정차 등급) | OpenStreetMap + TAGO 열차정보 |
| `countries/kr/rail/lines.json` | **한국 고속 · 간선 노선.** KTX · KTX-이음 · SRT · ITX 18개 노선 정차역 순서 | `plans` 기준 + OSM |
| `countries/kr/rail/tracks.json` | **한국 철도 선로.** 고속선 · 간선 · 여객 지선 단순화 폴리라인(30m) | OpenStreetMap |
| `countries/kr/rail/timetables.json` | **한국 열차 시간표.** **152개 주요 구간 · 5,614편** (평일/주말 대표, 소요시간 · 운임) | TAGO 열차정보 |
| `countries/kr/subway/networks.json` | **한국 도시철도 권역 · 노선.** 5권역 36노선 (공식 색상 · 노선코드 · 정거장 순서 · 연장 · 연락처) | OpenStreetMap + 도시철도 표준데이터 |
| `countries/kr/subway/stations.json` | **한국 도시철도역.** **944역** (공식 역번호 · 영문/한자명 · 주소 · 전화 · 환승 100% 매칭) | OpenStreetMap + 도시철도 표준데이터 |
| `countries/kr/subway/tracks.json` | **한국 도시철도 선로.** 전국 5권역 단순화 폴리라인(25m) | OpenStreetMap |
| `countries/kr/subway/schedules.json` | **한국 도시철도 운행요약.** **34노선 · 역별 시간요약 1,119건 · 역간 소요시간 2,623구간** | 도시철도 표준데이터(운행정보) |
| `countries/kr/bus/terminals.json` | **한국 버스터미널.** **664곳** (OSM 좌표 + TAGO 고속/시외 `terminalId` 274곳 매칭) | OpenStreetMap + TAGO 고속/시외버스 |
| `countries/kr/bus/intercity.json` | **한국 고속 · 시외버스 노선.** **234개 노선 · 4,413배차** (소요시간 · 등급별 요금 · 첫차/막차) | TAGO 고속/시외버스 |
| `countries/kr/bus/airport.json` | **한국 전국공항 버스노선.** KAC 14개 공항 연계 **222개 노선** (승차장 · 경유지 · 요금 · 배차) | 한국공항공사 전국공항 버스노선 |
| `countries/kr/bus/stops/index.json` | **전국 시내버스 정류장 도시 목록.** **161개 도시 · 227,102개 정류장** 색인 | 국토교통부 전국 버스정류장 위치정보 |
| `countries/kr/bus/stops/<code>.json` | **도시별 시내버스 정류장(`lazy`).** 도시당 평균 gzip ~22KB, 튜플 `[id, name, lat, lng, ars]` | 국토교통부 전국 버스정류장 위치정보 |
| `countries/kr/parking/index.json` | **전국 주차장 17개 시도 목록.** 공영 · 민영 · 유료/무료 통계 및 시도별 색인 | 행정안전부 전국주차장정보표준데이터 |
| `countries/kr/parking/<시도코드>.json` | **시도별 공영·민영 주차장 & 요금(`lazy`).** `geo`·`plans`와 동일한 17개 시도코드(`11, 21~26, 29, 31~39`), 구분(`public`/`private` · 노상/노외/부설), 운영시간, 기본/추가/1일/월정기 요금 | 행정안전부 전국주차장정보표준데이터 |
| `client/` | 브라우저 받기 모듈 `transit-store.js`, 자동 시험 `transit-store.test.mjs`, 확인 화면 `demo.html` | |
| `tools/` | 수집 · 가공 · 목록 생성 · 로컬 시험 서버 도구(`tools/README.md`) | |

## 앱에서 받기

`client/transit-store.js`는 외부 의존성이 없는 브라우저 ES 모듈입니다. `geo/client/geo-store.js`와 동일한 캐시 · 무결성 · 미리 받기 규칙을 따릅니다.

```js
import { createTransitStore } from './transit-store.js';

const transit = createTransitStore({
  base: TRANSIT_BASE,
  getMode: () => settings.transitPrefetch, // 'wifi' | 'always' | 'never' | null
});

// 기본 마스터 & 운행정보
const globalAirports = await transit.airports();
const krAirports = await transit.air('kr');
const krAirSchedules = await transit.air('kr', 'schedules');
const krStations = await transit.rail('kr');            // stations | lines | tracks | timetables
const krSubway = await transit.subway('kr');            // stations | networks | tracks | schedules
const krTerminals = await transit.bus('kr');            // terminals | intercity | airport

// 전국 시내버스 정류장 · 공영/민영 주차장(도시 · 시도별 온디맨드 로드)
const stopIndex = await transit.busStops('kr');         // 161개 도시 목록 (gzip 7.1KB)
const seoulStops = await transit.busStops('kr', '11');  // 서울 정류장만 받기
const parkIndex = await transit.parking('kr');          // 17개 시도 주차장 목록 (gzip 1.4KB)
const seoulParking = await transit.parking('kr', '11'); // 서울 주차장 + 요금표만 받기

// 미리 받기: lazy(178개 지역 파일)는 자동 제외, 필요한 지역만 busStops · parking으로 지정
transit.want([
  { global: true },
  { country: 'kr', categories: ['air', 'rail', 'subway', 'bus', 'parking'], busStops: ['11', '21'], parking: ['11', '21'] },
]);
```

- 저장소: Cache Storage(`transit-v1`)
- 무결성 검증: `?v=<hash>`로 받아 SHA-256 앞 16자리가 목록과 일치할 때만 저장
- 오프라인 지원: 연결이 끊겨도 저장된 `catalog.json`과 파일로 즉시 응답

## 로컬 확인

외부 npm 패키지 설치 없이 Node.js만으로 빌드 · 검증 · 미리보기가 동작합니다.

```powershell
node tools/catalog.mjs --check          # manifest · catalog 무결성 검사
node client/transit-store.test.mjs      # 클라이언트 스토어 단위 테스트
node tools/serve.mjs                    # http://localhost:8791/client/demo.html
```

자세한 수집 · 재생성 절차는 [tools/README.md](tools/README.md)를 참고하세요.

## 라이선스와 출처 표기

코드(`tools/` · `client/`)는 MIT 라이선스입니다([LICENSE](LICENSE)). 데이터 파일은 아래 각 원본의 라이선스를 따르며, 앱 화면에는 사용한 데이터의 출처를 표기합니다.

| 자료 | 원본 | 라이선스 | 화면 표기 |
|---|---|---|---|
| 전 세계 공항 · 한국 공항 좌표 | OurAirports Open Data | Public Domain | `Airport data by OurAirports (Public Domain)` (의무 없음) |
| 한국 철도 · 도시철도 · 버스터미널 좌표 및 선로 | OpenStreetMap (Geofabrik) | ODbL 1.0 | `© OpenStreetMap contributors` |
| 한국 열차 · 고속/시외버스 · 국내항공 · 시내버스 정류장 | 국토교통부 TAGO · 전국 버스정류장 위치정보 | 공공누리 제1유형 (KOGL Type 1) | `국토교통부 TAGO · 버스정류장 위치정보(공공누리 제1유형)` |
| 한국 도시철도 노선 · 역사 · 운행시간표 | 국토교통부 · 국가철도공단 도시철도 표준데이터 | 공공누리 제1유형 (KOGL Type 1) | `국토교통부 · 국가철도공단 도시철도 표준데이터(공공누리 제1유형)` |
| 인천 · 지방공항 국제선 스케줄 · 공항버스 | 인천국제공항공사 · 한국공항공사 | 공공누리 제1유형 (KOGL Type 1) | `인천국제공항공사 · 한국공항공사(공공누리 제1유형)` |
| 전국 공영·민영 주차장 · 요금 | 행정안전부 전국주차장정보표준데이터 | 공공누리 제1유형 (KOGL Type 1) | `행정안전부 전국주차장정보표준데이터(공공누리 제1유형)` |

OpenStreetMap(ODbL 1.0)에서 가공한 파일(`countries/kr/rail/`, `countries/kr/subway/`, `countries/kr/bus/`)은 동일 조건(ODbL 1.0)으로 공개합니다(`countries/kr/manifest.json`의 `shareAlike`).
