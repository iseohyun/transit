/**
 * 범용 다국가 OSM 교통 DB 빌더 (OurAirports + Geofabrik OSM PBF → countries/<cc>/).
 *
 * 한국(kr)처럼 전용 공공데이터 파이프라인이 없는 나라나, 일본(jp) · 대만(tw) · 태국(th) · 유럽 등
 * 타국가 확장을 한 도구로 일관된 스키마로 생성한다.
 *
 * 생성 파일 (countries/<cc>/):
 *   - air/airports.json      : OurAirports 기반 해당 국가 민간 공항 목록 (한/영/현지어 · IATA/ICAO · 좌표)
 *   - rail/stations.json     : 고속철도(신칸센/THSR 등) · 간선 철도역 (한/영/현지어 · 고속 여부 · 노선 · 좌표)
 *   - rail/lines.json        : 주요 고속철도 · 공항철도 · OSM route=train 노선
 *   - rail/tracks.json       : 고속선(hs) · 주요 간선(main) 단순화 선로
 *   - subway/networks.json   : 도시철도 · 지하철 · 모노레일 · 경전철 노선 메타(OSM route 릴레이션 기반)
 *   - subway/stations.json   : 도시철도 역 (환승 · 노선 · 한/영/현지어 · 좌표)
 *   - subway/tracks.json     : 도시철도 단순화 선로
 *   - bus/terminals.json     : 고속 · 시외 버스터미널 (amenity=bus_station)
 *   - parking/index.json + parking/<region>.json (lazy: true) : 공용 · 주요 주차장 (geo 행정경계 있으면 광역별 분할)
 *   - manifest.json          : 파일별 bytes · gz · hash 및 출처(OurAirports + ODbL 1.0)
 *
 * 쓰는 법:
 *   node --max-old-space-size=6144 tools/build-country-osm.mjs jp
 *   node tools/build-country-osm.mjs tw th
 *   node tools/build-country-osm.mjs --countries jp,tw,th [--pbf <경로>] [--no-parking]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  SOURCES,
  cacheDir,
  countryNameKo,
  haversineM,
  listArg,
  parseArgs,
  parseCsv,
  polylineLengthM,
  readJson,
  roundTo,
  sha16,
  simplifyPolyline,
  slug,
  today,
  writeJson,
} from './lib.mjs';
import { readTransitPbf } from './transit-pbf.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const INCLUDE_PARKING = !args['no-parking'];
const codes = (listArg(args.countries) ?? args._).map((c) => c.toLowerCase());
if (!codes.length) {
  console.error('사용법: node tools/build-country-osm.mjs jp tw th [--no-parking]');
  process.exit(1);
}

/** 나라별 PBF 파일명 접두사 및 기본 설정 */
const COUNTRY_CFG = {
  jp: {
    prefix: 'japan',
    railTolM: 45,
    subTolM: 35,
    minRailTrackM: 800,
    minSubTrackM: 300,
    shinkansenLines: [
      { id: 'jp-shinkansen-tokaido', carrier: 'JR東海', name: '도카이도 신칸센', nameLocal: '東海道新幹線', color: '#0038A8', stations: ['東京', '品川', '新横浜', '小田原', '熱海', '三島', '新富士', '静岡', '掛川', '浜松', '豊橋', '三河安城', '名古屋', '岐阜羽島', '米原', '京都', '新大阪'] },
      { id: 'jp-shinkansen-sanyo', carrier: 'JR西日本', name: '산요 신칸센', nameLocal: '山陽新幹線', color: '#0072BC', stations: ['新大阪', '新神戸', '西明石', '姫路', '相生', '岡山', '新倉敷', '福山', '新尾道', '三原', '東広島', '広島', '新岩国', '徳山', '新山口', '厚狭', '新下関', '小倉', '博多'] },
      { id: 'jp-shinkansen-kyushu', carrier: 'JR九州', name: '큐슈 신칸센', nameLocal: '九州新幹線', color: '#E60012', stations: ['博多', '新鳥栖', '久留米', '筑後船小屋', '新大牟田', '新玉名', '熊本', '新八代', '新水俣', '出水', '川内', '鹿児島中央'] },
      { id: 'jp-shinkansen-nishikyushu', carrier: 'JR九州', name: '니시큐슈 신칸센', nameLocal: '西九州新幹線', color: '#E60012', stations: ['武雄温泉', '嬉野温泉', '新大村', '諫早', '長崎'] },
      { id: 'jp-shinkansen-tohoku', carrier: 'JR東日本', name: '도호쿠 신칸센', nameLocal: '東北新幹線', color: '#008000', stations: ['東京', '上野', '大宮', '小山', '宇都宮', '那須塩原', '新白河', '郡山', '福島', '白石蔵王', '仙台', '古川', 'くりこま高原', '一ノ関', '水沢江刺', '北上', '新花巻', '盛岡', 'いわて沼宮内', '二戸', '八戸', '七戸十和田', '新青森'] },
      { id: 'jp-shinkansen-hokkaido', carrier: 'JR北海道', name: '홋카이도 신칸센', nameLocal: '北海道新幹線', color: '#64B42D', stations: ['新青森', '奥津軽いまべつ', '木古内', '新函館北斗'] },
      { id: 'jp-shinkansen-joetsu', carrier: 'JR東日本', name: '조에쓰 신칸센', nameLocal: '上越新幹線', color: '#F15A22', stations: ['東京', '上野', '大宮', '熊谷', '本庄早稲田', '高崎', '上毛高原', '越後湯沢', '浦佐', '長岡', '燕三条', '新潟'] },
      { id: 'jp-shinkansen-hokuriku', carrier: 'JR東日本 · JR西日本', name: '호쿠리쿠 신칸센', nameLocal: '北陸新幹線', color: '#0068B7', stations: ['東京', '上野', '大宮', '熊谷', '本庄早稲田', '高崎', '安中榛名', '軽井沢', '佐久平', '上田', '長野', '飯山', '上越妙高', '糸魚川', '黒部宇奈月温泉', '富山', '新高岡', '金沢', '小松', '加賀温泉', '芦原温泉', '福井', '越前たけふ', '敦賀'] },
    ],
  },
  tw: {
    prefix: 'taiwan',
    railTolM: 35,
    subTolM: 25,
    minRailTrackM: 400,
    minSubTrackM: 200,
    shinkansenLines: [
      { id: 'tw-thsr', carrier: 'THSR', name: '대만 고속철도', nameLocal: '台灣高鐵', color: '#EC6C00', stations: ['南港', '台北', '板橋', '桃園', '新竹', '苗栗', '台中', '彰化', '雲林', '嘉義', '台南', '左營'] },
    ],
  },
  th: {
    prefix: 'thailand',
    railTolM: 40,
    subTolM: 25,
    minRailTrackM: 600,
    minSubTrackM: 200,
    shinkansenLines: [],
  },
};

