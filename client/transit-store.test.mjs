/**
 * transit-store.js 시험: node client/transit-store.test.mjs
 * 이 저장소 폴더를 서버처럼 읽는 가짜 fetch와 메모리 Cache Storage로 받기 정책 · 공항/철도/도시철도/버스 받기 ·
 * SHA-256 hash 검사 · 미리 받기 · 「지금 받기」 · 새 판 갱신 · 오프라인 폴백 · 동시 요청 중복 방지 ·
 * 실패 30초 기억 · 4개씩 병렬 받기 · 저장 용량 조회와 지우기를 확인한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TransitNotReady, createTransitStore, packHash, prefetchPolicy, sha16 } from './transit-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://transit.test/';
let pass = 0;
const fails = [];
const ok = (cond, name) => (cond ? pass++ : fails.push(name));
const throwsAsync = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

function server() {
  const s = { log: [], offline: false, override: new Map(), fail: new Set(), delay: 0, inflight: 0, maxInflight: 0 };
  s.fetch = async (url) => {
    if (s.offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const rel = decodeURIComponent(u.pathname.slice(1));
    s.log.push(rel);
    s.inflight++;
    s.maxInflight = Math.max(s.maxInflight, s.inflight);
    try {
      if (s.delay) await new Promise((r) => setTimeout(r, s.delay));
      if (s.fail.has(rel)) return new Response('busy', { status: 503 });
      if (s.override.has(rel)) return new Response(s.override.get(rel), { status: 200 });
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) return new Response('not found', { status: 404 });
      return new Response(fs.readFileSync(file), { status: 200 });
    } finally {
      s.inflight--;
    }
  };
  return s;
}

function memoryCaches() {
  const stores = new Map();
  const make = () => {
    const m = new Map();
    return {
      async match(req) { const e = m.get(typeof req === 'string' ? req : req.url); return e ? new Response(e.body, { headers: e.headers }) : undefined; },
      async put(req, res) { m.set(typeof req === 'string' ? req : req.url, { body: await res.arrayBuffer(), headers: Object.fromEntries(res.headers) }); },
      async keys() { return [...m.keys()].map((url) => ({ url })); },
      async delete(req) { return m.delete(typeof req === 'string' ? req : req.url); },
    };
  };
  return {
    async open(name) { if (!stores.has(name)) stores.set(name, make()); return stores.get(name); },
    async delete(name) { return stores.delete(name); },
  };
}
const conn = (type, saveData = false) => ({ type, saveData, addEventListener() {} });

// ── 1) 받기 정책 ──
const P = (mode, c, pc) => prefetchPolicy({ mode, connection: c, pc });
ok(P(null, conn('wifi'), false).auto === true, 'Android Wi-Fi: 저절로 받음');
ok(P(null, conn('cellular'), false).auto === false && P(null, conn('cellular'), false).offer, '모바일 데이터: 받지 않고 「지금 받기」');
ok(P('always', conn('cellular'), false).auto === true, '항상: 모바일 데이터에서도 받음');
ok(P('always', conn('cellular', true), false).auto === false, '데이터 절약 모드는 항상보다 앞선다');
ok(P('wifi', conn('ethernet'), true).auto === true, '유선: 받음');
ok(P(null, undefined, true).auto === true && P(null, undefined, true).reason === 'pc', 'PC(연결 모름): 받음');
ok(P(null, undefined, false).ask === true && P(null, undefined, false).auto === false, '휴대폰(연결 모름) · 미설정: 물어봄');
ok(P('wifi', undefined, false).auto === false && !P('wifi', undefined, false).ask && P('wifi', undefined, false).offer, '휴대폰(모름) · Wi-Fi에서만: 「지금 받기」만');
ok(P('never', conn('wifi'), true).auto === false, '미리 받지 않음: Wi-Fi여도 받지 않음');
ok(P('always', conn('none'), true).auto === false, '연결 없음: 받지 않음');

// ── 2) 지금 필요한 것(전 세계 공항 · 한국 공항/철도/도시철도/버스) ──
const srv = server();
const store = createTransitStore({ base: BASE, fetchImpl: srv.fetch, cachesImpl: memoryCaches(), connection: conn('cellular'), pc: false, retryAfterMs: 0 });
const globalAir = await store.airports();
ok(Array.isArray(globalAir.airports) && globalAir.airports.length > 4000 && globalAir.airports.some((a) => a.iata === 'ICN' && a.nameKo === '인천국제공항'), `전 세계 공항 받음(${globalAir.airports.length}개)`);
const afterAir = srv.log.length;
await store.airports();
ok(srv.log.length === afterAir, '두 번째 공항 요청은 캐시/메모리 사용');

const krAir = await store.air('kr');
ok(krAir.airports.length === 15 && krAir.airports.some((a) => a.iata === 'ICN' && a.terminals.length === 3), '한국 15개 공항 마스터');
const krAirSched = await store.air('kr', 'schedules');
ok(krAirSched.routes.length > 500 && krAirSched.flights.length > 4000, `한국 국내·국제 정기 항공편(${krAirSched.flightCount}편)`);
const krRailSt = await store.rail('kr');
ok(krRailSt.stations.length >= 200 && krRailSt.stations.some((s) => s.name === '김천(구미)' && s.nodeId && s.types.includes('KTX')), '한국 철도역(TAGO nodeId 포함)');
const krRailTT = await store.rail('kr', 'timetables');
ok(krRailTT.corridors.length >= 100 && krRailTT.trains.length >= 3000, `한국 열차 시간표(${krRailTT.trainCount}편)`);
const krRailLines = await store.rail('kr', 'lines');
ok(krRailLines.lines.length >= 15 && krRailLines.lines.some((l) => l.carrier === 'SRT'), '한국 고속·간선 노선');
const krRailTracks = await store.rail('kr', 'tracks');
ok(krRailTracks.tracks.length > 100 && krRailTracks.tracks.some((t) => t.tier === 'hs'), '한국 철도 선로');
const krSubNets = await store.subway('kr', 'networks');
ok(krSubNets.networks.length === 5 && krSubNets.networks[0].lines.some((l) => l.stdCodes?.length), '한국 도시철도 5개 권역(공식 노선코드 포함)');
const krSubSt = await store.subway('kr');
ok(krSubSt.stations.length > 700 && krSubSt.stations.some((s) => s.name === '서울' && s.transfer && s.codes), '한국 도시철도역(환승·공식역번호 포함)');
const krSubTracks = await store.subway('kr', 'tracks');
ok(krSubTracks.tracks.length > 100, '한국 도시철도 선로');
const krSubSched = await store.subway('kr', 'schedules');
ok(krSubSched.lineCount >= 30 && krSubSched.edgeCount >= 2000, `한국 도시철도 운행요약(${krSubSched.lineCount}노선 · ${krSubSched.edgeCount}구간)`);
const krBus = await store.bus('kr');
ok(krBus.terminals.length > 400 && krBus.terminals.some((t) => t.name.includes('동서울') && t.expressId), '한국 버스터미널(TAGO ID 포함)');
const krBusIC = await store.bus('kr', 'intercity');
ok(krBusIC.routes.length >= 150, `한국 고속·시외버스 노선(${krBusIC.routeCount}개)`);
const krBusAir = await store.bus('kr', 'airport');
ok(krBusAir.routes.length >= 200 && krBusAir.airports?.CJU?.length > 20, `한국 공항버스 노선(${krBusAir.count}개)`);
const krStopIdx = await store.busStops('kr');
ok(krStopIdx.cityCount >= 150 && krStopIdx.totalStops >= 200000, `전국 시내버스 정류장 인덱스(${krStopIdx.cityCount}도시 · ${krStopIdx.totalStops}정류장)`);
const sampleCity = krStopIdx.cities.find((c) => c.name.includes('서울')) ?? krStopIdx.cities[0];
const cityStops = await store.busStops('kr', sampleCity.code);
ok(cityStops.code === sampleCity.code && cityStops.stops.length === sampleCity.count, `도시별 시내버스 정류장 온디맨드 로드(${sampleCity.name} ${cityStops.count}개)`);
const krParkIdx = await store.parking('kr');
ok(krParkIdx.provinceCount === 17 && krParkIdx.totalCount >= 18000, `전국 주차장 17개 시도 인덱스(${krParkIdx.totalCount}곳)`);
const seoulPark = await store.parking('kr', '11');
ok(seoulPark.code === '11' && seoulPark.lots.length > 500 && seoulPark.lots.some((p) => p.div === 'public' && p.rate?.baseWon >= 0), `시도별 주차장 온디맨드 로드(서울 ${seoulPark.count}곳)`);
ok((await store.country('kr', 'missing/file.json')) === null, '없는 파일 경로는 null');
const notReady = await throwsAsync(() => store.rail('de'));
ok(notReady instanceof TransitNotReady && notReady.code === 'not-ready' && notReady.country === 'de', '준비 안 된 나라(de)는 TransitNotReady');

// ── 2-b) 다국가 확장(일본 jp · 대만 tw · 태국 th) ──
const jpAir = await store.air('jp');
ok(jpAir.airports.length >= 60 && jpAir.airports.some((a) => a.iata === 'HND' && a.name.includes('하네다')), `일본 공항 마스터(${jpAir.count}곳)`);
const jpRail = await store.rail('jp');
ok(jpRail.stations.length >= 5000 && jpRail.stations.some((s) => s.name === '東京' && s.types.includes('highspeed') && s.regionCode === 'jp13'), `일본 철도역(${jpRail.count}역 · 신칸센 · jp13)`);
const jpRailLines = await store.rail('jp', 'lines');
ok(jpRailLines.lines.length === 8 && jpRailLines.lines.some((l) => l.id === 'jp-shinkansen-tokaido'), '일본 신칸센 8개 노선');
const jpSub = await store.subway('jp');
ok(jpSub.stations.length >= 800, `일본 도시철도역(${jpSub.count}역)`);
const jpBus = await store.bus('jp');
ok(jpBus.terminals.length >= 500, `일본 버스터미널(${jpBus.count}곳)`);
const jpParkIdx = await store.parking('jp');
ok(jpParkIdx.provinceCount === 47 && jpParkIdx.totalCount >= 20000, `일본 47개 도도부현 주차장 인덱스(${jpParkIdx.totalCount}곳)`);
const tokyoPark = await store.parking('jp', 'jp13');
ok(tokyoPark.code === 'jp13' && tokyoPark.lots.length >= 1000, `도쿄도(jp13) 주차장 지연 로드(${tokyoPark.count}곳)`);

const twRail = await store.rail('tw');
ok(twRail.stations.length >= 200 && twRail.stations.some((s) => s.types.includes('highspeed') && /台北|臺北/.test(s.name)), `대만 철도역(${twRail.count}역 · 고속철도)`);
const twSub = await store.subway('tw');
ok(twSub.stations.length >= 200, `대만 도시철도역(${twSub.count}역)`);
const twParkIdx = await store.parking('tw');
ok(twParkIdx.provinceCount === 22 && twParkIdx.totalCount >= 3000, `대만 22개 행정구역 주차장 인덱스(${twParkIdx.totalCount}곳)`);

const thAir = await store.air('th');
ok(thAir.airports.length >= 30 && thAir.airports.some((a) => a.iata === 'BKK'), `태국 공항 마스터(${thAir.count}곳)`);
const thSub = await store.subway('th');
ok(thSub.stations.length >= 150, `태국 도시철도역(${thSub.count}역)`);
const thParkIdx = await store.parking('th');
ok(thParkIdx.provinceCount >= 50 && thParkIdx.totalCount >= 300, `태국 광역별 주차장 인덱스(${thParkIdx.totalCount}곳)`);

// ── 3) SHA-256 hash 검사 ──
const s3 = server();
const g3 = createTransitStore({ base: BASE, fetchImpl: s3.fetch, cachesImpl: memoryCaches(), connection: conn('wifi'), retryAfterMs: 0 });
s3.override.set('countries/kr/bus/terminals.json', '{"v":1,"terminals":[]}');
const broken = await throwsAsync(() => g3.bus('kr'));
ok(broken && /목록과 다릅니다/.test(broken.message), '받은 파일 hash가 다르면 오류(저장 안 함)');
s3.override.delete('countries/kr/bus/terminals.json');
ok((await g3.bus('kr')).terminals.length > 400, '정상 파일로 다시 받으면 성공');

// ── 4) 미리 받기와 「지금 받기」(lazy 시내버스 정류장 161 + 시도별 주차장 17은 기본 제외) ──
const s4 = server();
const g4 = createTransitStore({ base: BASE, fetchImpl: s4.fetch, cachesImpl: memoryCaches(), connection: conn('cellular'), pc: false });
g4.want([{ global: true }, { country: 'kr', categories: ['air', 'rail', 'subway', 'bus', 'parking'] }]);
let st = await g4.prefetchState();
ok(st.auto === false && st.offer && st.pending.files === 16, `모바일 데이터: 핵심 16개 대기(lazy 제외, ${st.pending.files}개)`);
const r0 = await g4.run();
ok(r0.done === 0, '정책이 허락하지 않으면 run()은 받지 않음');
const r1 = await g4.downloadNow();
st = await g4.prefetchState();
ok(r1.done === 16 && st.pending.files === 0, `「지금 받기」로 핵심 16개 모두 받음(${r1.done}개)`);

// 특정 도시 시내버스 정류장 + 특정 시도 주차장만 선택 추가 미리 받기
g4.want([{ global: true }, { country: 'kr', categories: ['air', 'rail', 'subway', 'bus', 'parking'], busStops: [sampleCity.code], parking: ['11'] }]);
st = await g4.prefetchState();
ok(st.pending.files === 2, `지정 도시 정류장 1 + 시도 주차장 1 추가 대기(${st.pending.files}개)`);
const rCity = await g4.downloadNow();
ok(rCity.done === 2, '지정 도시 정류장 + 시도 주차장 받기 완료');

// ── 5) 새 판 갱신 및 오프라인 폴백 ──
const cat = await store.catalog();
const krEntry = cat.countries.kr;
const manifestText = fs.readFileSync(path.join(ROOT, krEntry.manifest), 'utf8');
const m = JSON.parse(manifestText);
const updatedAir = JSON.stringify({ ...krAir, airports: krAir.airports.slice(0, 2) });
const fAir = m.files.find((f) => f.file === 'air/airports.json');
fAir.hash = await sha16(updatedAir);
const newPackHash = await packHash(m);
const newCatalog = { ...cat, countries: { ...cat.countries, kr: { ...krEntry, hash: newPackHash } } };
srv.override.set('catalog.json', JSON.stringify(newCatalog));
srv.override.set(krEntry.manifest, JSON.stringify(m));
srv.override.set('countries/kr/air/airports.json', updatedAir);
await store.catalog({ force: true });
ok((await store.air('kr')).airports.length === 2, '목록 hash가 바뀌면 새 판 받음');
srv.override.clear();

const shared = memoryCaches();
const a1 = createTransitStore({ base: BASE, fetchImpl: srv.fetch, cachesImpl: shared, connection: conn('wifi') });
await a1.air('kr');
srv.offline = true;
const a2 = createTransitStore({ base: BASE, fetchImpl: srv.fetch, cachesImpl: shared, connection: conn('none') });
ok((await a2.air('kr')).airports.length === 15, '오프라인에서도 저장한 목록 · 파일 사용');
const freshOffline = createTransitStore({ base: BASE, fetchImpl: srv.fetch, cachesImpl: memoryCaches(), connection: conn('none') });
ok((await throwsAsync(() => freshOffline.air('kr'))) !== null, '저장본 없는 오프라인은 오류');
srv.offline = false;

// ── 6) 동시 요청 중복 방지 · 메모리 재사용 · 실패 기억 · online 복구 ──
const s6 = server();
const online = new EventTarget();
const g6 = createTransitStore({ base: BASE, fetchImpl: s6.fetch, cachesImpl: memoryCaches(), connection: conn('wifi'), onlineTarget: online });
await g6.catalog();
let before = s6.log.length;
const [rA, rB] = await Promise.all([g6.rail('kr'), g6.rail('kr')]);
const once = s6.log.slice(before);
ok(rA === rB && once.filter((p) => p === 'countries/kr/rail/stations.json').length === 1 && once.filter((p) => p === 'countries/kr/manifest.json').length === 1, '동시 요청은 한 번만 fetch');
before = s6.log.length;
ok((await g6.rail('kr')) === rA && s6.log.length === before, '읽은 자료는 메모리에서 재사용');

s6.fail.add('countries/kr/bus/terminals.json');
const f1 = await throwsAsync(() => g6.bus('kr'));
s6.fail.delete('countries/kr/bus/terminals.json');
before = s6.log.length;
const f2 = await throwsAsync(() => g6.bus('kr'));
ok(f1 && f2 && s6.log.length === before, '실패한 파일은 30초 동안 다시 묻지 않음');
online.dispatchEvent(new Event('online'));
ok((await g6.bus('kr')).terminals.length > 400, 'online 이벤트 시 즉시 재시도 성공');

// ── 7) 자동 받기(1개씩) → 「지금 받기」(4개씩) 병렬 전환 ──
const s7 = server();
s7.delay = 10;
const g7 = createTransitStore({ base: BASE, fetchImpl: s7.fetch, cachesImpl: memoryCaches(), connection: conn('wifi') });
g7.want([{ global: true }, { country: 'kr' }]);
await g7.catalog();
const auto = g7.run();
await new Promise((r) => setTimeout(r, 25));
const solo = s7.maxInflight;
const now = g7.downloadNow();
const r7 = await now;
ok(now === auto && solo === 1 && s7.maxInflight >= 2 && s7.maxInflight <= 4 && r7.left === 0 && r7.done === 16, `저절로 받기(1) → 「지금 받기」(4) 전환(${solo} → ${s7.maxInflight}, ${r7.done}개)`);

// ── 8) 저장 용량 조회 · 묶음 삭제 · 전체 초기화 ──
const use = await g4.usage();
ok(use.some((u) => u.key === 'kr' && u.name === '대한민국' && u.files >= 8), '저장한 자료: 대한민국');
ok(use.some((u) => u.key === 'global' && u.name === '전 세계 공항'), '저장한 자료: 전 세계 공항');
const removed = await g4.remove('kr');
ok(removed >= 8 && !(await g4.usage()).some((u) => u.key === 'kr'), '대한민국 묶음 삭제');
ok((await g4.remove('catalog')) === 0, '자료 목록(catalog)은 개별 삭제 보호');
await g4.clear();
await g4.prefetchState();
ok((await g4.usage()).some((u) => u.key === 'catalog'), '모두 지운 뒤에도 자료 목록은 다시 저장');

console.log(`통과 ${pass} · 실패 ${fails.length}`);
if (fails.length) {
  console.log(fails.map((f) => `  실패: ${f}`).join('\n'));
  process.exit(1);
}
