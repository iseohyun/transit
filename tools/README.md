# 정적 교통 자료 수집 · 가공 · 목록 도구

외부 npm 패키지 없이 Node.js 내장 모듈(`fs`, `zlib`, `crypto`, `http`, `fetch`)만으로 동작합니다.
원본 다운로드와 중간 캐시는 저장소 밖 캐시 폴더에 두고, 정제된 정적 JSON만 저장소의 `global/` · `countries/`에 씁니다.

## 캐시 및 환경 변수

- 캐시 폴더 우선순위: `--cache <폴더>` → 환경 변수 `TRANSIT_CACHE` → 기본 `<저장소>/../transit-cache`
- 한국 OSM PBF 탐색 순서: `--pbf <경로>` → `<캐시>/raw/geofabrik/south-korea*.osm.pbf` → `<저장소>/../plans-geo-cache/raw/geofabrik/south-korea*.osm.pbf`
- 공공데이터포털 표준 파일 위치: `<캐시>/raw/data-go-kr/` (`전체_도시철도{노선,역사,운행}정보_*.xlsx`, `국토교통부_전국 버스정류장 위치정보_*.csv`, `한국공항공사_국제선 항공기스케줄_*.csv`, `전국주차장정보표준데이터.csv`)
- 공공데이터포털 API 인증키: `.env.example`을 `.env`로 복사해 `DATA_GO_KR_KEY=<일반 인증키 Decoding>`을 적습니다(`.env`는 `.gitignore` 대상).

## 전체 실행 순서 (Phase 1 + Phase 2)

```powershell
# ── Phase 1: 공개 원본 (키 불필요) ──
node tools/fetch-airports.mjs          # OurAirports CSV 캐시로 받기
node tools/build-airports.mjs          # global/airports.json + countries/kr/air/airports.json
node tools/build-kr-osm.mjs            # 한국 OSM PBF → rail · subway · bus 기본 마스터 및 선로

# ── Phase 2: 공공데이터포털 파일 · API 결합 ──
node tools/build-kr-subway.mjs         # 도시철도 XLSX 3종 → networks/stations 보강 + schedules.json
node tools/build-kr-bus-stops.mjs      # 전국 버스정류장 CSV(22.7만 건) → bus/stops/161개 도시 분할
node tools/build-kr-parking.mjs        # 전국주차장정보표준데이터 CSV → parking/17개 시도별 분할
node tools/fetch-kr-rail.mjs           # TAGO 열차정보 API 수집(캐시 재사용)
node tools/build-kr-rail.mjs           # rail/stations.json(nodeId) 보강 + rail/timetables.json
node tools/fetch-kr-bus.mjs            # TAGO 고속/시외버스 + KAC 공항버스 API 수집(캐시 재사용)
node tools/build-kr-bus.mjs            # bus/terminals.json 보강 + intercity.json + airport.json
node tools/fetch-kr-air.mjs            # TAGO 국내항공 + 인천공항(IIAC) 정기편 수집(캐시 재사용)
node tools/build-kr-air.mjs            # TAGO 국내 + IIAC 국제 + KAC 국제 CSV → air/schedules.json

# ── Phase 3: 다국가 확장 (일본 jp · 대만 tw · 태국 th 등) ──
node tools/fetch-geofabrik.mjs tw th jp                            # Geofabrik OSM PBF 캐시로 받기
node tools/build-country-osm.mjs tw th                             # 대만 · 태국 OSM + OurAirports 빌드
node --max-old-space-size=8192 tools/build-country-osm.mjs jp      # 일본(2.5GB PBF) 빌드 + 47개 도도부현 주차장 분할

# ── 최종 목록 · 검증 ──
node tools/sync-kr-manifest.mjs        # countries/kr/manifest.json 통합 갱신
node tools/catalog.mjs                 # 파일별 bytes · gz · hash 검증 및 catalog.json 생성
node tools/catalog.mjs --check         # 무결성 및 최신 상태 검사(아무 파일도 쓰지 않음)
node client/transit-store.test.mjs     # 클라이언트 스토어 단위 테스트
node tools/serve.mjs                   # 시험 서버 실행 → http://localhost:8791/client/demo.html
```

## 도구별 역할

