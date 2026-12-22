/**
 * OSM 추출본(.osm.pbf)에서 철도 · 도시철도 · 버스터미널 자료를 읽는다.
 * 외부 도구 없이 Node.js 내장 모듈(fs · zlib)만으로 protobuf 블록을 해석한다.
 * geo/tools/roads-pbf.mjs의 2-pass PBF 파서 구조를 확장해 Node 태그(DenseNodes keys_vals), Way, Relation까지 읽는다.
 *
 * 읽는 대상:
 * - 정거장 · 터미널 노드(Node / DenseNodes): railway=station|halt, amenity=bus_station, public_transport=station, station=subway|light_rail|monorail|train
 * - 선로 · 건물 Way: railway=rail|subway|light_rail|monorail|narrow_gauge|tram 또는 정거장/터미널 면적(way)
 * - 노선 · 환승 Relation: type=route (route=train|railway|subway|light_rail|monorail|tram), type=route_master,
 *   public_transport=stop_area, 정거장/터미널 multipolygon · site
 *
 * 추출본: Geofabrik(download.geofabrik.de) south-korea. © OpenStreetMap contributors, ODbL 1.0
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

const SHARDS = 16;
const shardIdx = (id) => ((id % SHARDS) + SHARDS) % SHARDS;
class ShardedSet {
  constructor() { this.s = Array.from({ length: SHARDS }, () => new Set()); }
  add(k) { this.s[shardIdx(k)].add(k); }
  has(k) { return this.s[shardIdx(k)].has(k); }
  clear() { for (const x of this.s) x.clear(); }
  get size() { let n = 0; for (const x of this.s) n += x.size; return n; }
}
class ShardedMap {
  constructor() { this.m = Array.from({ length: SHARDS }, () => new Map()); }
  set(k, v) { this.m[shardIdx(k)].set(k, v); }
  get(k) { return this.m[shardIdx(k)].get(k); }
  clear() { for (const x of this.m) x.clear(); }
  get size() { let n = 0; for (const x of this.m) n += x.size; return n; }
}

/* ---------- protobuf 읽기 ---------- */
let buf;
let pos = 0;
const varint = () => {
  let r = 0, s = 1, b;
  do { b = buf[pos++]; r += (b & 127) * s; s *= 128; } while (b & 128);
  return r;
};
const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const int64 = (n) => (n >= 2 ** 63 ? n - 2 ** 64 : n);

function each(start, end, f) {
  pos = start;
  while (pos < end) {
    const key = varint();
    const no = Math.floor(key / 8);
    const wt = key % 8;
    if (wt === 0) {
      const v = varint();
      const back = pos;
      f(no, v, -1, -1);
      pos = back;
    } else if (wt === 2) {
      const len = varint();
      const s = pos;
      pos += len;
      const back = pos;
      f(no, 0, s, s + len);
      pos = back;
    } else if (wt === 1) pos += 8;
    else if (wt === 5) pos += 4;
    else throw new Error(`읽지 못하는 protobuf 형식 ${wt}`);
  }
}

const packed = (s, e, f) => {
  pos = s;
  while (pos < e) f(varint());
};

function* blobs(file) {
  const fd = fs.openSync(file, 'r');
  const len4 = Buffer.alloc(4);
  let off = 0;
  try {
    for (;;) {
      if (fs.readSync(fd, len4, 0, 4, off) < 4) break;
      const hl = len4.readUInt32BE(0);
      off += 4;
      const hb = Buffer.alloc(hl);
      fs.readSync(fd, hb, 0, hl, off);
      off += hl;
      let type = '';
      let size = 0;
      buf = hb;
      each(0, hl, (no, v, s, e) => {
        if (no === 1) type = hb.toString('utf8', s, e);
        else if (no === 3) size = v;
      });
      const bb = Buffer.alloc(size);
      fs.readSync(fd, bb, 0, size, off);
      off += size;
      if (type !== 'OSMData' && type !== 'OSMHeader') continue;
      let raw = null;
      let z = null;
      buf = bb;
      each(0, size, (no, _v, s, e) => {
        if (no === 1) raw = bb.subarray(s, e);
        else if (no === 3) z = bb.subarray(s, e);
        else if (no >= 4 && no <= 7) throw new Error('zlib가 아닌 압축 블록은 읽지 못합니다');
      });
      yield { type, data: raw ?? zlib.inflateSync(z) };
    }
  } finally {
    fs.closeSync(fd);
  }
}

