# 정적 교통 자료 저장소 (transit)

웹 앱에서 오프라인 친화적으로 바로 내려받아 쓸 수 있는 다국가 정적 교통 · 주차 데이터베이스입니다. `geo` 저장소와 같은 구조(`catalog.json` · 묶음별 `manifest.json` · SHA-256 앞 16자리 검증 · `?v=<hash>` 캐시 무효화)와 동일한 광역 행정코드(`kr` 17개 시도 `11~39`, `jp` 47개 도도부현 `jp01~jp47`, `tw` 22개 현/시, `th` 77개 주)를 따릅니다.

앱은 원본(OurAirports · OpenStreetMap · 공공데이터포털)에 직접 요청하지 않고, 이 저장소가 정리한 정적 JSON만 받습니다. GitHub Pages로 정적 배포하며(CORS 허용), 앱은 배포 주소를 `base`로 두고 `client/transit-store.js`로 필요한 나라와 묶음만 나눠 받습니다.

- 주소(`base`): https://iseohyun.github.io/transit/
- 자료 목록: https://iseohyun.github.io/transit/catalog.json
- 확인 화면: https://iseohyun.github.io/transit/client/demo.html

## 지원 국가 및 규모

전체 **351개 파일 · 약 32.50MB raw (gzip 약 6.58MB)** — 지역별 시내버스 정류장 및 광역별 주차장(총 308개 파일)은 모두 `lazy: true`로 분리되어 있어, 기본 로드는 나라별 핵심 파일만 가볍게 내려받습니다.

| 묶음 | 공항 | 철도역 (고속선) | 도시철도 | 버스터미널 | 운행·시간표 | 주차장 (`lazy` 지역 분할) | 핵심 gzip / 전체 gzip |
|---|---|---|---|---|---|---|---|
| `global` | **5,275** (한국어명 222) | - | - | - | - | - | 192KB / 192KB |
| `kr` 대한민국 | **15** | **274** (KTX·SRT·ITX) | 5권역 36노선 · **944역** | **664** + 시내정류장 **227,102** (161도시 `lazy`) | 열차 5,614편 · 지하철 34노선 · 고속/시외 234 · 공항버스 222 · 항공 5,267편 | **19,415** (17개 시도 · 요금 포함) | 495KB / 4.86MB |
| `jp` 일본 | **86** | **7,779** (신칸센 8노선 · 120역) | 82노선 · **1,210역** | **954** | - (OSM 기반 구조) | **34,086** (47개 도도부현 `jp01~jp47`) | 696KB / 1.32MB |
| `tw` 대만 | **14** | **273** (대만고속철도 12역) | 17노선 · **280역** | **260** | - (OSM 기반 구조) | **4,757** (22개 현/시) | 55KB / 151KB |
| `th` 태국 | **41** | **490** | 8노선 · **208역** | **484** | - (OSM 기반 구조) | **479** (61개 주) | 72KB / 98KB |

## 무엇이 있나

| 경로 | 내용 | 원본 |
|---|---|---|
| `catalog.json` | **자료 목록.** 앱이 맨 먼저 받는 파일. 나라별 판(`ver`) · `hash` · `core`/`lazy` 크기 · 출처 요약 | `tools/catalog.mjs` |
| `sources.json` | **원본 목록.** 원본 주소 · 판 · 라이선스 · 화면 출처 표기 | 사람이 관리 |
| `global/airports.json` | **전 세계 공항 목록.** 민간 공항 **5,275곳**(한국어명 222개 포함) | OurAirports |
| `countries/<cc>/air/airports.json` | **나라별 공항 마스터.** 한국 15(터미널·철도연계 포함), 일본 86, 대만 14, 태국 41 | OurAirports (+ KR 보강) |
| `countries/kr/air/schedules.json` | **한국 국내·국제 정기 항공편.** **727개 노선 · 5,267편** (국내 574 + 인천 국제 3,307 + 지방 국제 1,386) | TAGO 국내항공 · 인천공항공사 · 한국공항공사 CSV |
| `countries/<cc>/rail/{stations,lines,tracks}.json` | **나라별 철도역 · 고속노선 · 선로.** 한국(TAGO `nodeId` 포함), 일본(신칸센 8노선), 대만(THSR), 태국 | OpenStreetMap (+ KR TAGO) |
| `countries/kr/rail/timetables.json` | **한국 열차 시간표.** **152개 주요 구간 · 5,614편** (평일/주말 대표, 소요시간 · 운임) | TAGO 열차정보 |
| `countries/<cc>/subway/{networks,stations,tracks}.json` | **나라별 도시철도 노선 · 역 · 선로.** 한국 5권역, 일본 82노선, 대만 17노선, 태국 8노선 | OpenStreetMap (+ KR 표준데이터) |
| `countries/kr/subway/schedules.json` | **한국 도시철도 운행요약.** **34노선 · 역별 시간요약 1,119건 · 역간 소요시간 2,623구간** | 도시철도 표준데이터(운행정보) |
| `countries/<cc>/bus/terminals.json` | **나라별 버스터미널.** 한국 664(TAGO ID 매칭), 일본 954, 대만 260, 태국 484 | OpenStreetMap (+ KR TAGO) |
| `countries/kr/bus/{intercity,airport}.json` | **한국 고속·시외(234노선) · 전국공항버스(222노선)** | TAGO 고속/시외버스 · 한국공항공사 |
| `countries/kr/bus/stops/{index,<code>}.json` | **한국 시내버스 정류장(`lazy`).** 161개 도시 · 227,102곳 | 국토교통부 전국 버스정류장 위치정보 |
| `countries/<cc>/parking/{index,<지역코드>}.json` | **나라별 광역 분할 주차장(`lazy`).** `geo` 행정경계 코드(`kr` 17시도 · `jp01~jp47` · `tw` 22현시 · `th` 61주) 호환 | 행정안전부 표준데이터(`kr`) · OpenStreetMap(`jp`/`tw`/`th`) |
| `client/` | 브라우저 받기 모듈 `transit-store.js`, 자동 시험 `transit-store.test.mjs`, 다국가 확인 화면 `demo.html` | |
| `tools/` | 수집 · 가공 · 다국가 OSM 빌더 · 목록 생성 · 로컬 시험 서버(`tools/README.md`) | |