| 도구 | 하는 일 | 주요 인자 |
|---|---|---|
| `lib.mjs` | 인자 파싱, `.env` 로더, 캐시/PBF/원본 탐색, API 캐시 호출, EUC-KR 자동 판별, 순수 Node XLSX/XML/CSV 파서, Haversine · Douglas-Peucker, SHA-16 | (공통 모듈) |
| `fetch-airports.mjs` | OurAirports `airports.csv` · `countries.csv`를 `<캐시>/raw/ourairports/`에 저장 | `--cache` `--force` |
| `build-airports.mjs` | 전 세계 민간 공항(`global/airports.json`) · 한국 15개 공항 마스터(`countries/kr/air/airports.json`) 생성 | `--cache` |
| `transit-pbf.mjs` | 순수 Node 2-pass OSM PBF 파서 (`DenseNodes`, `Node`, `Way`, `Relation`, 선택적 공용 주차장 포함) | (내부 모듈) |
| `fetch-geofabrik.mjs` | Geofabrik 나라별 OSM PBF를 `<캐시>/raw/geofabrik/`로 받기(기존 `plans-geo-cache` 자동 재사용) | `<cc...>` `--force` |
| `build-country-osm.mjs` | 범용 다국가 빌더: OurAirports + OSM PBF + `geo` 1단계 행정경계 자동 분할 → `air/rail/subway/bus/parking` + `manifest.json` | `<cc...>` `--pbf` `--no-parking` |
| `build-kr-osm.mjs` | 한국 OSM PBF → 철도 · 도시철도 · 버스터미널 기본 좌표 및 단순화 선로 생성 | `--pbf` `--cache` |
| `build-kr-subway.mjs` | 도시철도 노선/역사/운행 XLSX 3종 → `networks.json`/`stations.json` 보강 + `schedules.json` 압축 집계 | `--cache` |
| `build-kr-bus-stops.mjs` | 전국 버스정류장 CSV → 161개 도시별 `bus/stops/<code>.json` + `index.json` 분할 | `--src` `--cache` |
| `build-kr-parking.mjs` | 전국주차장정보표준데이터 CSV → `geo` 호환 17개 시도별 `parking/<code>.json` + `index.json` 분할 | `--src` `--cache` |
| `fetch-kr-rail.mjs` / `build-kr-rail.mjs` | TAGO 열차정보 API 수집 및 `rail/stations.json`(nodeId) 보강 · `rail/timetables.json` 생성 | `--wd` `--we` `--force` |
| `fetch-kr-bus.mjs` / `build-kr-bus.mjs` | TAGO 고속/시외버스 · KAC 공항버스 수집 및 `terminals.json` 보강 · `intercity.json`/`airport.json` 생성 | `--date` `--force` |
| `fetch-kr-air.mjs` / `build-kr-air.mjs` | TAGO 국내선 · IIAC 인천국제선 · KAC 지방국제선 CSV 통합 → `air/schedules.json` 생성 | `--wd` `--we` `--force` |
| `sync-kr-manifest.mjs` | `countries/kr/` 전체 산출물(핵심 14 + lazy 161)과 출처 목록을 `manifest.json`에 동기화 | |
| `catalog.mjs` | `global/` · `countries/<cc>/` 무결성 검증, `core`/`lazy` 크기 집계, `catalog.json` 생성 | `--check` |
| `serve.mjs` | GitHub Pages와 동일하게 CORS 허용 정적 파일 제공 | `--port 8791` |

## 판(`ver`)과 무결성(`hash`) 규칙

- 파일 `hash`: 파일 바이트의 SHA-256 앞 16자리 소문자 16진수.
- 묶음 `hash`: `manifest.json`의 `files[]`를 `파일경로:hash` 형식으로 줄바꿈 연결한 문자열의 SHA-256 앞 16자리.
- `ver`: 한국 시간(`Asia/Seoul`) 기준 `YYYY-MM-DD`. 다시 빌드해도 `hash`가 이전 `catalog.json`과 같으면 기존 `ver`를 유지합니다.
- `.gitattributes`에서 `*.json -text`로 설정하여 OS 간 줄바꿈 변환으로 `hash`가 어긋나지 않도록 보호합니다.