function blockHead(data) {
  buf = data;
  const head = { strings: [], groups: [], gran: 100, latOff: 0, lonOff: 0 };
  each(0, data.length, (no, v, s, e) => {
    if (no === 1) head.strings.push([s, e]);
    else if (no === 2) head.groups.push([s, e]);
    else if (no === 17) head.gran = v;
    else if (no === 19) head.latOff = int64(v);
    else if (no === 20) head.lonOff = int64(v);
  });
  head.groups = head.groups.map(([s, e]) => {
    pos = s;
    return { s, e, kind: s < e ? Math.floor(varint() / 8) : 0 };
  });
  return head;
}

function readStrings(data, head) {
  const table = [];
  if (!head.strings.length) return table;
  buf = data;
  each(head.strings[0][0], head.strings[0][1], (no, _v, s, e) => {
    if (no === 1) table.push(data.toString('utf8', s, e));
  });
  return table;
}

function headerTime(data) {
  buf = data;
  let t = null;
  each(0, data.length, (no, v) => {
    if (no === 32) t = int64(v);
  });
  return t === null ? null : new Date(t * 1000).toISOString().replace('.000Z', 'Z');
}

/* ---------- 교통 필터 정의 ---------- */
const RAIL_STATION_VALS = new Set(['station', 'halt']);
const STATION_SUBTYPE_VALS = new Set(['subway', 'light_rail', 'monorail', 'train']);
const TRACK_RAIL_VALS = new Set(['rail', 'subway', 'light_rail', 'monorail', 'narrow_gauge', 'tram']);
const TRANSIT_ROUTE_VALS = new Set(['train', 'railway', 'subway', 'light_rail', 'monorail', 'tram']);
const MEM_TYPES = ['n', 'w', 'r'];
const PRIVATE_ACCESS = new Set(['private', 'customers', 'residents', 'no', 'permit', 'employees', 'delivery']);

function isPublicParkingTags(tags) {
  if (tags.amenity !== 'parking') return false;
  if (tags.access && PRIVATE_ACCESS.has(tags.access)) return false;
  if (tags.parking === 'street_side' && !tags.name && tags.fee !== 'yes') return false;
  const cap = Number(tags.capacity) || 0;
  return Boolean(tags.name || tags['name:ko'] || tags['name:en'] || tags.operator || tags.fee === 'yes' || cap >= 20);
}

function isTransitStationTags(tags) {
  if (RAIL_STATION_VALS.has(tags.railway)) return true;
  if (tags.amenity === 'bus_station') return true;
  if (tags.public_transport === 'station') return true;
  if (STATION_SUBTYPE_VALS.has(tags.station)) return true;
  return false;
}

function isTrackWayTags(tags) {
  return TRACK_RAIL_VALS.has(tags.railway);
}

function isTransitRelationTags(tags) {
  if (tags.type === 'route' && TRANSIT_ROUTE_VALS.has(tags.route)) return true;
  if (tags.type === 'route_master' && TRANSIT_ROUTE_VALS.has(tags.route_master)) return true;
  if (tags.type === 'public_transport' && (tags.public_transport === 'stop_area' || tags.public_transport === 'stop_area_group')) return true;
  if ((tags.type === 'multipolygon' || tags.type === 'site') && isTransitStationTags(tags)) return true;
  return false;
}

