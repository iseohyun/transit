/**
 * 정적 교통 자료 받기 — geo/client/geo-store.js와 같은 규칙을 따르는 브라우저 ES 모듈(의존성 없음).
 * 앱은 원본(OurAirports · Geofabrik · data.go.kr)이 아니라 transit 저장소의 catalog.json과 거기 적힌 파일만 받는다.
 *
 *   import { createTransitStore } from './transit-store.js';
 *   const transit = createTransitStore({
 *     base: TRANSIT_BASE,                        // 자료 저장소 주소(catalog.json이 있는 곳, GitHub Pages)
 *     getMode: () => settings.transitPrefetch,   // 'wifi' | 'always' | 'never' | null(아직 묻지 않음)
 *   });
 *   const airports = await transit.airports();            // 전 세계 공항 목록(global/airports.json)
 *   const krAir = await transit.air('kr');                // 한국 공항 마스터(countries/kr/air/airports.json)
 *   const krRail = await transit.rail('kr');              // 한국 철도역(countries/kr/rail/stations.json)
 *   const krRailTT = await transit.rail('kr', 'timetables'); // 한국 KTX·SRT·ITX 시간표
 *   const krLines = await transit.rail('kr', 'lines');    // 한국 고속·간선 노선(countries/kr/rail/lines.json)
 *   const krTracks = await transit.rail('kr', 'tracks');  // 한국 철도 선로(countries/kr/rail/tracks.json)
 *   const krSub = await transit.subway('kr');             // 한국 도시철도역(countries/kr/subway/stations.json)
 *   const krSubSc = await transit.subway('kr', 'schedules'); // 한국 도시철도 첫차·막차·역간 소요시간
 *   const krBus = await transit.bus('kr');                // 한국 버스터미널(countries/kr/bus/terminals.json)
 *   const krBusIC = await transit.bus('kr', 'intercity'); // 한국 고속·시외버스 노선·요금
 *   const krBusAir = await transit.bus('kr', 'airport');  // 한국 공항버스 노선
 *   const krAirSc = await transit.air('kr', 'schedules'); // 한국 국내·국제 정기 항공편
 *   const stopIdx = await transit.busStops('kr');         // 전국 시내버스 정류장 도시 목록
 *   const seoulStops = await transit.busStops('kr', '11');// 특정 도시 시내버스 정류장만 받기
 *   const parkIdx = await transit.parking('kr');          // 전국 주차장 17개 시도 목록
 *   const seoulPark = await transit.parking('kr', '11');  // 서울 공영·민영 주차장 + 요금표만 받기
 *   transit.want([{ global: true }, { country: 'kr', categories: ['air', 'rail', 'subway', 'bus', 'parking'], busStops: ['11'], parking: ['11'] }]);
 *   const st = await transit.prefetchState();
 *   await transit.downloadNow();
 *   await transit.usage(); await transit.remove('kr');
 *
 * 저장: Cache Storage(transit-v1). 파일마다 받은 판(hash)을 응답 머리에 함께 적고, 쓸 때 목록의 hash와 맞춘다.
 * 받은 파일은 SHA-256 앞 16자리가 목록과 같을 때만 저장한다(중간에 끊긴 파일 · 다른 판이 섞이지 않게).
 * 읽은 자료는 메모리에 두고 여러 곳이 함께 쓰므로, 돌려받은 자료를 고치지 않는다.
 */

export const CACHE_NAME = 'transit-v1';
const H_HASH = 'x-transit-hash';
const H_BYTES = 'x-transit-bytes';
const H_SAVED = 'x-transit-saved';
const HOUR = 3600 * 1000;

/**
 * 미리 받기를 지금 해도 되는지. 지금 필요한 파일은 이 판단과 상관없이 받는다.
 * mode: 'wifi'(Wi-Fi에서만) · 'always'(항상) · 'never'(미리 받지 않음) · null(아직 묻지 않음)
 */
