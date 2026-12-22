/**
 * 정적 교통 자료 받기 · 가공 · 목록 도구가 함께 쓰는 공통 함수.
 * 외부 npm 패키지 없이 Node.js 내장 모듈만으로 동작한다.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
/** 자료 저장소(transit)의 뿌리. 도구는 tools/에, 결과는 global/ · countries/에 둔다 */
export const REPO_ROOT = path.resolve(TOOL_DIR, '..');
/** 원본 목록(sources.json): 사람이 고치고 도구가 읽는다 */
export const SOURCES = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'sources.json'), 'utf8'));

/** 요청에 붙이는 이름. 사람 · 저장소를 알 수 있는 값은 넣지 않는다 */
export const USER_AGENT = 'transit-data-fetch/1.0 (+static transit database)';

// ───────────────────────── 인자 · 캐시 ─────────────────────────

/** --key value · --flag 꼴의 인자를 읽는다 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 2) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    }
  }
  return out;
}

export const listArg = (v) => (typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null);

/** 원본 캐시 폴더: --cache, 없으면 환경 변수 TRANSIT_CACHE, 없으면 저장소 옆의 transit-cache */
export function cacheDir(args = {}) {
  const dir = path.resolve(args.cache || process.env.TRANSIT_CACHE || path.join(REPO_ROOT, '..', 'transit-cache'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 한국 OSM PBF 파일 자동 탐색:
 * 1) --pbf <경로>
 * 2) <캐시>/raw/geofabrik 안의 south-korea*.osm.pbf (하위 폴더 포함)
 * 3) 저장소 옆 plans-geo-cache/raw/geofabrik 안의 south-korea*.osm.pbf (하위 폴더 포함)
 */
export function findKoreaPbf(args, cache) {
  if (args.pbf) {
    const p = path.resolve(args.pbf);
    if (!fs.existsSync(p)) throw new Error(`PBF 파일이 없습니다: ${p}`);
    return p;
  }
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
      else if (/^south-korea.*\.osm\.pbf$/i.test(e.name)) {
        const st = fs.statSync(full);
        if (st.size > 1024 * 1024) found.push({ path: full, mtimeMs: st.mtimeMs, name: e.name });
      }
    }
  };
  for (const r of roots) walk(r);
  if (!found.length) {
    throw new Error(
      `한국 OSM PBF(south-korea*.osm.pbf)를 찾지 못했습니다.\n`
      + `탐색 위치: ${roots.join(', ')}\n`
      + `--pbf <경로>로 지정하거나 Geofabrik에서 받아 <캐시>/raw/geofabrik/에 두세요.`,
    );
  }
  // 가장 최근에 수정된 파일 우선
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found[0].path;
}

// ───────────────────────── 네트워크 · 파일 ─────────────────────────

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let lastRequestAt = 0;
async function politeWait(delayMs) {
  const wait = lastRequestAt + delayMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

/**
 * 주소를 받아 파일로 쓴다. 임시 파일(.part)에 받은 뒤 이름을 바꿔 반쯤 받은 파일이 남지 않게 한다.
 * 429 · 5xx · 연결 오류는 tries번까지 재시도한다.
 */
export async function download(url, file, { delayMs = 1000, tries = 4 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  for (let attempt = 1; ; attempt++) {
    await politeWait(delayMs);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.status === 429 || res.status >= 500) {
        const after = Number(res.headers.get('retry-after')) || 0;
        throw Object.assign(new Error(`HTTP ${res.status}`), { retryAfter: after * 1000 });
      }
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true });
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
      fs.renameSync(tmp, file);
      return fs.statSync(file).size;
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      if (err.fatal || attempt >= tries) throw new Error(`${url}: ${err.message}`);
      await sleep(Math.max(err.retryAfter || 0, 4000 * 3 ** (attempt - 1)));
    }
  }
}

export const readJson = (file, fallback = null) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);

export function writeJson(file, data, pretty = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pretty ? `${JSON.stringify(data, null, 2)}\n` : JSON.stringify(data));
  return fs.statSync(file).size;
}