const r6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * OSM PBF 파일에서 철도 · 도시철도 · 버스터미널 관련 노드, 웨이(선로/건물), 릴레이션을 추출한다.
 * 반환: {
 *   time, blocks,
 *   nodes: [{ id, lon, lat, tags }],        // 정거장 · 터미널 노드
 *   stationWays: [{ id, lon, lat, tags }],  // 면적으로 매핑된 정거장 · 터미널(중심점 계산 완료)
 *   trackWays: [{ id, tags, pts }],         // 철도 · 도시철도 선로 polyline (pts: [[lon, lat], ...])
 *   relations: [{ id, tags, members }],     // 노선 · stop_area · multipolygon 릴레이션
 *   nodeCoords: Map<id, [lon, lat]>         // 릴레이션/웨이 참조 노드 좌표
 * }
 */
export function readTransitPbf(file, { log = console.log, includeParking = false } = {}) {
  const t0 = Date.now();
  let nBlocks = 0;
  let time = null;

  const nodes = [];
  const rawStationWays = [];
  const rawTrackWays = [];
  const parkingNodes = [];
  const rawParkingWays = [];
  const relations = [];
  const needNodes = new ShardedSet();

  /* ---------- ① 1차 스캔: 교통 노드, 선로/정거장 웨이, 교통 릴레이션 ---------- */
  for (const { type, data } of blobs(file)) {
    if (type === 'OSMHeader') {
      time = headerTime(data);
      continue;
    }
    nBlocks++;
    const head = blockHead(data);
    const hasNodes = head.groups.some((g) => g.kind === 1 || g.kind === 2);
    const hasWays = head.groups.some((g) => g.kind === 3);
    const hasRels = head.groups.some((g) => g.kind === 4);
    if (!hasNodes && !hasWays && !hasRels) continue;

    const table = readStrings(data, head);
    const idx = (s) => table.indexOf(s);
    const kRailway = idx('railway');
    const kAmenity = idx('amenity');
    const kPT = idx('public_transport');
    const kStation = idx('station');
    const kType = idx('type');
    const kRoute = idx('route');
    const kRouteMaster = idx('route_master');

    const { gran, latOff, lonOff } = head;

    // 빠른 정수 매칭 집합 (노드 · 웨이 사전 필터)
    const nodeMatch = new Map(); // keyIdx -> Set<valIdx>
    const addMatch = (map, k, vals) => {
      if (k < 0) return;
      const set = new Set();
      for (const v of vals) {
        const vi = idx(v);
        if (vi >= 0) set.add(vi);
      }
      if (set.size) map.set(k, set);
    };
    addMatch(nodeMatch, kRailway, RAIL_STATION_VALS);
    addMatch(nodeMatch, kAmenity, includeParking ? ['bus_station', 'parking'] : ['bus_station']);
    addMatch(nodeMatch, kPT, ['station']);
    addMatch(nodeMatch, kStation, STATION_SUBTYPE_VALS);

    const wayMatch = new Map();
    addMatch(wayMatch, kRailway, [...RAIL_STATION_VALS, ...TRACK_RAIL_VALS]);
    addMatch(wayMatch, kAmenity, includeParking ? ['bus_station', 'parking'] : ['bus_station']);
    addMatch(wayMatch, kPT, ['station']);
    addMatch(wayMatch, kStation, STATION_SUBTYPE_VALS);

    const relTypeVals = new Set();
    if (kType >= 0) {
      for (const v of ['route', 'route_master', 'public_transport', 'multipolygon', 'site']) {
        const vi = idx(v);
        if (vi >= 0) relTypeVals.add(vi);
      }
    }

    buf = data;
    for (const g of head.groups) {
      /* --- DenseNodes (kind = 2) --- */
      if (g.kind === 2 && nodeMatch.size > 0) {
        each(g.s, g.e, (no, _v, ds, de) => {
          if (no !== 2) return;
          let I = null, LA = null, LO = null, KV = null;
          each(ds, de, (n2, _v2, s2, e2) => {
            if (n2 === 1) I = [s2, e2];
            else if (n2 === 8) LA = [s2, e2];
            else if (n2 === 9) LO = [s2, e2];
            else if (n2 === 10) KV = [s2, e2];
          });
          if (!I || !LA || !LO || !KV || KV[0] >= KV[1]) return;
          let id = 0, lat = 0, lon = 0;
          let p1 = I[0], p2 = LA[0], p3 = LO[0], pk = KV[0];
          const kvEnd = KV[1];
          while (p1 < I[1]) {
            pos = p1; id += zigzag(varint()); p1 = pos;
            pos = p2; lat += zigzag(varint()); p2 = pos;
            pos = p3; lon += zigzag(varint()); p3 = pos;
            if (pk >= kvEnd) continue;
            const tagStart = pk;
            let hit = false;
            pos = pk;
            while (pos < kvEnd) {
              const k = varint();
              if (k === 0) { pk = pos; break; }
              const v = varint();
              if (!hit) {
                const allowed = nodeMatch.get(k);
                if (allowed && allowed.has(v)) hit = true;
              }
            }
            if (hit) {
              const tags = {};
              pos = tagStart;
              while (pos < pk) {
                const k = varint();
                if (k === 0) break;
                const v = varint();
                tags[table[k]] = table[v];
              }
              const lonVal = r6(1e-9 * (lonOff + gran * lon));
              const latVal = r6(1e-9 * (latOff + gran * lat));
              if (isTransitStationTags(tags)) {
                nodes.push({ id, lon: lonVal, lat: latVal, tags });
              } else if (includeParking && isPublicParkingTags(tags)) {
                parkingNodes.push({ id, lon: lonVal, lat: latVal, tags });
              }
            }
          }
        });
      }

      /* --- Node (kind = 1) --- */
      if (g.kind === 1 && nodeMatch.size > 0) {
        each(g.s, g.e, (no, _v, ns, ne) => {
          if (no !== 1) return;
          let id = 0, lat = 0, lon = 0, keys = null, vals = null;
          each(ns, ne, (n2, v2, s2, e2) => {
            if (n2 === 1) id = zigzag(v2);
            else if (n2 === 2) keys = [s2, e2];
            else if (n2 === 3) vals = [s2, e2];
            else if (n2 === 8) lat = zigzag(v2);
            else if (n2 === 9) lon = zigzag(v2);
          });
          if (!keys || !vals) return;
          const ks = [], vs = [];
          packed(keys[0], keys[1], (k) => ks.push(k));
          packed(vals[0], vals[1], (v) => vs.push(v));
          let hit = false;
          for (let i = 0; i < ks.length; i++) {
            const allowed = nodeMatch.get(ks[i]);
            if (allowed && allowed.has(vs[i])) { hit = true; break; }
          }
          if (!hit) return;
          const tags = {};
          for (let i = 0; i < ks.length; i++) tags[table[ks[i]]] = table[vs[i]];
          const lonVal = r6(1e-9 * (lonOff + gran * lon));
          const latVal = r6(1e-9 * (latOff + gran * lat));
          if (isTransitStationTags(tags)) {
            nodes.push({ id, lon: lonVal, lat: latVal, tags });
          } else if (includeParking && isPublicParkingTags(tags)) {
            parkingNodes.push({ id, lon: lonVal, lat: latVal, tags });
          }
        });
      }

      /* --- Way (kind = 3) --- */
      if (g.kind === 3 && wayMatch.size > 0) {
        each(g.s, g.e, (no, _v, ws, we) => {
          if (no !== 3) return;
          let id = 0, keys = null, vals = null, refs = null;
          each(ws, we, (n2, v2, s2, e2) => {
            if (n2 === 1) id = v2;
            else if (n2 === 2) keys = [s2, e2];
            else if (n2 === 3) vals = [s2, e2];
            else if (n2 === 8) refs = [s2, e2];
          });
          if (!keys || !vals || !refs) return;
          const ks = [], vs = [];
          packed(keys[0], keys[1], (k) => ks.push(k));
          packed(vals[0], vals[1], (v) => vs.push(v));
          let hit = false;
          for (let i = 0; i < ks.length; i++) {
            const allowed = wayMatch.get(ks[i]);
            if (allowed && allowed.has(vs[i])) { hit = true; break; }
          }
          if (!hit) return;
          const tags = {};
          for (let i = 0; i < ks.length; i++) tags[table[ks[i]]] = table[vs[i]];
          const isSt = isTransitStationTags(tags);
          const isTr = isTrackWayTags(tags);
          const isPk = includeParking && !isSt && !isTr && isPublicParkingTags(tags);
          if (!isSt && !isTr && !isPk) return;
          const ids = [];
          let r = 0;
          if (isPk) {
            // 주차장 면적은 대표 1노드만 참조해 메모리 절약
            let firstRef = null;
            packed(refs[0], refs[1], (d) => {
              r += zigzag(d);
              if (firstRef === null) firstRef = r;
            });
            if (firstRef !== null) {
              needNodes.add(firstRef);
              rawParkingWays.push({ id, tags, ref: firstRef });
            }
          } else {
            packed(refs[0], refs[1], (d) => { r += zigzag(d); ids.push(r); needNodes.add(r); });
            if (isSt) rawStationWays.push({ id, tags, refs: ids });
            if (isTr) rawTrackWays.push({ id, tags, refs: ids });
          }
        });
      }

      /* --- Relation (kind = 4) --- */
      if (g.kind === 4 && relTypeVals.size > 0) {
        each(g.s, g.e, (no, _v, rs, re) => {
          if (no !== 4) return;
          let id = 0, keys = null, vals = null, roles = null, memids = null, types = null;
          each(rs, re, (n2, v2, s2, e2) => {
            if (n2 === 1) id = v2;
            else if (n2 === 2) keys = [s2, e2];
            else if (n2 === 3) vals = [s2, e2];
            else if (n2 === 8) roles = [s2, e2];
            else if (n2 === 9) memids = [s2, e2];
            else if (n2 === 10) types = [s2, e2];
          });
          if (!keys || !vals) return;
          const ks = [], vs = [];
          packed(keys[0], keys[1], (k) => ks.push(k));
          packed(vals[0], vals[1], (v) => vs.push(v));
          // 빠른 type 검사
          const ti = ks.indexOf(kType);
          if (ti < 0 || !relTypeVals.has(vs[ti])) return;
          // route/route_master 사전 거르기
          if (kRoute >= 0) {
            const ri = ks.indexOf(kRoute);
            if (ri >= 0 && !TRANSIT_ROUTE_VALS.has(table[vs[ri]])) return;
          }
          if (kRouteMaster >= 0) {
            const rmi = ks.indexOf(kRouteMaster);
            if (rmi >= 0 && !TRANSIT_ROUTE_VALS.has(table[vs[rmi]])) return;
          }
          const tags = {};
          for (let i = 0; i < ks.length; i++) tags[table[ks[i]]] = table[vs[i]];
          if (!isTransitRelationTags(tags)) return;

          const roleList = [], memList = [], typeList = [];
          if (roles) packed(roles[0], roles[1], (v) => roleList.push(table[v] ?? ''));
          if (memids) {
            let m = 0;
            packed(memids[0], memids[1], (d) => { m += zigzag(d); memList.push(m); });
          }
          if (types) packed(types[0], types[1], (v) => typeList.push(MEM_TYPES[v] ?? 'n'));

          const members = [];
          for (let i = 0; i < memList.length; i++) {
            const mt = typeList[i] ?? 'n';
            const ref = memList[i];
            const role = roleList[i] ?? '';
            members.push({ type: mt, ref, role });
            if (mt === 'n') needNodes.add(ref);
          }
          relations.push({ id, tags, members });
        });
      }
    }
  }
  log(`  ① 블록 ${nBlocks}개 · 정거장/터미널 노드 ${nodes.length}개 · 면적 ${rawStationWays.length}개 · 선로 ${rawTrackWays.length}개 · 주차장 ${parkingNodes.length + rawParkingWays.length}개 · 릴레이션 ${relations.length}개 · 필요 노드 ${needNodes.size}개 (${((Date.now() - t0) / 1000).toFixed(1)}초)`);

  /* ---------- ② 2차 스캔: 필요한 노드 좌표 모으기 ---------- */
  const loc = new ShardedMap();
  for (const n of nodes) {
    if (needNodes.has(n.id)) loc.set(n.id, [n.lon, n.lat]);
  }
  for (const { type, data } of blobs(file)) {
    if (type !== 'OSMData') continue;
    const head = blockHead(data);
    const { gran, latOff, lonOff } = head;
    const put = (id, lat, lon) => {
      if (needNodes.has(id)) loc.set(id, [r6(1e-9 * (lonOff + gran * lon)), r6(1e-9 * (latOff + gran * lat))]);
    };
    buf = data;
    for (const g of head.groups) {
      if (g.kind === 2) {
        each(g.s, g.e, (no, _v, ds, de) => {
          if (no !== 2) return;
          let I = null, LA = null, LO = null;
          each(ds, de, (n2, _v2, s2, e2) => {
            if (n2 === 1) I = [s2, e2];
            else if (n2 === 8) LA = [s2, e2];
            else if (n2 === 9) LO = [s2, e2];
          });
          if (!I || !LA || !LO) return;
          let id = 0, lat = 0, lon = 0;
          let p1 = I[0], p2 = LA[0], p3 = LO[0];
          while (p1 < I[1]) {
            pos = p1; id += zigzag(varint()); p1 = pos;
            pos = p2; lat += zigzag(varint()); p2 = pos;
            pos = p3; lon += zigzag(varint()); p3 = pos;
            put(id, lat, lon);
          }
        });
      } else if (g.kind === 1) {
        each(g.s, g.e, (no, _v, ns, ne) => {
          if (no !== 1) return;
          let id = 0, lat = 0, lon = 0;
          each(ns, ne, (n2, v2) => {
            if (n2 === 1) id = zigzag(v2);
            else if (n2 === 8) lat = zigzag(v2);
            else if (n2 === 9) lon = zigzag(v2);
          });
          put(id, lat, lon);
        });
      }
    }
  }
  log(`  ② 노드 좌표 ${loc.size}개 확인 (${((Date.now() - t0) / 1000).toFixed(1)}초)`);

  /* ---------- ③ 좌표 결합 ---------- */
  const stationWays = [];
  for (const w of rawStationWays) {
    let sx = 0, sy = 0, cnt = 0;
    const isClosed = w.refs.length > 2 && w.refs[0] === w.refs[w.refs.length - 1];
    const end = isClosed ? w.refs.length - 1 : w.refs.length;
    for (let i = 0; i < end; i++) {
      const p = loc.get(w.refs[i]);
      if (p) { sx += p[0]; sy += p[1]; cnt++; }
    }
    if (cnt > 0) stationWays.push({ id: w.id, lon: r6(sx / cnt), lat: r6(sy / cnt), tags: w.tags });
  }

  const trackWays = [];
  for (const w of rawTrackWays) {
    const pts = [];
    for (const ref of w.refs) {
      const p = loc.get(ref);
      if (p) pts.push(p);
    }
    if (pts.length >= 2) trackWays.push({ id: w.id, tags: w.tags, pts });
  }

  const nodeCoords = new Map();
  for (const r of relations) {
    for (const m of r.members) {
      if (m.type === 'n') {
        const p = loc.get(m.ref);
        if (p) nodeCoords.set(m.ref, p);
      }
    }
  }

  const parkingWays = [];
  for (const w of rawParkingWays) {
    const p = loc.get(w.ref);
    if (p) parkingWays.push({ id: w.id, lon: p[0], lat: p[1], tags: w.tags });
  }

  return { time, blocks: nBlocks, nodes, stationWays, trackWays, parkingNodes, parkingWays, relations, nodeCoords };
}