function findPbfFor(cc) {
  if (args.pbf && codes.length === 1) {
    const p = path.resolve(args.pbf);
    if (!fs.existsSync(p)) throw new Error(`PBF 없음: ${p}`);
    return p;
  }
  const prefix = COUNTRY_CFG[cc]?.prefix ?? cc;
  const roots = [
    path.join(cache, 'raw', 'geofabrik'),
    path.resolve(REPO_ROOT, '..', 'plans-geo-cache', 'raw', 'geofabrik'),
  ];
  const found = [];
  const walk = (dir, depth = 0) => {
    if (depth > 2 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name.toLowerCase().startsWith(prefix) && e.name.endsWith('.osm.pbf')) {
        const st = fs.statSync(full);
        if (st.size > 1024 * 1024) found.push({ path: full, mtimeMs: st.mtimeMs });
      }
    }
  };
  for (const r of roots) walk(r);
  if (!found.length) throw new Error(`[${cc}] PBF(${prefix}*.osm.pbf)를 찾지 못했습니다. 먼저: node tools/fetch-geofabrik.mjs ${cc}`);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found[0].path;
}

// ───────────────────────── geo 행정경계 기반 광역 판정 (있을 경우 자동 활용) ─────────────────────────

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function loadAdm1Regions(cc) {
  const geoFile = path.resolve(REPO_ROOT, '..', 'geo', 'countries', cc, 'adm1.json');
  if (!fs.existsSync(geoFile)) return null;
  const gj = readJson(geoFile);
  if (!gj?.features?.length) return null;
  return gj.features.map((f) => {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    return {
      code: f.properties.code,
      name: f.properties.name,
      shortName: f.properties.shortName || f.properties.name,
      nameLocal: f.properties.nameLocal,
      bbox: f.properties.bbox,
      center: f.properties.center,
      polys,
    };
  });
}

function pickAdm1(regions, lng, lat) {
  for (const r of regions) {
    const [x0, y0, x1, y1] = r.bbox;
    if (lng < x0 || lng > x1 || lat < y0 || lat > y1) continue;
    for (const poly of r.polys) {
      if (inRing(lng, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lng, lat, h))) return r;
    }
  }
  // 해안/섬 경계 근접 폴백: 중심점 최근접
  let best = null;
  let bestD = Infinity;
  for (const r of regions) {
    if (!r.center) continue;
    const d = haversineM(lat, lng, r.center[1], r.center[0]);
    if (d < bestD) { bestD = d; best = r; }
  }
  return bestD <= 80_000 ? best : null;
}

// ───────────────────────── OurAirports 나라별 공항 마스터 ─────────────────────────

const globalAirportsDoc = readJson(path.join(REPO_ROOT, 'global', 'airports.json'));
const globalAirportsByCountry = new Map();
for (const a of globalAirportsDoc?.airports ?? []) {
  if (!globalAirportsByCountry.has(a.country)) globalAirportsByCountry.set(a.country, []);
  globalAirportsByCountry.get(a.country).push(a);
}

// ───────────────────────── 선로 병합 · 단순화 유틸 ─────────────────────────