/** SHA-256 앞 16자리 (geo 저장소 catalog.mjs와 동일한 규칙) */
export const sha16 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

/** 오늘 날짜(한국 날짜 YYYY-MM-DD) */
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

// ───────────────────────── CSV 파싱 (RFC 4180) ─────────────────────────

/** 따옴표 · 이스케이프("") · 내부 줄바꿈을 지원하는 RFC 4180 CSV 파서. 첫 줄을 헤더로 객체 배열을 돌려준다 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  // UTF-8 BOM 제거
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const n = text.length;
  for (; i < n; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < n && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const obj = {};
    const cols = rows[r];
    for (let c = 0; c < header.length; c++) obj[header[c]] = cols[c] ?? '';
    out.push(obj);
  }
  return out;
}

// ───────────────────────── 기하 · 좌표 ─────────────────────────

export const roundTo = (v, digits = 5) => Math.round(v * 10 ** digits) / 10 ** digits;

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

/** 두 좌표(lat1, lng1) - (lat2, lng2) 사이 대원거리(m) */
export function haversineM(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLng = (lng2 - lng1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Douglas-Peucker 선 단순화.
 * pts: [[lng, lat], ...]
 * tolM: 허용 오차(미터). 위도 코사인 보정으로 미터 단위 직교 거리를 잰다.
 */
export function simplifyPolyline(pts, tolM = 30) {
  const n = pts.length;
  if (n < 3) return pts;
  let midLat = 0;
  for (let i = 0; i < n; i++) midLat += pts[i][1];
  midLat /= n;
  const cosLat = Math.cos(midLat * RAD) || 1e-6;
  const M_PER_DEG = 111320;
  const t2 = tolM * tolM;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0] * cosLat * M_PER_DEG;
    const ay = pts[a][1] * M_PER_DEG;
    const dx = pts[b][0] * cosLat * M_PER_DEG - ax;
    const dy = pts[b][1] * M_PER_DEG - ay;
    const L = dx * dx + dy * dy;
    let maxD2 = 0;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] * cosLat * M_PER_DEG;
      const py = pts[i][1] * M_PER_DEG;
      const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      const ex = ax + t * dx - px;
      const ey = ay + t * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 > maxD2) { maxD2 = d2; maxI = i; }
    }
    if (maxD2 > t2 && maxI > a && maxI < b) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** 선 길이(m). pts: [[lng, lat], ...] */
export function polylineLengthM(pts) {
  let m = 0;
  for (let i = 1; i < pts.length; i++) m += haversineM(pts[i - 1][1], pts[i - 1][0], pts[i][1], pts[i][0]);
  return m;
}

// ───────────────────────── 이름 · 코드 ─────────────────────────

const KO_REGION = new Intl.DisplayNames(['ko'], { type: 'region' });
const EN_REGION = new Intl.DisplayNames(['en'], { type: 'region' });

export function countryNameKo(iso2) {
  try {
    const code = iso2.toUpperCase();
    const name = KO_REGION.of(code);
    if (!name || name === code) return null;
    return { name, nameEn: EN_REGION.of(code) };
  } catch {
    return null;
  }
}

export function slug(name) {
  const s = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length >= 2) return s.slice(0, 48).replace(/-+$/, '');
  let h = 0x811c9dc5;
  for (const ch of String(name || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `x${h.toString(36)}`;
}

// ───────────────────────── .env · 공공데이터포털 API ─────────────────────────

/** 저장소 뿌리의 .env 파일을 읽어 객체로 돌려준다(process.env가 우선) */
export function loadEnv(file = path.join(REPO_ROOT, '.env')) {
  const out = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let val = m[2];
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      out[m[1]] = val;
    }
  }
  return { ...out, ...process.env };
}

/** data.go.kr 일반 인증키(Decoding)를 읽는다. 없으면 오류 */
export function getDataGoKrKey() {
  const key = loadEnv().DATA_GO_KR_KEY?.trim();
  if (!key) throw new Error('DATA_GO_KR_KEY가 없습니다. .env.example을 참고해 c:\\git\\transit\\.env에 키를 설정하세요.');
  return key;
}

