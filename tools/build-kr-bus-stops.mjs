/**
 * 국토교통부 전국 버스정류장 위치정보 CSV → 도시코드별 분할 JSON 빌드.
 *
 * 원본: <캐시>/raw/data-go-kr/국토교통부_전국 버스정류장 위치정보_*.csv (EUC-KR, 약 22.7만 건)
 * 결과:
 *   - countries/kr/bus/stops/index.json     (도시코드 목록 · 정류장 수 · bbox · 파일 경로)
 *   - countries/kr/bus/stops/<code>.json    (도시별 초경량 튜플 배열: [id, name, lat, lng, ars])
 *
 * 쓰는 법: node tools/build-kr-bus-stops.mjs [--src <csv>] [--cache <폴더>]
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
const srcFile = findRawDataFile(cache, /전국\s*버스정류장\s*위치정보.*\.csv$/i, args.src);
const outDir = path.join(REPO_ROOT, 'countries', 'kr', 'bus', 'stops');

// 파일명에서 데이터 기준일(YYYYMMDD) 추출
const dateMatch = path.basename(srcFile).match(/(20\d{2})(\d{2})(\d{2})/);
const dataDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : today();

console.log(`읽는 중: ${path.basename(srcFile)} (기준일 ${dataDate})`);
const rows = parseCsv(readTextAuto(srcFile));
console.log(`원본 행: ${rows.length.toLocaleString()}건`);

// 남한 유효 좌표 범위 (울릉·독도·제주·백령도 포함)
const isValidKoreaCoord = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && lat >= 32.8 && lat <= 38.9 && lng >= 124.2 && lng <= 132.1;

const byCity = new Map();
let skipped = 0;

for (const r of rows) {
  const id = (r['정류장번호'] ?? '').trim();
  const name = (r['정류장명'] ?? '').trim();
  const lat = Number(r['위도']);
  const lng = Number(r['경도']);
  const ars = (r['모바일단축번호'] ?? '').trim();
  const rawCode = (r['도시코드'] ?? '').trim();
  const cityName = (r['도시명'] ?? '').trim();
  const admin = (r['관리도시명'] ?? '').trim();

  if (!id || !name || !isValidKoreaCoord(lat, lng)) {
    skipped++;
    continue;
  }
  const code = rawCode || 'unknown';
  let bucket = byCity.get(code);
  if (!bucket) {
    bucket = {
      code,
      name: cityName || admin || code,
      admin: admin || cityName || code,
      stops: [],
      seen: new Set(),
      minLng: Infinity,
      minLat: Infinity,
      maxLng: -Infinity,
      maxLat: -Infinity,
    };
    byCity.set(code, bucket);
  }
  if (bucket.seen.has(id)) continue;
  bucket.seen.add(id);

  const rLat = roundTo(lat, 5);
  const rLng = roundTo(lng, 5);
  if (rLng < bucket.minLng) bucket.minLng = rLng;
  if (rLat < bucket.minLat) bucket.minLat = rLat;
  if (rLng > bucket.maxLng) bucket.maxLng = rLng;
  if (rLat > bucket.maxLat) bucket.maxLat = rLat;

  // ars가 비어있거나 0이면 생략(4원소)해 파일 크기 절감
  const tuple = ars && ars !== '0' ? [id, name, rLat, rLng, ars] : [id, name, rLat, rLng];
  bucket.stops.push(tuple);
}

// 기존 분할 파일 정리 후 새로 기록
if (fs.existsSync(outDir)) {
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith('.json')) fs.rmSync(path.join(outDir, f));
  }
}
fs.mkdirSync(outDir, { recursive: true });

const builtAt = today();
const fields = ['id', 'name', 'lat', 'lng', 'ars'];
const cities = [];
let totalStops = 0;
let totalRaw = 0;
let totalGz = 0;

for (const bucket of [...byCity.values()].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))) {
  // 이름 → ID 순 정렬(재현 가능한 해시 유지)
  bucket.stops.sort((a, b) => a[1].localeCompare(b[1], 'ko') || a[0].localeCompare(b[0]));
  const fileName = `${bucket.code}.json`;
  const filePath = path.join(outDir, fileName);
  const payload = {
    v: 1,
    builtAt,
    dataDate,
    code: bucket.code,
    name: bucket.name,
    admin: bucket.admin,
    count: bucket.stops.length,
    bbox: [bucket.minLng, bucket.minLat, bucket.maxLng, bucket.maxLat],
    fields,
    stops: bucket.stops,
  };
  const bytes = writeJson(filePath, payload, false);
  const gz = zlib.gzipSync(fs.readFileSync(filePath)).length;
  totalStops += bucket.stops.length;
  totalRaw += bytes;
  totalGz += gz;

  cities.push({
    code: bucket.code,
    name: bucket.name,
    admin: bucket.admin,
    count: bucket.stops.length,
    bbox: payload.bbox,
    file: `bus/stops/${fileName}`,
    bytes,
    gz,
  });
}

const indexPath = path.join(outDir, 'index.json');
const indexPayload = {
  v: 1,
  builtAt,
  dataDate,
  source: 'kr-bus-stop-standard',
  totalStops,
  cityCount: cities.length,
  fields,
  cities,
};
const idxBytes = writeJson(indexPath, indexPayload, false);
const idxGz = zlib.gzipSync(fs.readFileSync(indexPath)).length;

const mb = (n) => `${(n / 1048576).toFixed(2)}MB`;
console.log(`완료: ${cities.length}개 도시 · 정류장 ${totalStops.toLocaleString()}건 (제외 ${skipped}건)`);
console.log(`크기: 분할 파일 합계 ${mb(totalRaw)} (gzip ${mb(totalGz)}), index.json ${(idxBytes / 1024).toFixed(1)}KB (gzip ${(idxGz / 1024).toFixed(1)}KB)`);
