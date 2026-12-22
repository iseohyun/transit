/**
 * Geofabrik OpenStreetMap 나라별 추출본(.osm.pbf)을 저장소 밖 캐시(<캐시>/raw/geofabrik/)로 받는다.
 * 이미 <캐시> 또는 ../plans-geo-cache에 같은 지역 파일이 있으면 건너뛴다(--force로 강제 재다운로드).
 *
 * 쓰는 법:
 *   node tools/fetch-geofabrik.mjs jp tw th
 *   node tools/fetch-geofabrik.mjs --countries jp,tw,th [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, cacheDir, download, listArg, parseArgs } from './lib.mjs';

const REGION_URLS = {
  kr: { file: 'south-korea-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/south-korea-latest.osm.pbf' },
  jp: { file: 'japan-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/japan-latest.osm.pbf' },
  tw: { file: 'taiwan-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/taiwan-latest.osm.pbf' },
  th: { file: 'thailand-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/thailand-latest.osm.pbf' },
  vn: { file: 'vietnam-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/vietnam-latest.osm.pbf' },
  my: { file: 'malaysia-singapore-brunei-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/malaysia-singapore-brunei-latest.osm.pbf' },
  sg: { file: 'malaysia-singapore-brunei-latest.osm.pbf', url: 'https://download.geofabrik.de/asia/malaysia-singapore-brunei-latest.osm.pbf' },
  ch: { file: 'switzerland-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/switzerland-latest.osm.pbf' },
  fr: { file: 'france-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/france-latest.osm.pbf' },
  de: { file: 'germany-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/germany-latest.osm.pbf' },
  gb: { file: 'great-britain-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/great-britain-latest.osm.pbf' },
  it: { file: 'italy-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/italy-latest.osm.pbf' },
  es: { file: 'spain-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/spain-latest.osm.pbf' },
  nl: { file: 'netherlands-latest.osm.pbf', url: 'https://download.geofabrik.de/europe/netherlands-latest.osm.pbf' },
  au: { file: 'australia-latest.osm.pbf', url: 'https://download.geofabrik.de/australia-oceania/australia-latest.osm.pbf' },
  nz: { file: 'new-zealand-latest.osm.pbf', url: 'https://download.geofabrik.de/australia-oceania/new-zealand-latest.osm.pbf' },
  us: { file: 'us-latest.osm.pbf', url: 'https://download.geofabrik.de/north-america/us-latest.osm.pbf' },
};

const args = parseArgs();
const cache = cacheDir(args);
const force = Boolean(args.force);
const codes = (listArg(args.countries) ?? args._).map((c) => c.toLowerCase());
if (!codes.length) {
  console.error('사용법: node tools/fetch-geofabrik.mjs jp tw th [--force]');
  process.exit(1);
}

const outDir = path.join(cache, 'raw', 'geofabrik');
const geoCacheDir = path.resolve(REPO_ROOT, '..', 'plans-geo-cache', 'raw', 'geofabrik');

function findExisting(fileName) {
  const prefix = fileName.replace(/-latest\.osm\.pbf$/i, '');
  for (const root of [outDir, geoCacheDir]) {
    if (!fs.existsSync(root)) continue;
    const direct = path.join(root, fileName);
    if (fs.existsSync(direct) && fs.statSync(direct).size > 1024 * 1024) return direct;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      const p = path.join(root, e.name);
      if (e.isDirectory()) {
        for (const f of fs.readdirSync(p)) {
          if (f.startsWith(prefix) && f.endsWith('.osm.pbf')) {
            const full = path.join(p, f);
            if (fs.statSync(full).size > 1024 * 1024) return full;
          }
        }
      } else if (e.name.startsWith(prefix) && e.name.endsWith('.osm.pbf') && fs.statSync(p).size > 1024 * 1024) {
        return p;
      }
    }
  }
  return null;
}

for (const cc of codes) {
  const def = REGION_URLS[cc];
  if (!def) {
    console.error(`알 수 없는 나라 코드: ${cc} (지원: ${Object.keys(REGION_URLS).join(', ')})`);
    process.exit(1);
  }
  const existing = !force && findExisting(def.file);
  if (existing) {
    console.log(`[${cc}] 캐시 재사용: ${existing} (${(fs.statSync(existing).size / 1048576).toFixed(1)}MB)`);
    continue;
  }
  const dst = path.join(outDir, def.file);
  console.log(`[${cc}] 받는 중: ${def.url} → ${dst}`);
  const t0 = Date.now();
  const bytes = await download(def.url, dst, { delayMs: 500, tries: 3 });
  console.log(`[${cc}] 완료: ${(bytes / 1048576).toFixed(1)}MB (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}