/**
 * 공공데이터포털 API를 파일 캐시와 함께 호출한다.
 * - cacheFile이 이미 있고 force=false면 캐시를 바로 돌려준다.
 * - serviceKey는 오류 메시지에 노출되지 않게 가린다.
 */
export async function fetchDataGoKr(url, params = {}, {
  key = getDataGoKrKey(),
  cacheFile = null,
  force = false,
  delayMs = 120,
  tries = 4,
  format = 'json', // 'json' | 'xml' | 'text'
  timeoutMs = 15000,
} = {}) {
  if (cacheFile && !force && fs.existsSync(cacheFile)) {
    const text = fs.readFileSync(cacheFile, 'utf8');
    return format === 'json' ? JSON.parse(text) : text;
  }
  const u = new URL(url);
  u.searchParams.set('serviceKey', key);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  const safeLabel = `${u.origin}${u.pathname}?${[...u.searchParams.entries()].filter(([k]) => k !== 'serviceKey').map(([k, v]) => `${k}=${v}`).join('&')}`;
  for (let attempt = 1; ; attempt++) {
    await politeWait(delayMs);
    try {
      const res = await fetch(u, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
      let parsed = text;
      if (format === 'json') {
        try {
          parsed = JSON.parse(text);
        } catch {
          if (text.includes('SERVICE_KEY_IS_NOT_REGISTERED') || text.includes('LIMITED_NUMBER_OF_SERVICE_REQUESTS')) {
            throw new Error(`API 오류: ${text.slice(0, 200)}`);
          }
          throw Object.assign(new Error(`JSON 파싱 실패: ${text.slice(0, 160)}`), { retry: true });
        }
        const hdr = parsed?.response?.header;
        if (hdr && hdr.resultCode && hdr.resultCode !== '00' && hdr.resultCode !== '0000') {
          throw new Error(`API resultCode=${hdr.resultCode} (${hdr.resultMsg})`);
        }
      }
      if (cacheFile) {
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        const tmp = `${cacheFile}.part`;
        fs.writeFileSync(tmp, format === 'json' ? JSON.stringify(parsed) : text, 'utf8');
        fs.renameSync(tmp, cacheFile);
      }
      return parsed;
    } catch (err) {
      if (!err.retry && attempt >= 2 && !/timeout|fetch failed|ECONNRESET|ETIMEDOUT/i.test(err.message)) {
        throw new Error(`${safeLabel} → ${err.message}`);
      }
      if (attempt >= tries) throw new Error(`${safeLabel} → ${err.message}`);
      await sleep(1500 * attempt);
    }
  }
}

/** TAGO / IIAC 응답의 items를 항상 배열로 정규화 */
export function apiItemsOf(res) {
  const items = res?.response?.body?.items;
  if (!items) return [];
  if (Array.isArray(items)) return items;
  if (Array.isArray(items.item)) return items.item;
  if (items.item && typeof items.item === 'object') return [items.item];
  return [];
}

// ───────────────────────── EUC-KR · XML · XLSX 파서 (의존성 0) ─────────────────────────

/** UTF-8 또는 EUC-KR 텍스트 파일을 자동 판별해 읽는다 */
export function readTextAuto(filePath) {
  const buf = fs.readFileSync(filePath);
  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  const sample = new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, Math.min(buf.length, 16384)));
  if (sample.includes('\uFFFD')) return new TextDecoder('euc-kr').decode(buf);
  return new TextDecoder('utf-8').decode(buf);
}

/** XML 엔티티 복원 */
export function unescapeXml(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

/** 단순 XML 응답에서 <item>...</item> 목록을 객체 배열로 뽑는다 */
export function parseXmlItems(xml) {
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const obj = {};
    for (const f of m[1].matchAll(/<([A-Za-z0-9_:-]+)>([\s\S]*?)<\/\1>/g)) {
      const val = f[2].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim();
      obj[f[1]] = unescapeXml(val);
    }
    out.push(obj);
  }
  return out;
}

