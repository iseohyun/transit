/**
 * OurAirports 공개 CSV(airports.csv · countries.csv)를 캐시 폴더로 받는다.
 * 이미 받은 파일이 있으면 건너뛴다(--force로 강제 재수집).
 *
 * 쓰는 법: node tools/fetch-airports.mjs [--cache <폴더>] [--force] [--delay 500]
 */
import fs from 'node:fs';
import path from 'node:path';
import { SOURCES, cacheDir, download, parseArgs, readJson, today, writeJson } from './lib.mjs';

const args = parseArgs();
const cache = cacheDir(args);
const force = Boolean(args.force);
const delayMs = Number(args.delay) || 500;
const rawDir = path.join(cache, 'raw', 'ourairports');
const logFile = path.join(rawDir, 'fetch-log.json');
const prevLog = readJson(logFile, {});
const src = SOURCES.sources.ourairports;

const entries = [
  ['airports.csv', src.files.airports],
  ['countries.csv', src.files.countries],
];

const nextLog = { ...prevLog, source: 'ourairports', files: { ...(prevLog.files || {}) } };
for (const [name, url] of entries) {
  const target = path.join(rawDir, name);
  if (!force && fs.existsSync(target) && fs.statSync(target).size > 0) {
    const bytes = fs.statSync(target).size;
    console.log(`건너뜀(캐시 있음): ${name} (${(bytes / 1024).toFixed(0)}KB)`);
    nextLog.files[name] ??= { url, bytes, fetchedAt: prevLog.fetchedAt ?? today() };
    continue;
  }
  console.log(`받는 중: ${url}`);
  const bytes = await download(url, target, { delayMs });
  console.log(`  완료: ${name} (${(bytes / 1024).toFixed(0)}KB)`);
  nextLog.files[name] = { url, bytes, fetchedAt: today() };
  nextLog.fetchedAt = today();
}
nextLog.fetchedAt ??= today();
writeJson(logFile, nextLog, true);
console.log(`OurAirports 캐시 준비 완료: ${rawDir}`);
