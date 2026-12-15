import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail } from './errors.mjs';

const WINDOWS_RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function randomHex(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function assertSafeRel(rel, label = '路径') {
  if (typeof rel !== 'string' || rel.trim() === '') {
    fail('config-bad-path', `${label} 必须是非空字符串`);
  }
  if (rel.includes('\0')) fail('config-bad-path', `${label} 含非法字符`);
  if (/^[A-Za-z]:/.test(rel) || rel.startsWith('\\\\') || rel.startsWith('//')) {
    fail('config-bad-path', `${label} 不允许绝对路径或盘符：${rel}`);
  }
  if (path.isAbsolute(rel) || rel.startsWith('/') || rel.startsWith('\\')) {
    fail('config-bad-path', `${label} 不允许绝对路径：${rel}`);
  }
  const parts = rel.split(/[\\/]+/);
  if (parts.some((part) => part === '..')) {
    fail('config-bad-path', `${label} 不允许跳出工作区（..）：${rel}`);
  }
  if (parts.some((part) => part === '')) {
    fail('config-bad-path', `${label} 含空路径段：${rel}`);
  }
  const normalized = parts.filter((part) => part !== '.').join('/');
  if (!normalized) fail('config-bad-path', `${label} 不能只指向当前目录`);
  return normalized;
}

export function resolveInside(root, rel, label = '路径') {
  const normalized = assertSafeRel(rel, label);
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, normalized);
  const relative = path.relative(rootAbs, abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    fail('path-escape', `${label} 跳出工作区：${rel}`);
  }
  return abs;
}

export function relFrom(root, abs) {
  return toPosix(path.relative(path.resolve(root), abs));
}

export function exists(abs) {
  try {
    fs.lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

export function isDirectory(abs) {
  try {
    return fs.lstatSync(abs).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(abs) {
  try {
    return fs.lstatSync(abs).isFile();
  } catch {
    return false;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function atomicWriteFile(abs, data, { encoding = null, retries = 6, delayMs = 15 } = {}) {
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.ws.tmp-${process.pid}-${randomHex(6)}`);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), encoding || 'utf8');
  let fd = null;
  let closed = false;
  try {
    fd = fs.openSync(tmp, 'wx', 0o666);
    fs.writeSync(fd, buffer, 0, buffer.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    closed = true;
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        fs.renameSync(tmp, abs);
        return;
      } catch (error) {
        lastError = error;
        if (!WINDOWS_RETRY.has(error.code) || attempt === retries) break;
        await sleep(delayMs * (attempt + 1));
      }
    }
    throw lastError;
  } finally {
    if (fd !== null && !closed) {
      try { fs.closeSync(fd); } catch { /* 已经关掉了 */ }
    }
    try {
      if (exists(tmp)) fs.unlinkSync(tmp);
    } catch { /* 临时文件可能已经被 rename 走了 */ }
  }
}

export function writeFileSyncSafe(abs, data) {
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  fs.writeFileSync(abs, buffer);
}

export function copyFileBackedUp(root, absSrc, backupDirRel, stamp) {
  const backupRel = `${backupDirRel}/${stamp}/${relFrom(root, absSrc)}`;
  const backupAbs = resolveInside(root, backupRel, '备份路径');
  fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
  fs.copyFileSync(absSrc, backupAbs);
  return backupRel;
}

export function walkFiles(rootAbs, relDir = '', { skipNames = new Set(), skipDirs = new Set(), maxFiles = 20000 } = {}) {
  const out = [];
  const base = relDir ? path.join(rootAbs, ...relDir.split('/')) : rootAbs;
  if (!isDirectory(base)) return out;
  const stack = [''];
  while (stack.length > 0) {
    const sub = stack.pop();
    const dirAbs = sub ? path.join(base, ...sub.split('/')) : base;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (skipNames.has(entry.name)) continue;
      if (entry.name.startsWith('.ws.tmp-')) continue;
      const childRel = sub ? `${sub}/${entry.name}` : entry.name;
      const childAbs = path.join(dirAbs, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        stack.push(childRel);
      } else if (entry.isFile()) {
        out.push(childRel);
        if (out.length >= maxFiles) return out;
      }
    }
  }
  return out.sort();
}

export function stampForBackup(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${randomHex(2)}`;
}