/** ZIP 파일에서 조건에 맞는 항목만 압축 해제해 돌려준다 (XLSX · DOCX 공용) */
export function readZipEntries(filePath, pick = () => true) {
  const buf = fs.readFileSync(filePath);
  const out = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`유효한 ZIP 파일이 아닙니다: ${filePath}`);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let p = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (!pick(name)) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    out[name] = method === 0 ? raw : zlib.inflateRawSync(raw);
  }
  return out;
}

/** 엑셀 열 문자(A..Z, AA..) → 0-기반 열 번호 */
function colIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

/**
 * XLSX 첫 번째(또는 지정) 시트를 행 배열로 읽는다.
 * onRow 콜백을 주면 대용량(20만+ 행) 시트도 객체를 쌓지 않고 빠르게 순회한다.
 */
export function readXlsxSheet(filePath, { sheet = 'xl/worksheets/sheet1.xml', onRow = null } = {}) {
  const z = readZipEntries(filePath, (n) => n === 'xl/sharedStrings.xml' || n === sheet);
  const ssXml = z['xl/sharedStrings.xml']?.toString('utf8') ?? '';
  const sst = [];
  if (ssXml) {
    let idx = 0;
    while (true) {
      const s = ssXml.indexOf('<si>', idx);
      if (s < 0) break;
      const e = ssXml.indexOf('</si>', s + 4);
      if (e < 0) break;
      const chunk = ssXml.slice(s + 4, e);
      let text = '';
      let ti = 0;
      while (true) {
        const ts = chunk.indexOf('<t', ti);
        if (ts < 0) break;
        const gt = chunk.indexOf('>', ts + 2);
        const te = chunk.indexOf('</t>', gt + 1);
        if (gt < 0 || te < 0) break;
        text += unescapeXml(chunk.slice(gt + 1, te));
        ti = te + 4;
      }
      sst.push(text);
      idx = e + 5;
    }
  }
  const sheetXml = z[sheet]?.toString('utf8');
  if (!sheetXml) throw new Error(`XLSX 시트가 없습니다(${sheet}): ${filePath}`);

  const rows = onRow ? null : [];
  let pos = 0;
  let rowIndex = 0;
  while (true) {
    const rs = sheetXml.indexOf('<row', pos);
    if (rs < 0) break;
    const rgt = sheetXml.indexOf('>', rs + 4);
    const re = sheetXml.indexOf('</row>', rgt + 1);
    if (rgt < 0 || re < 0) break;
    const body = sheetXml.slice(rgt + 1, re);
    const arr = [];
    let ci = 0;
    while (true) {
      const cs = body.indexOf('<c ', ci);
      if (cs < 0) break;
      const cgt = body.indexOf('>', cs + 3);
      if (cgt < 0) break;
      const selfClosed = body[cgt - 1] === '/';
      const ce = selfClosed ? cgt : body.indexOf('</c>', cgt + 1);
      if (ce < 0) break;
      const attrs = body.slice(cs + 3, selfClosed ? cgt - 1 : cgt);
      const rm = attrs.match(/r="([A-Z]+)\d+"/);
      const col = rm ? colIndex(rm[1]) : arr.length;
      if (!selfClosed) {
        const inner = body.slice(cgt + 1, ce);
        const isShared = attrs.includes('t="s"');
        const isInline = attrs.includes('t="inlineStr"');
        let val = '';
        if (isInline) {
          const ts = inner.indexOf('<t');
          const tgt = ts >= 0 ? inner.indexOf('>', ts) : -1;
          const te = tgt >= 0 ? inner.indexOf('</t>', tgt) : -1;
          if (te >= 0) val = unescapeXml(inner.slice(tgt + 1, te));
        } else {
          const vs = inner.indexOf('<v>');
          const ve = vs >= 0 ? inner.indexOf('</v>', vs + 3) : -1;
          if (ve >= 0) {
            const raw = inner.slice(vs + 3, ve);
            val = isShared ? (sst[Number(raw)] ?? '') : unescapeXml(raw);
          }
        }
        arr[col] = val;
      }
      ci = selfClosed ? cgt + 1 : ce + 4;
    }
    if (onRow) onRow(arr, rowIndex);
    else rows.push(arr);
    rowIndex++;
    pos = re + 6;
  }
  return rows;
}