function mergeAndSimplifyTracks(ways, tolM, minLenM) {
  // 그룹 키별로 연속 way를 이어 붙인 뒤 단순화
  const groups = new Map();
  for (const w of ways) {
    if (!groups.has(w.group)) groups.set(w.group, []);
    groups.get(w.group).push(w.pts);
  }
  const out = [];
  const ptKey = (p) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;

  for (const [group, segs] of groups) {
    const endMap = new Map();
    const used = new Uint8Array(segs.length);
    const addEnd = (k, idx) => {
      if (!endMap.has(k)) endMap.set(k, []);
      endMap.get(k).push(idx);
    };
    segs.forEach((pts, i) => {
      addEnd(ptKey(pts[0]), i);
      addEnd(ptKey(pts[pts.length - 1]), i);
    });

    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let chain = segs[i].slice();
      // 앞뒤로 degree-2 연결 이어붙이기
      for (const dir of ['tail', 'head']) {
        for (;;) {
          const endPt = dir === 'tail' ? chain[chain.length - 1] : chain[0];
          const k = ptKey(endPt);
          const list = endMap.get(k) ?? [];
          if (list.length !== 2) break;
          const nxt = list.find((j) => !used[j]);
          if (nxt === undefined) break;
          used[nxt] = 1;
          const s = segs[nxt];
          const sameStart = ptKey(s[0]) === k;
          if (dir === 'tail') {
            chain = chain.concat((sameStart ? s : s.slice().reverse()).slice(1));
          } else {
            chain = (sameStart ? s.slice().reverse() : s).slice(0, -1).concat(chain);
          }
        }
      }
      const lenM = polylineLengthM(chain);
      if (lenM < minLenM) continue;
      const simp = simplifyPolyline(chain, tolM).map(([x, y]) => [roundTo(x, 5), roundTo(y, 5)]);
      if (simp.length >= 2) out.push({ group, lenM: Math.round(lenM), coords: simp });
    }
  }
  return out;
}

// ───────────────────────── 나라별 빌드 메인 ─────────────────────────