## 앱에서 받기

`client/transit-store.js`는 외부 의존성이 없는 브라우저 ES 모듈입니다. `geo/client/geo-store.js`와 동일한 캐시 · 무결성 · 미리 받기 규칙을 따릅니다.

```js
import { createTransitStore } from './transit-store.js';

const transit = createTransitStore({
  base: 'https://iseohyun.github.io/transit/',
  getMode: () => settings.transitPrefetch, // 'wifi' | 'always' | 'never' | null
});

// 전 세계 공항 + 한국 교통 · 운행정보
const globalAirports = await transit.airports();
const krStations = await transit.rail('kr');            // stations | lines | tracks | timetables
const krAirSchedules = await transit.air('kr', 'schedules');

// 일본 · 대만 · 태국 교통 및 광역별 주차장 온디맨드 로드
const jpStations = await transit.rail('jp');            // 7,779역 (신칸센 포함, regionCode: jp01~jp47)
const jpSubway = await transit.subway('jp');            // 1,210역
const tokyoParking = await transit.parking('jp', 'jp13'); // 도쿄도(jp13) 주차장만 받기
const twStations = await transit.rail('tw');            // 대만 고속철도 · 철도역
const thSubway = await transit.subway('th');            // 방콕 BTS · MRT

// 미리 받기: lazy 지역 파일은 자동 제외, 필요한 지역만 busStops · parking으로 선택 지정
transit.want([
  { global: true },
  { country: 'kr', categories: ['air', 'rail', 'subway', 'bus', 'parking'], parking: ['11'] },
  { country: 'jp', categories: ['air', 'rail', 'subway', 'bus', 'parking'], parking: ['jp13', 'jp40'] },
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

자세한 수집 · 다국가 확장 · 재생성 절차는 [tools/README.md](tools/README.md)를 참고하세요.

## 라이선스와 출처 표기

코드(`tools/` · `client/`)는 MIT 라이선스입니다([LICENSE](LICENSE)). 데이터 파일은 아래 각 원본의 라이선스를 따르며, 앱 화면에는 사용한 데이터의 출처를 표기합니다.

| 자료 | 원본 | 라이선스 | 화면 표기 |
|---|---|---|---|
| 전 세계 · 나라별 공항 좌표 | OurAirports Open Data | Public Domain | `Airport data by OurAirports (Public Domain)` (의무 없음) |
| 한국 · 일본 · 대만 · 태국 철도 · 도시철도 · 버스터미널 · 해외 주차장 | OpenStreetMap (Geofabrik) | ODbL 1.0 | `© OpenStreetMap contributors` |
| 한국 열차 · 고속/시외버스 · 국내항공 · 시내버스 정류장 | 국토교통부 TAGO · 전국 버스정류장 위치정보 | 공공누리 제1유형 (KOGL Type 1) | `국토교통부 TAGO · 버스정류장 위치정보(공공누리 제1유형)` |
| 한국 도시철도 노선 · 역사 · 운행시간표 | 국토교통부 · 국가철도공단 도시철도 표준데이터 | 공공누리 제1유형 (KOGL Type 1) | `국토교통부 · 국가철도공단 도시철도 표준데이터(공공누리 제1유형)` |
| 인천 · 지방공항 국제선 스케줄 · 공항버스 | 인천국제공항공사 · 한국공항공사 | 공공누리 제1유형 (KOGL Type 1) | `인천국제공항공사 · 한국공항공사(공공누리 제1유형)` |
| 한국 공영·민영 주차장 · 요금 | 행정안전부 전국주차장정보표준데이터 | 공공누리 제1유형 (KOGL Type 1) | `행정안전부 전국주차장정보표준데이터(공공누리 제1유형)` |

OpenStreetMap(ODbL 1.0)에서 가공한 파일은 동일 조건(ODbL 1.0)으로 공개합니다(각 나라 `manifest.json`의 `shareAlike`).