/** 엑셀 날짜 시리얼(1900 기준) → YYYY-MM-DD */
export function excelDateToIso(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 1000) return String(serial ?? '').trim() || null;
  const ms = Date.UTC(1899, 11, 30) + Math.round(n) * 86400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** 엑셀 시각 소수(0..1+) 또는 HH:MM[:SS] 문자열 → 자정 기준 분(0..1600) */
export function parseTimeToMin(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]) + (Number(hm[3] ?? 0) >= 30 ? 1 : 0);
  const f = Number(s);
  if (Number.isFinite(f) && f >= 0 && f < 2) return Math.round(f * 1440);
  const compact = s.match(/^(\d{2})(\d{2})(?:\d{2})?$/);
  if (compact) return Number(compact[1]) * 60 + Number(compact[2]);
  return null;
}

/** 자정 기준 분 → "HH:MM" (24시 이후는 "24:15"처럼 표기) */
export function minToHHMM(min) {
  if (min === null || min === undefined || !Number.isFinite(min)) return null;
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const mm = ((m % 60) + 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** 공공데이터 파일 탐색: --src 또는 <캐시>/raw/data-go-kr */
export function findRawDataFile(cache, pattern, explicitPath = null) {
  if (explicitPath) {
    const p = path.resolve(explicitPath);
    if (!fs.existsSync(p)) throw new Error(`원본 파일이 없습니다: ${p}`);
    return p;
  }
  const dir = path.join(cache, 'raw', 'data-go-kr');
  if (!fs.existsSync(dir)) throw new Error(`원본 폴더가 없습니다: ${dir}`);
  const hit = fs.readdirSync(dir).filter((f) => pattern.test(f)).sort().reverse()[0];
  if (!hit) throw new Error(`원본 파일을 찾지 못했습니다(${pattern}): ${dir}`);
  return path.join(dir, hit);
}

/** countries/kr/manifest.json의 특정 파일·출처 항목을 안전하게 병합 갱신한다 */
export function upsertCountryManifest(cc, { sources = [], files = [], removePrefix = null, meta = {} } = {}) {
  const dir = path.join(REPO_ROOT, 'countries', cc);
  const mf = path.join(dir, 'manifest.json');
  const m = readJson(mf);
  if (!m) throw new Error(`manifest.json이 없습니다: ${mf}`);
  Object.assign(m, meta, { builtAt: today() });

  // 출처 병합
  const srcMap = new Map((m.sources ?? []).map((s) => [s.id, s]));
  for (const sid of sources) {
    const def = SOURCES.sources[sid];
    if (!def) continue;
    const prev = srcMap.get(sid);
    srcMap.set(sid, {
      id: sid,
      name: def.name,
      categories: [...new Set([...(prev?.categories ?? []), ...(def.kind === 'osm' ? ['rail', 'subway', 'bus'] : [def.kind])])],
      license: def.license,
      ...(def.licenseUrl ? { licenseUrl: def.licenseUrl } : {}),
      attribution: def.attribution,
      ...(prev?.shareAlike ? { shareAlike: prev.shareAlike } : {}),
    });
  }
  m.sources = [...srcMap.values()];

  // 파일 병합
  let list = [...(m.files ?? [])];
  if (removePrefix) list = list.filter((f) => !f.file.startsWith(removePrefix));
  const byFile = new Map(list.map((f) => [f.file, f]));
  for (const f of files) {
    const full = path.join(dir, f.file);
    const buf = fs.readFileSync(full);
    byFile.set(f.file, {
      ...byFile.get(f.file),
      ...f,
      bytes: buf.length,
      gz: zlib.gzipSync(buf).length,
      hash: sha16(buf),
    });
  }
  m.files = [...byFile.values()];
  writeJson(mf, m, true);
  return m;
}