function buildCountry(cc) {
  const cfg = COUNTRY_CFG[cc] ?? { prefix: cc, railTolM: 40, subTolM: 30, minRailTrackM: 600, minSubTrackM: 250, shinkansenLines: [] };
  const pbfFile = findPbfFor(cc);
  const outDir = path.join(REPO_ROOT, 'countries', cc);
  const builtAt = today();
  const cldr = countryNameKo(cc);
  const cName = SOURCES.countries?.[cc]?.name ?? cldr?.name ?? cc.toUpperCase();
  const cNameEn = SOURCES.countries?.[cc]?.nameEn ?? cldr?.nameEn ?? cc.toUpperCase();

  console.log(`\n══════════════════ [${cc.toUpperCase()}] ${cName} 빌드 시작 ══════════════════`);
  console.log(`PBF: ${pbfFile} (${(fs.statSync(pbfFile).size / 1048576).toFixed(1)}MB)`);

  const regions = loadAdm1Regions(cc);
  if (regions) console.log(`geo 1단계 행정경계 로드: ${regions.length}개 구역`);

  const osm = readTransitPbf(pbfFile, { includeParking: INCLUDE_PARKING });

  // 1) 공항 마스터 (global/airports.json 필터)
  const ccAirports = (globalAirportsByCountry.get(cc) ?? [])
    .map((a) => ({
      iata: a.iata,
      ...(a.icao ? { icao: a.icao } : {}),
      name: a.nameKo || a.name,
      nameEn: a.name,
      ...(a.city ? { city: a.city } : {}),
      type: a.type,
      lat: a.lat,
      lng: a.lng,
    }))
    .sort((a, b) => (a.type === 'large' ? 0 : 1) - (b.type === 'large' ? 0 : 1) || a.iata.localeCompare(b.iata));

  writeJson(path.join(outDir, 'air', 'airports.json'), {
    v: 1,
    builtAt,
    country: cc,
    count: ccAirports.length,
    airports: ccAirports,
  });

  // 2) 릴레이션 분석: route_master로 상하행 통합 + 도시철도/지하철 노선 & 고속철도 노선 매핑
  const subwayLines = new Map(); // lineId -> { id, name, nameKo, nameEn, color, operator, type, stationIds: Set }
  const nodeSubwayLines = new Map(); // osmNodeId -> Set<lineId>
  const waySubwayLines = new Map();  // osmWayId -> Set<lineId>
  const nodeRailLines = new Map();   // osmNodeId -> Set<lineName>
  const nodeHighSpeed = new Set();
  const stopAreaToNodes = new Map(); // stop_area rel id -> node ids
  const nodeToStopAreas = new Map();
  const routeToMaster = new Map();   // route rel id -> { name, nameKo, nameEn, color, operator, rt }

  for (const r of osm.relations) {
    if (r.tags.type === 'public_transport' && r.tags.public_transport === 'stop_area') {
      const nids = r.members.filter((m) => m.type === 'n').map((m) => m.ref);
      stopAreaToNodes.set(r.id, nids);
      for (const nid of nids) {
        if (!nodeToStopAreas.has(nid)) nodeToStopAreas.set(nid, []);
        nodeToStopAreas.get(nid).push(r.id);
      }
    } else if (r.tags.type === 'route_master') {
      const mName = (r.tags.name || r.tags['name:en'] || r.tags.ref || '').trim();
      if (!mName) continue;
      const meta = {
        name: mName,
        nameKo: (r.tags['name:ko'] || '').trim(),
        nameEn: (r.tags['name:en'] || '').trim(),
        color: /^#[0-9a-f]{3,6}$/i.test(r.tags.colour || '') ? r.tags.colour : '',
        operator: (r.tags.operator || r.tags.network || '').trim(),
        rt: r.tags.route_master || '',
      };
      for (const m of r.members) {
        if (m.type === 'r') routeToMaster.set(m.ref, meta);
      }
    }
  }

  const cleanLineName = (s) =>
    s
      .replace(/\s*[（(][^()（）]*(?:→|->|to|bound|方面|行|往|開|南向|北向|東向|西向|上行|下行|順行|逆行|內環|外環|inbound|outbound|clockwise| - )[^()（）]*[）)]\s*/gi, '')
      .replace(/\s*[:：].*$/, '')
      .replace(/\s+[^\s]+[-–—][^\s]+$/, '')
      .trim() || s;

  const SUB_ROUTES = new Set(['subway', 'light_rail', 'monorail']);
  for (const r of osm.relations) {
    if (r.tags.type !== 'route') continue;
    const rt = r.tags.route;
    const master = routeToMaster.get(r.id);
    const rawName = (master?.name || r.tags.name || r.tags['name:en'] || r.tags.ref || '').trim();
    if (!rawName) continue;

    if (SUB_ROUTES.has(rt)) {
      const baseName = master?.name || cleanLineName(rawName);
      const op = (master?.operator || r.tags.operator || r.tags.network || '').trim();
      const lid = `${cc}-${slug(`${op ? `${op}-` : ''}${baseName}`)}`;
      const col = master?.color || (/^#[0-9a-f]{3,6}$/i.test(r.tags.colour || '') ? r.tags.colour : '');
      const nameKo = (master?.nameKo || r.tags['name:ko'] || '').trim();
      const nameEn = (master?.nameEn || r.tags['name:en'] || '').trim();
      if (!subwayLines.has(lid)) {
        subwayLines.set(lid, {
          id: lid,
          name: baseName,
          ...(nameKo ? { nameKo } : {}),
          ...(nameEn ? { nameEn } : {}),
          color: col || '#475569',
          ...(op ? { operator: op } : {}),
          type: rt,
          stationIds: new Set(),
        });
      } else {
        const cur = subwayLines.get(lid);
        if (cur.color === '#475569' && col) cur.color = col;
        if (!cur.nameKo && nameKo) cur.nameKo = nameKo;
        if (!cur.nameEn && nameEn) cur.nameEn = nameEn;
      }
      for (const m of r.members) {
        if (m.type === 'n') {
          if (!nodeSubwayLines.has(m.ref)) nodeSubwayLines.set(m.ref, new Set());
          nodeSubwayLines.get(m.ref).add(lid);
        } else if (m.type === 'w') {
          if (!waySubwayLines.has(m.ref)) waySubwayLines.set(m.ref, new Set());
          waySubwayLines.get(m.ref).add(lid);
        }
      }
    } else if (rt === 'train' || rt === 'railway') {
      const isNarrow = r.tags.railway === 'narrow_gauge' || /五分車|糖鐵|forest|heritage/i.test(`${rawName} ${r.tags.operator || ''}`);
      const isHs = !isNarrow && (
        r.tags.highspeed === 'yes'
        || /shinkansen|新幹線|台灣高鐵|臺灣高鐵|台灣高速鐵路|臺灣高速鐵路|THSR|high.?speed/i.test(`${rawName} ${r.tags.operator || ''} ${r.tags.network || ''}`)
      );
      const baseName = master?.name || cleanLineName(rawName);
      for (const m of r.members) {
        if (m.type === 'n') {
          if (!nodeRailLines.has(m.ref)) nodeRailLines.set(m.ref, new Set());
          nodeRailLines.get(m.ref).add(baseName);
          if (isHs) nodeHighSpeed.add(m.ref);
        }
      }
    }
  }

  // 3) 역 · 버스터미널 분류 (Node + stationWays)
  const rawRail = [];
  const rawSub = [];
  const rawBus = [];

  const allStationItems = [
    ...osm.nodes.map((n) => ({ ...n, osmId: `n/${n.id}`, isNode: true })),
    ...osm.stationWays.map((w) => ({ ...w, osmId: `w/${w.id}`, isNode: false })),
  ];

  for (const item of allStationItems) {
    const t = item.tags;
    if (t.railway === 'construction' || t.railway === 'proposed' || t.railway === 'abandoned' || t.railway === 'disused') continue;
    const name = (t.name || t['name:en'] || t['name:ko'] || '').trim();
    if (!name) continue;
    const nameKo = (t['name:ko'] || '').trim();
    const nameEn = (t['name:en'] || '').trim();
    const op = (t.operator || t.network || '').trim();

    if (t.amenity === 'bus_station') {
      rawBus.push({ name, nameKo, nameEn, operator: op, lat: roundTo(item.lat, 5), lng: roundTo(item.lon, 5), osmId: item.osmId });
      continue;
    }

    // stop_area를 통해 연결된 지하철 노선까지 역추적
    const subSet = new Set();
    if (item.isNode && nodeSubwayLines.has(item.id)) {
      for (const l of nodeSubwayLines.get(item.id)) subSet.add(l);
    }
    if (item.isNode && nodeToStopAreas.has(item.id)) {
      for (const saId of nodeToStopAreas.get(item.id)) {
        for (const peer of stopAreaToNodes.get(saId) ?? []) {
          if (nodeSubwayLines.has(peer)) for (const l of nodeSubwayLines.get(peer)) subSet.add(l);
        }
      }
    }

    const isSubTag = t.station === 'subway' || t.station === 'light_rail' || t.station === 'monorail' || t.subway === 'yes' || t.light_rail === 'yes' || t.monorail === 'yes';
    const isRailTag = t.railway === 'station' && !isSubTag;

    if (isSubTag || subSet.size > 0) {
      rawSub.push({
        name, nameKo, nameEn, operator: op,
        lines: [...subSet],
        lat: roundTo(item.lat, 5), lng: roundTo(item.lon, 5),
        osmId: item.osmId,
      });
    }
    if (isRailTag) {
      const rLines = item.isNode && nodeRailLines.has(item.id) ? [...nodeRailLines.get(item.id)] : [];
      const isNarrow = t.railway === 'narrow_gauge' || /五分車|糖鐵/i.test(`${name} ${op} ${rLines.join(' ')}`);
      const isHs = !isNarrow && (
        (item.isNode && nodeHighSpeed.has(item.id))
        || t.highspeed === 'yes'
        || /新幹線|shinkansen|台灣高鐵|臺灣高鐵|台灣高速鐵路|臺灣高速鐵路|THSR/i.test(`${name} ${op} ${rLines.join(' ')}`)
      );
      rawRail.push({
        name, nameKo, nameEn, operator: op,
        highspeed: isHs,
        lines: rLines.slice(0, 8),
        lat: roundTo(item.lat, 5), lng: roundTo(item.lon, 5),
        osmId: item.osmId,
      });
    }
  }

  // 근접 중복 병합 헬퍼 (같은 이름 · distM 이내 통합)
  function dedupByNameAndDist(items, distM, mergeFn) {
    const byName = new Map();
    for (const it of items) {
      const k = it.name.toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      const group = byName.get(k);
      const hit = group.find((g) => haversineM(g.lat, g.lng, it.lat, it.lng) <= distM);
      if (hit) mergeFn(hit, it);
      else group.push({ ...it });
    }
    return [...byName.values()].flat();
  }

  // 철도역 정제 · ID 부여
  const railDedup = dedupByNameAndDist(rawRail, 500, (a, b) => {
    if (!a.nameKo && b.nameKo) a.nameKo = b.nameKo;
    if (!a.nameEn && b.nameEn) a.nameEn = b.nameEn;
    if (!a.operator && b.operator) a.operator = b.operator;
    if (b.highspeed) a.highspeed = true;
    a.lines = [...new Set([...a.lines, ...b.lines])].slice(0, 8);
  }).sort((a, b) => Number(b.highspeed) - Number(a.highspeed) || a.name.localeCompare(b.name));

  // 신칸센/고속철도 사전 정의 노선 역 표시 보강 (재래선/사철 동명역 오분류 방지)
  const normHsName = (s) => s.replace(/臺/g, '台').replace(/(車站|駅|站)$/, '').trim();
  const hsStationSet = new Set(cfg.shinkansenLines.flatMap((l) => l.stations.map(normHsName)));
  const isConflictingConventional = (s) => {
    const op = s.operator || '';
    if (cc === 'tw') return /臺鐵|台鐵|臺灣鐵路|台灣鐵路|Taiwan Railway/i.test(op) && !/高鐵|THSR/i.test(op);
    if (cc === 'jp') return op && !/JR|旅客鉄道|新幹線|Japan Railway/i.test(op);
    return false;
  };
  const usedRailIds = new Set();
  const railStations = railDedup.map((s) => {
    const isHs = s.highspeed || (hsStationSet.has(normHsName(s.name)) && !isConflictingConventional(s));
    let baseId = `${cc}-rail-${slug(s.nameEn || s.name)}`;
    let id = baseId;
    for (let n = 2; usedRailIds.has(id); n++) id = `${baseId}-${n}`;
    usedRailIds.add(id);
    const adm = regions ? pickAdm1(regions, s.lng, s.lat) : null;
    return {
      id,
      name: s.name,
      ...(s.nameKo ? { nameKo: s.nameKo } : {}),
      ...(s.nameEn ? { nameEn: s.nameEn } : {}),
      ...(adm ? { regionCode: adm.code } : {}),
      lat: s.lat,
      lng: s.lng,
      types: isHs ? ['highspeed'] : ['rail'],
      ...(s.lines.length ? { lines: s.lines } : {}),
      ...(s.operator ? { operator: s.operator } : {}),
      osmId: s.osmId,
    };
  });

  writeJson(path.join(outDir, 'rail', 'stations.json'), {
    v: 1, builtAt, osmTime: osm.time, country: cc, count: railStations.length, stations: railStations,
  });

  // 고속철도 노선 lines.json
  const railLinesOut = cfg.shinkansenLines.map((l) => ({
    id: l.id,
    carrier: l.carrier,
    name: l.name,
    nameLocal: l.nameLocal,
    color: l.color,
    stations: l.stations,
  }));
  writeJson(path.join(outDir, 'rail', 'lines.json'), {
    v: 1, builtAt, country: cc, count: railLinesOut.length, lines: railLinesOut,
  });

  // 도시철도역 정제
  const subDedup = dedupByNameAndDist(rawSub, 450, (a, b) => {
    if (!a.nameKo && b.nameKo) a.nameKo = b.nameKo;
    if (!a.nameEn && b.nameEn) a.nameEn = b.nameEn;
    if (!a.operator && b.operator) a.operator = b.operator;
    a.lines = [...new Set([...a.lines, ...b.lines])];
  }).sort((a, b) => a.name.localeCompare(b.name));

  const usedSubIds = new Set();
  const subwayStations = subDedup.map((s) => {
    let baseId = `${cc}-sub-${slug(s.nameEn || s.name)}`;
    let id = baseId;
    for (let n = 2; usedSubIds.has(id); n++) id = `${baseId}-${n}`;
    usedSubIds.add(id);
    for (const lid of s.lines) subwayLines.get(lid)?.stationIds.add(id);
    const adm = regions ? pickAdm1(regions, s.lng, s.lat) : null;
    return {
      id,
      name: s.name,
      ...(s.nameKo ? { nameKo: s.nameKo } : {}),
      ...(s.nameEn ? { nameEn: s.nameEn } : {}),
      ...(adm ? { regionCode: adm.code } : {}),
      lines: s.lines.sort(),
      transfer: s.lines.length >= 2,
      lat: s.lat,
      lng: s.lng,
    };
  });

  writeJson(path.join(outDir, 'subway', 'stations.json'), {
    v: 1, builtAt, osmTime: osm.time, country: cc, count: subwayStations.length, stations: subwayStations,
  });

  const networksOut = [...subwayLines.values()]
    .filter((l) => l.stationIds.size >= 2)
    .map((l) => ({
      id: l.id,
      name: l.name,
      ...(l.nameKo ? { nameKo: l.nameKo } : {}),
      ...(l.nameEn ? { nameEn: l.nameEn } : {}),
      color: l.color,
      ...(l.operator ? { operator: l.operator } : {}),
      type: l.type,
      stationCount: l.stationIds.size,
    }))
    .sort((a, b) => b.stationCount - a.stationCount || a.name.localeCompare(b.name));

  writeJson(path.join(outDir, 'subway', 'networks.json'), {
    v: 1, builtAt, country: cc, count: networksOut.length, lines: networksOut,
  });

  // 4) 선로 (rail/tracks.json + subway/tracks.json)
  const rawRailTrackSegs = [];
  const rawSubTrackSegs = [];
  for (const w of osm.trackWays) {
    const t = w.tags;
    if (t.service || t.railway === 'construction' || t.railway === 'abandoned' || t.railway === 'disused') continue;
    if (t.railway === 'subway' || t.railway === 'light_rail' || t.railway === 'monorail') {
      const lset = waySubwayLines.get(w.id);
      const lid = lset ? [...lset][0] : t.railway;
      rawSubTrackSegs.push({ group: `${t.railway}|${lid}`, pts: w.pts });
    } else if (t.railway === 'rail' || t.railway === 'narrow_gauge') {
      const isHs = t.highspeed === 'yes' || /shinkansen|新幹線|高鐵/i.test(t.name || '');
      const isMain = isHs || t.usage === 'main' || (cc !== 'jp' && !t.usage);
      if (!isMain) continue;
      rawRailTrackSegs.push({ group: isHs ? 'hs' : 'main', pts: w.pts });
    }
  }

  const railTracks = mergeAndSimplifyTracks(rawRailTrackSegs, cfg.railTolM, cfg.minRailTrackM).map((seg) => ({
    tier: seg.group,
    km: roundTo(seg.lenM / 1000, 1),
    coords: seg.coords,
  }));
  writeJson(path.join(outDir, 'rail', 'tracks.json'), {
    v: 1, builtAt, osmTime: osm.time, country: cc, tolM: cfg.railTolM, count: railTracks.length, tracks: railTracks,
  });

  const subTracks = mergeAndSimplifyTracks(rawSubTrackSegs, cfg.subTolM, cfg.minSubTrackM).map((seg) => {
    const [type, line] = seg.group.split('|');
    return { type, ...(line !== type ? { line } : {}), km: roundTo(seg.lenM / 1000, 1), coords: seg.coords };
  });
  writeJson(path.join(outDir, 'subway', 'tracks.json'), {
    v: 1, builtAt, osmTime: osm.time, country: cc, tolM: cfg.subTolM, count: subTracks.length, tracks: subTracks,
  });

  // 5) 버스터미널 (bus/terminals.json)
  const busDedup = dedupByNameAndDist(rawBus, 350, (a, b) => {
    if (!a.nameKo && b.nameKo) a.nameKo = b.nameKo;
    if (!a.nameEn && b.nameEn) a.nameEn = b.nameEn;
    if (!a.operator && b.operator) a.operator = b.operator;
  }).sort((a, b) => a.name.localeCompare(b.name));

  const usedBusIds = new Set();
  const busTerminals = busDedup.map((b) => {
    let baseId = `${cc}-bus-${slug(b.nameEn || b.name)}`;
    let id = baseId;
    for (let n = 2; usedBusIds.has(id); n++) id = `${baseId}-${n}`;
    usedBusIds.add(id);
    const adm = regions ? pickAdm1(regions, b.lng, b.lat) : null;
    return {
      id,
      name: b.name,
      ...(b.nameKo ? { nameKo: b.nameKo } : {}),
      ...(b.nameEn ? { nameEn: b.nameEn } : {}),
      ...(adm ? { regionCode: adm.code } : {}),
      ...(b.operator ? { operator: b.operator } : {}),
      lat: b.lat,
      lng: b.lng,
      osmId: b.osmId,
    };
  });
  writeJson(path.join(outDir, 'bus', 'terminals.json'), {
    v: 1, builtAt, osmTime: osm.time, country: cc, count: busTerminals.length, terminals: busTerminals,
  });

  // 6) 공용 · 주요 주차장 (parking/ — geo adm1 경계가 있으면 광역별 lazy 분할)
  const parkingFilesMeta = [];
  let totalParkingCount = 0;
  if (INCLUDE_PARKING) {
    const rawPark = [
      ...osm.parkingNodes.map((p) => ({ ...p, osmId: `n/${p.id}` })),
      ...osm.parkingWays.map((p) => ({ ...p, osmId: `w/${p.id}` })),
    ];
    const parkLots = [];
    for (const p of rawPark) {
      const t = p.tags;
      const name = (t.name || t['name:ko'] || t['name:en'] || t.operator || '').trim();
      if (!name) continue;
      const fee = t.fee === 'no' ? 'free' : t.fee === 'yes' ? 'paid' : 'unknown';
      const spots = Number(t.capacity);
      const isPublic = /市営|町営|村営|県営|都営|府営|道営|公営|公共|市有|市立|公有|municipal|public|city|town/i.test(`${name} ${t.operator || ''}`);
      parkLots.push({
        name,
        ...(t['name:ko'] ? { nameKo: t['name:ko'].trim() } : {}),
        ...(t['name:en'] ? { nameEn: t['name:en'].trim() } : {}),
        div: isPublic ? 'public' : 'general',
        fee,
        lat: roundTo(p.lat, 5),
        lng: roundTo(p.lon, 5),
        ...(Number.isFinite(spots) && spots > 0 ? { spots: Math.round(spots) } : {}),
        ...(t.operator ? { org: t.operator.trim() } : {}),
        ...(t.opening_hours ? { hours: t.opening_hours.trim() } : {}),
        ...(t.charge ? { charge: t.charge.trim() } : {}),
      });
    }

    const parkDedup = dedupByNameAndDist(parkLots, 60, (a, b) => {
      if (!a.nameKo && b.nameKo) a.nameKo = b.nameKo;
      if (!a.nameEn && b.nameEn) a.nameEn = b.nameEn;
      if (!a.spots && b.spots) a.spots = b.spots;
      if (!a.charge && b.charge) a.charge = b.charge;
      if (!a.hours && b.hours) a.hours = b.hours;
      if (a.fee === 'unknown' && b.fee !== 'unknown') a.fee = b.fee;
      if (b.div === 'public') a.div = 'public';
    });

    const parkDir = path.join(outDir, 'parking');
    if (fs.existsSync(parkDir)) {
      for (const f of fs.readdirSync(parkDir)) if (f.endsWith('.json')) fs.rmSync(path.join(parkDir, f));
    }
    fs.mkdirSync(parkDir, { recursive: true });

    if (regions && regions.length > 1) {
      const byReg = new Map(regions.map((r) => [r.code, { ...r, lots: [] }]));
      for (const lot of parkDedup) {
        const hit = pickAdm1(regions, lot.lng, lot.lat);
        if (hit) byReg.get(hit.code).lots.push(lot);
      }
      const provs = [];
      for (const r of regions) {
        const b = byReg.get(r.code);
        if (!b.lots.length) continue;
        b.lots.sort((a, z) => a.name.localeCompare(z.name));
        const publicCount = b.lots.filter((l) => l.div === 'public').length;
        const paidCount = b.lots.filter((l) => l.fee === 'paid').length;
        const fileName = `${r.code}.json`;
        const full = path.join(parkDir, fileName);
        writeJson(full, {
          v: 1, builtAt, osmTime: osm.time, code: r.code, name: r.name, shortName: r.shortName,
          count: b.lots.length, publicCount, paidCount, lots: b.lots,
        });
        const buf = fs.readFileSync(full);
        const gz = zlib.gzipSync(buf).length;
        totalParkingCount += b.lots.length;
        provs.push({
          code: r.code, name: r.name, shortName: r.shortName, count: b.lots.length,
          publicCount, privateCount: b.lots.length - publicCount, paidCount,
          file: `parking/${fileName}`, bytes: buf.length, gz,
        });
        parkingFilesMeta.push({
          file: `parking/${fileName}`, category: 'parking-lots', kind: 'parking-lots',
          regionCode: r.code, regionName: r.name, count: b.lots.length, lazy: true, source: 'geofabrik',
          bytes: buf.length, gz, hash: sha16(buf),
        });
      }
      writeJson(path.join(parkDir, 'index.json'), {
        v: 1, builtAt, osmTime: osm.time, source: 'geofabrik', totalCount: totalParkingCount,
        provinceCount: provs.length, provinces: provs,
      });
    } else {
      parkDedup.sort((a, z) => a.name.localeCompare(z.name));
      totalParkingCount = parkDedup.length;
      const publicCount = parkDedup.filter((l) => l.div === 'public').length;
      const paidCount = parkDedup.filter((l) => l.fee === 'paid').length;
      const full = path.join(parkDir, `${cc}.json`);
      writeJson(full, { v: 1, builtAt, osmTime: osm.time, code: cc, name: cName, count: totalParkingCount, publicCount, paidCount, lots: parkDedup });
      const buf = fs.readFileSync(full);
      const gz = zlib.gzipSync(buf).length;
      writeJson(path.join(parkDir, 'index.json'), {
        v: 1, builtAt, osmTime: osm.time, source: 'geofabrik', totalCount: totalParkingCount,
        provinceCount: 1,
        provinces: [{ code: cc, name: cName, shortName: cName, count: totalParkingCount, publicCount, privateCount: totalParkingCount - publicCount, paidCount, file: `parking/${cc}.json`, bytes: buf.length, gz }],
      });
      parkingFilesMeta.push({
        file: `parking/${cc}.json`, category: 'parking-lots', kind: 'parking-lots',
        regionCode: cc, regionName: cName, count: totalParkingCount, lazy: true, source: 'geofabrik',
        bytes: buf.length, gz, hash: sha16(buf),
      });
    }
  }

  // 7) countries/<cc>/manifest.json 생성
  const coreSpecs = [
    { file: 'air/airports.json', category: 'air', kind: 'airports', count: ccAirports.length, source: 'ourairports' },
    { file: 'rail/stations.json', category: 'rail', kind: 'stations', count: railStations.length, source: 'geofabrik' },
    { file: 'rail/lines.json', category: 'rail', kind: 'lines', count: railLinesOut.length, source: 'geofabrik' },
    { file: 'rail/tracks.json', category: 'rail', kind: 'tracks', count: railTracks.length, source: 'geofabrik' },
    { file: 'subway/networks.json', category: 'subway', kind: 'networks', count: networksOut.length, source: 'geofabrik' },
    { file: 'subway/stations.json', category: 'subway', kind: 'stations', count: subwayStations.length, source: 'geofabrik' },
    { file: 'subway/tracks.json', category: 'subway', kind: 'tracks', count: subTracks.length, source: 'geofabrik' },
    { file: 'bus/terminals.json', category: 'bus', kind: 'terminals', count: busTerminals.length, source: 'geofabrik' },
    ...(INCLUDE_PARKING ? [{ file: 'parking/index.json', category: 'parking', kind: 'parking-index', count: parkingFilesMeta.length, source: 'geofabrik' }] : []),
  ];

  const files = [
    ...coreSpecs.map((spec) => {
      const buf = fs.readFileSync(path.join(outDir, spec.file));
      return { ...spec, bytes: buf.length, gz: zlib.gzipSync(buf).length, hash: sha16(buf) };
    }),
    ...parkingFilesMeta,
  ];

  const manifest = {
    title: `${cName} 교통 자료(공항 · 철도 · 도시철도 · 버스터미널${INCLUDE_PARKING ? ' · 주차장' : ''})`,
    country: cc,
    name: cName,
    nameEn: cNameEn,
    builtAt,
    tool: 'tools/build-country-osm.mjs',
    osm: { pbf: path.basename(pbfFile), osmTime: osm.time },
    sources: [
      {
        id: 'ourairports',
        name: SOURCES.sources.ourairports.name,
        categories: ['air'],
        license: SOURCES.sources.ourairports.license,
        licenseUrl: SOURCES.sources.ourairports.licenseUrl,
        attribution: SOURCES.sources.ourairports.attribution,
      },
      {
        id: 'geofabrik',
        name: SOURCES.sources.geofabrik.name,
        categories: INCLUDE_PARKING ? ['rail', 'subway', 'bus', 'parking', 'parking-lots'] : ['rail', 'subway', 'bus'],
        license: SOURCES.sources.geofabrik.license,
        licenseUrl: SOURCES.sources.geofabrik.licenseUrl,
        attribution: SOURCES.sources.geofabrik.attribution,
        shareAlike: 'ODbL 1.0',
      },
    ],
    files,
  };
  writeJson(path.join(outDir, 'manifest.json'), manifest, true);

  const coreRaw = files.filter((f) => !f.lazy).reduce((s, f) => s + f.bytes, 0);
  const coreGz = files.filter((f) => !f.lazy).reduce((s, f) => s + f.gz, 0);
  const lazyRaw = files.filter((f) => f.lazy).reduce((s, f) => s + f.bytes, 0);
  const lazyGz = files.filter((f) => f.lazy).reduce((s, f) => s + f.gz, 0);
  const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)}MB` : `${(n / 1024).toFixed(1)}KB`);

  console.log(`✅ [${cc}] 완료: 공항 ${ccAirports.length} · 철도역 ${railStations.length}(고속선 ${railTracks.filter((x) => x.tier === 'hs').length}구간) · 도시철도 ${networksOut.length}노선/${subwayStations.length}역 · 버스터미널 ${busTerminals.length} · 주차장 ${totalParkingCount.toLocaleString()}(${parkingFilesMeta.length}지역)`);
  console.log(`   크기: 핵심 ${kb(coreRaw)} (gzip ${kb(coreGz)}), 주차장 lazy ${kb(lazyRaw)} (gzip ${kb(lazyGz)})`);
}

for (const cc of codes) buildCountry(cc);