export function prefetchPolicy({ mode = null, connection, pc = false } = {}) {
  const type = connection?.type;
  if (connection?.saveData) return { auto: false, reason: 'save-data', offer: true };
  if (mode === 'never') return { auto: false, reason: 'never', offer: true };
  if (type === 'none') return { auto: false, reason: 'offline' };
  if (mode === 'always') return { auto: true, reason: 'always' };
  if (type === 'wifi' || type === 'ethernet') return { auto: true, reason: 'wifi' };
  if (type === 'cellular' || type === 'bluetooth' || type === 'wimax') return { auto: false, reason: 'metered', offer: true };
  if (pc) return { auto: true, reason: 'pc' };
  if (mode === 'wifi') return { auto: false, reason: 'unknown-wifi', offer: true };
  return { auto: false, reason: 'unknown', ask: true, offer: true };
}

/** PC인지: userAgentData가 있으면 그 mobile 값, 없으면 주 입력이 마우스인지 */
export function detectPC(nav = globalThis.navigator, mm = globalThis.matchMedia) {
  if (typeof nav?.userAgentData?.mobile === 'boolean') return !nav.userAgentData.mobile;
  return mm ? !mm('(pointer: coarse)').matches : false;
}

/** SHA-256 앞 16자리(tools/catalog.mjs와 같은 셈) */
export async function sha16(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 묶음 hash: manifest의 「파일 이름:hash」를 줄로 이은 글의 sha16 */
export const packHash = (m) => sha16(m.files.map((f) => `${f.file}:${f.hash}`).join('\n'));

export class TransitNotReady extends Error {
  constructor(cc) {
    super(`${cc}: 준비 안 됨`);
    this.code = 'not-ready';
    this.country = cc;
  }
}

export function createTransitStore({
  base,
  getMode = () => null,
  cacheName = CACHE_NAME,
  fetchImpl = (...a) => fetch(...a),
  cachesImpl = globalThis.caches,
  connection = globalThis.navigator?.connection,
  pc = detectPC(),
  catalogMaxAgeMs = 12 * HOUR,
  retryAfterMs = 30 * 1000,
  memoryMaxBytes = 16 * 1024 * 1024,
  onlineTarget = globalThis,
  onChange = () => {},
} = {}) {
  if (!base) throw new Error('base(자료 저장소 주소)가 없습니다');
  const root = new URL(base, globalThis.location?.href).href.replace(/\/?$/, '/');
  const urlOf = (p) => new URL(p, root).href;
  const pathOf = (url) => url.slice(root.length).replace(/\?.*$/, '');

  let catalog = null;
  let catalogAt = 0;
  let catalogLoading = null;
  const manifests = new Map(); // manifest 경로 → { hash, m }
  const mem = new Map(); // 파일 경로 → { hash, data, bytes }
  let memBytes = 0;
  const loading = new Map(); // 「경로?v=hash」 → Promise
  const failed = new Map(); // 경로 → { at, err }
  let wants = [];
  let running = null;
  let forced = false;
  let abort = null;
  let boost = null;
  let timer = null;
  let persisted = false;
  const progress = { done: 0, total: 0, bytes: 0, errors: [] };

  const open = () => cachesImpl.open(cacheName);
  const policy = () => prefetchPolicy({ mode: getMode(), connection, pc });
  const dec = (buf) => new TextDecoder().decode(buf);
  const stored = (buf, head = {}) =>
    new Response(buf, { headers: { 'content-type': 'application/json', [H_SAVED]: new Date().toISOString(), [H_BYTES]: String(buf.byteLength), ...head } });

  /** 자료 목록: 앱을 열 때와 12시간마다 서버에 묻고, 연결이 없으면 저장한 목록을 쓴다 */
  function getCatalog({ force = false } = {}) {
    if (catalog && !force && Date.now() - catalogAt < catalogMaxAgeMs) return Promise.resolve(catalog);
    catalogLoading ??= (async () => {
      const c = await open();
      try {
        const res = await fetchImpl(urlOf('catalog.json'), { cache: 'no-cache' });
        if (!res.ok) throw new Error(`catalog.json: HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        catalog = JSON.parse(dec(buf));
        catalogAt = Date.now();
        await c.put(urlOf('catalog.json'), stored(buf));
      } catch (err) {
        const hit = await c.match(urlOf('catalog.json'));
        if (!hit) throw err;
        catalog = await hit.json();
        catalogAt = Date.now() - catalogMaxAgeMs + 60 * 1000;
      }
      return catalog;
    })().finally(() => { catalogLoading = null; });
    return catalogLoading;
  }

  async function get(path, hash, init) {
    const res = await fetchImpl(`${urlOf(path)}?v=${hash}`, init);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.arrayBuffer();
  }

  async function sameHash(path, hash, buf) {
    const got = await sha16(buf);
    if (got !== hash) throw new Error(`${path}: 받은 파일이 목록과 다릅니다(${got} ≠ ${hash})`);
  }

  function obtain(path, hash, check, use) {
    const key = `${path}?v=${hash}`;
    if (!loading.has(key)) {
      const p = (async () => {
        const c = await open();
        const url = urlOf(path);
        const hit = await c.match(url);
        if (hit && hit.headers.get(H_HASH) === hash) return use(await hit.arrayBuffer());
        const f = failed.get(path);
        if (f && Date.now() - f.at < retryAfterMs) {
          if (!hit) throw f.err;
        } else {
          try {
            const buf = await get(path, hash);
            await check(buf);
            await c.put(url, stored(buf, { [H_HASH]: hash }));
            failed.delete(path);
            onChange({ type: 'saved', path });
            return use(buf);
          } catch (err) {
            failed.set(path, { at: Date.now(), err });
            if (!hit) throw err;
          }
        }
        return hit.json();
      })().finally(() => loading.delete(key));
      loading.set(key, p);
    }
    return loading.get(key);
  }

  function forget(path) {
    const old = mem.get(path);
    if (old) {
      mem.delete(path);
      memBytes -= old.bytes;
    }
  }

  function keep(path, hash, buf) {
    const data = JSON.parse(dec(buf));
    forget(path);
    if (buf.byteLength <= memoryMaxBytes / 4) {
      mem.set(path, { hash, data, bytes: buf.byteLength });
      memBytes += buf.byteLength;
      for (const [k, v] of mem) {
        if (memBytes <= memoryMaxBytes) break;
        mem.delete(k);
        memBytes -= v.bytes;
      }
    }
    return data;
  }

  function load(path, hash) {
    const m = mem.get(path);
    if (m?.hash === hash) {
      mem.delete(path);
      mem.set(path, m);
      return Promise.resolve(m.data);
    }
    return obtain(path, hash, (buf) => sameHash(path, hash, buf), (buf) => keep(path, hash, buf));
  }

  function manifestOf(entry) {
    const known = manifests.get(entry.manifest);
    if (known?.hash === entry.hash) return Promise.resolve(known.m);
    return obtain(
      entry.manifest,
      entry.hash,
      async (buf) => {
        if ((await packHash(JSON.parse(dec(buf)))) !== entry.hash) {
          throw new Error(`${entry.manifest}: 자료 목록(catalog.json)과 맞지 않습니다`);
        }
      },
      (buf) => {
        const m = JSON.parse(dec(buf));
        manifests.set(entry.manifest, { hash: entry.hash, m });
        return m;
      },
    );
  }

  const dirOf = (entry) => entry.manifest.replace(/manifest\.json$/, '');

  async function countryEntry(cc) {
    const code = String(cc || '').toLowerCase();
    const cat = await getCatalog();
    const e = cat.countries?.[code];
    if (!e || e.status !== 'ready') throw new TransitNotReady(code);
    return e;
  }

  // ── 지금 필요한 것 ──

  /** 전 세계 공항 목록(global/airports.json) */
  async function airports() {
    const cat = await getCatalog();
    const item = cat.global?.items?.find((x) => x.kind === 'airports') ?? cat.global?.items?.[0];
    if (!item) throw new TransitNotReady('global');
    return load(item.path, item.hash);
  }

  /** 나라 묶음 안의 파일 하나(예: country('kr', 'rail/stations.json')) */
  async function country(cc, relPath) {
    const e = await countryEntry(cc);
    const m = await manifestOf(e);
    const norm = String(relPath || '').replace(/^\/+/, '');
    const f = m.files.find((x) => x.file === norm);
    return f ? load(dirOf(e) + f.file, f.hash) : null;
  }

  /** 편의 도우미: 공항(air), 철도(rail), 도시철도(subway), 버스(bus), 도시별 시내버스 정류장(busStops), 시도별 주차장(parking) */
  const air = (cc = 'kr', kind = 'airports') => country(cc, `air/${kind}.json`);
  const rail = (cc = 'kr', kind = 'stations') => country(cc, `rail/${kind}.json`);
  const subway = (cc = 'kr', kind = 'stations') => country(cc, `subway/${kind}.json`);
  const bus = (cc = 'kr', kind = 'terminals') => country(cc, `bus/${kind}.json`);
  const busStops = (cc = 'kr', cityCode = null) =>
    country(cc, cityCode ? `bus/stops/${String(cityCode).trim()}.json` : 'bus/stops/index.json');
  const parking = (cc = 'kr', regionCode = null) =>
    country(cc, regionCode ? `parking/${String(regionCode).trim()}.json` : 'parking/index.json');

  // ── 미리 받기 ──

  /**
   * 미리 받을 것을 알린다(바꿀 때마다 통째로).
   * 항목 예: { global: true } | { airports: true } | { country: 'kr', categories: ['air', 'rail', 'subway', 'bus'], files?: [...] }
   */
  function want(list) {
    wants = Array.isArray(list) ? list : [list];
    schedule();
  }

  async function plan() {
    const cat = await getCatalog();
    const c = await open();
    const todo = new Map();
    const add = async (p, f) => {
      if (todo.has(p)) return;
      const hit = await c.match(urlOf(p));
      if (!hit || hit.headers.get(H_HASH) !== f.hash) todo.set(p, { path: p, hash: f.hash, bytes: f.bytes, gz: f.gz });
    };
    for (const w of wants) {
      if ((w.global || w.airports) && cat.global?.items) {
        for (const f of cat.global.items) {
          if (w.airports && !w.global && f.kind !== 'airports') continue;
          await add(f.path, f);
        }
      }
      if (w.country) {
        const e = cat.countries?.[String(w.country).toLowerCase()];
        if (e?.status === 'ready') {
          const m = await manifestOf(e);
          const stopSet = Array.isArray(w.busStops) ? new Set(w.busStops.map((x) => String(x))) : null;
          const parkSet = Array.isArray(w.parking) ? new Set(w.parking.map((x) => String(x))) : null;
          for (const f of m.files) {
            if (w.files) {
              if (!w.files.includes(f.file)) continue;
            } else if (f.lazy) {
              // lazy 파일(도시별 버스정류장 · 시도별 주차장)은 categories에 명시하거나 busStops/parking에 코드를 적었을 때만 미리 받는다
              const byCat = Array.isArray(w.categories) && w.categories.includes(f.category);
              const byCity = stopSet && f.cityCode && stopSet.has(String(f.cityCode));
              const byRegion = parkSet && f.regionCode && parkSet.has(String(f.regionCode));
              if (!byCat && !byCity && !byRegion) continue;
            } else if (w.categories && !w.categories.includes(f.category)) {
              continue;
            }
            await add(dirOf(e) + f.file, f);
          }
        }
      }
    }
    return [...todo.values()];
  }

  async function prefetchState() {
    const p = policy();
    const todo = await plan();
    return {
      ...p,
      running: Boolean(running),
      forced,
      progress: { ...progress },
      pending: {
        files: todo.length,
        bytes: todo.reduce((s, t) => s + t.bytes, 0),
        gz: todo.reduce((s, t) => s + (t.gz ?? t.bytes), 0),
      },
    };
  }

  async function save(path, hash, init) {
    const c = await open();
    const url = urlOf(path);
    const hit = await c.match(url);
    if (hit && hit.headers.get(H_HASH) === hash) return;
    const buf = await get(path, hash, init);
    await sameHash(path, hash, buf);
    await c.put(url, stored(buf, { [H_HASH]: hash }));
    failed.delete(path);
    onChange({ type: 'saved', path });
  }

  function run({ force = false } = {}) {
    if (running) {
      if (force && !forced) {
        forced = true;
        boost?.();
      }
      return running;
    }
    forced = force;
    running = (async () => {
      if (!forced && !policy().auto) return { done: 0, left: null, reason: policy().reason };
      if (!persisted) {
        persisted = true;
        await globalThis.navigator?.storage?.persist?.().catch(() => {});
      }
      const todo = await plan();
      abort = new AbortController();
      Object.assign(progress, { done: 0, total: todo.length, bytes: 0, errors: [] });
      onChange({ type: 'start', total: todo.length });
      let next = 0;
      const worker = async (priority) => {
        while (next < todo.length) {
          if (abort.signal.aborted || (!forced && !policy().auto)) return;
          const t = todo[next++];
          try {
            await save(t.path, t.hash, { signal: abort.signal, priority });
            progress.done++;
            progress.bytes += t.bytes;
            onChange({ type: 'progress', ...progress });
          } catch (err) {
            if (abort.signal.aborted) return;
            progress.errors.push(`${t.path}: ${err.message}`);
          }
        }
      };
      const workers = [];
      const add = (n, priority) => {
        for (let i = 0; i < n; i++) workers.push(worker(priority));
      };
      add(forced ? 4 : 1, forced ? 'auto' : 'low');
      boost = () => add(3, 'auto');
      for (let i = 0; i < workers.length; i++) await workers[i];
      return { done: progress.done, left: todo.length - progress.done, errors: progress.errors };
    })().finally(() => {
      running = null;
      abort = null;
      boost = null;
      forced = false;
      onChange({ type: 'end', ...progress });
    });
    return running;
  }

  const downloadNow = () => run({ force: true });
  const stop = () => abort?.abort();

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => (globalThis.requestIdleCallback ?? ((f) => f()))(() => run().catch(() => {})), 1500);
  }
  connection?.addEventListener?.('change', () => {
    if (running && !forced && !policy().auto) abort?.abort();
    else if (!running) schedule();
  });
  onlineTarget?.addEventListener?.('online', () => {
    failed.clear();
    if (!running) schedule();
  });

  // ── 저장한 자료 ──

  const groupOf = (p) => (p.startsWith('countries/') ? p.split('/')[1] : p.split('/')[0].replace(/\.json$/, ''));

  async function usage() {
    const c = await open();
    const groups = new Map();
    for (const req of await c.keys()) {
      const key = groupOf(pathOf(req.url));
      const res = await c.match(req);
      const g = groups.get(key) ?? { key, files: 0, bytes: 0 };
      g.files++;
      g.bytes += Number(res?.headers.get(H_BYTES) || 0);
      groups.set(key, g);
    }
    const label = { global: '전 세계 공항', catalog: '자료 목록' };
    return [...groups.values()]
      .map((g) => ({ ...g, name: label[g.key] ?? catalog?.countries?.[g.key]?.name ?? g.key }))
      .sort((a, b) => b.bytes - a.bytes);
  }

  /** 묶음 하나를 지운다(나라 코드 · global). 자료 목록은 지우지 않는다 */
  async function remove(key) {
    if (key === 'catalog') return 0;
    const c = await open();
    let n = 0;
    for (const req of await c.keys()) if (groupOf(pathOf(req.url)) === key) n += (await c.delete(req)) ? 1 : 0;
    for (const p of [...mem.keys()]) if (groupOf(p) === key) forget(p);
    for (const mp of [...manifests.keys()]) if (groupOf(mp) === key) manifests.delete(mp);
    onChange({ type: 'removed', key, files: n });
    return n;
  }

  async function clear() {
    const ok = await cachesImpl.delete(cacheName);
    manifests.clear();
    mem.clear();
    memBytes = 0;
    failed.clear();
    catalogAt = 0;
    onChange({ type: 'cleared' });
    return ok;
  }

  return {
    catalog: getCatalog,
    airports,
    country,
    air,
    rail,
    subway,
    bus,
    busStops,
    parking,
    want,
    plan,
    prefetchState,
    downloadNow,
    run,
    stop,
    usage,
    remove,
    clear,
    policy,
  };
}
