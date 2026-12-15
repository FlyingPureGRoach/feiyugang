import fs from 'node:fs';
import { resolveInside, walkFiles, isDirectory, isFile, sha256, toPosix, relFrom } from './fs-safe.mjs';

const HARD_SKIP_DIRS = new Set([
  '.git', 'node_modules', '.workspace',
  '_archive_backup', '_archive_temp', '_archive_tools', '_archive'
]);

export function generatedIndexPaths(config) {
  return [`${config.paths.knowledge}/index.md`, `${config.paths.decisions}/index.md`];
}

export function collectWatchFiles(root, config) {
  const rootAbs = root;
  const prefixes = [config.paths.events, config.paths.cache, config.paths.archive];
  const generated = new Set(generatedIndexPaths(config));
  const out = new Set();
  const roots = [config.paths.agent, config.paths.handoff, config.paths.knowledge, config.paths.decisions, ...config.watch];
  for (const rel of roots) {
    const abs = resolveInside(rootAbs, rel);
    if (isFile(abs)) {
      out.add(relFrom(rootAbs, abs));
    } else if (isDirectory(abs)) {
      for (const child of walkFiles(rootAbs, rel, { skipDirs: HARD_SKIP_DIRS })) {
        const full = `${rel}/${child}`;
        out.add(full);
      }
    }
  }
  return [...out]
    .filter((rel) => !generated.has(rel))
    .filter((rel) => !prefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`)))
    .filter((rel) => !rel.split('/').some((part) => HARD_SKIP_DIRS.has(part) || part.startsWith('_archive')))
    .filter((rel) => !rel.endsWith('.tmp') && !rel.includes('/.ws.tmp-'))
    .sort();
}

export function snapshotWatch(root, config) {
  const files = {};
  const mtimes = {};
  for (const rel of collectWatchFiles(root, config)) {
    const abs = resolveInside(root, rel);
    try {
      const buf = fs.readFileSync(abs);
      files[rel] = sha256(buf);
      mtimes[rel] = fs.statSync(abs).mtimeMs;
    } catch { /* 文件可能在扫描时消失，跳过它 */ }
  }
  return { files, mtimes };
}

export function newestSourceMtime(mtimes, config) {
  let newest = 0;
  for (const [rel, mtime] of Object.entries(mtimes)) {
    if (rel === config.paths.handoff) continue;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

export function mapDiff(expected = {}, actual = {}) {
  const changed = [];
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of [...keys].sort()) {
    if (expected[key] !== actual[key]) changed.push(key);
  }
  return changed;
}
