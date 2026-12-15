import fs from 'node:fs';
import path from 'node:path';
import { resolveInside, walkFiles, atomicWriteFile, randomHex, sha256 } from './fs-safe.mjs';
import { WorkspaceError, fail } from './errors.mjs';
import { snapshotWatch } from './watch.mjs';

export const EVENT_TYPES = Object.freeze([
  'tests.run', 'verify.run', 'handoff.update', 'version.change', 'repair', 'note'
]);

export const EVENT_STREAMS = Object.freeze(['tests', 'verify', 'handoff', 'version', 'repair', 'notes']);

const STREAM_ALLOWED_TYPES = Object.freeze({
  tests: ['tests.run'],
  verify: ['verify.run'],
  handoff: ['handoff.update'],
  version: ['version.change'],
  repair: ['repair'],
  notes: ['note']
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateEventPayload(type, payload) {
  if (!EVENT_TYPES.includes(type)) {
    fail('event-type-unknown', `不认识的事件类型 ${type}（可用：${EVENT_TYPES.join(' / ')}）`);
  }
  if (!isPlainObject(payload)) fail('event-payload-invalid', '事件内容必须是 JSON 对象');
  if (type === 'tests.run') {
    if (!Number.isInteger(payload.exit)) fail('event-payload-invalid', 'tests.run 需要整数 exit');
    for (const key of ['passed', 'failed']) {
      if (payload[key] !== undefined && (!Number.isInteger(payload[key]) || payload[key] < 0)) {
        fail('event-payload-invalid', `tests.run 的 ${key} 必须是非负整数`);
      }
    }
    if (payload.command !== undefined && typeof payload.command !== 'string') {
      fail('event-payload-invalid', 'tests.run 的 command 必须是字符串');
    }
    if (payload.note !== undefined && typeof payload.note !== 'string') {
      fail('event-payload-invalid', 'tests.run 的 note 必须是字符串');
    }
  }
  return payload;
}

export function parseDateOption(value) {
  if (!value) return new Date();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) fail('bad-date', `时间格式不对：${value}`);
  return date;
}

export function todayString(date) {
  return date.toISOString().slice(0, 10);
}

function compactTs(date) {
  return date.toISOString().replace(/[-:.]/g, '');
}

function slugActor(actor) {
  const text = String(actor || 'cli').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return text || 'anon';
}

export async function addEvent(root, config, { stream, type, payload, actor = 'cli', now } = {}) {
  if (!EVENT_STREAMS.includes(stream)) {
    fail('event-stream-invalid', `不认识的流水类型 ${stream}（可用：${EVENT_STREAMS.join(' / ')}）`);
  }
  if (!STREAM_ALLOWED_TYPES[stream].includes(type)) {
    fail('event-stream-type-mismatch', `流水 ${stream} 不能记录 ${type}（允许：${STREAM_ALLOWED_TYPES[stream].join(' / ')}）`);
  }
  validateEventPayload(type, payload);
  const date = now instanceof Date ? now : parseDateOption(now);
  const ts = date.toISOString();
  const month = ts.slice(0, 7);
  const writer = `${slugActor(actor)}-${process.pid}-${randomHex(4)}`;
  const event = {
    schemaVersion: 1,
    id: `${compactTs(date)}-${randomHex(6)}`,
    ts,
    stream,
    type,
    actor: String(actor || 'cli'),
    writer,
    payload
  };
  const rel = `${config.paths.events}/${stream}/${month}/${compactTs(date)}-${randomHex(6)}.json`;
  const abs = resolveInside(root, rel, '事件路径');
  await atomicWriteFile(abs, `${JSON.stringify(event, null, 2)}\n`);
  let snapshotRel = null;
  if (stream === 'tests' && type === 'tests.run') {
    snapshotRel = `${config.paths.cache}/tests.json`;
    const snapshot = {
      schemaVersion: 1,
      finishedAt: ts,
      command: payload.command || '',
      exit: payload.exit,
      passed: payload.passed ?? 0,
      failed: payload.failed ?? 0,
      note: payload.note || '',
      files: snapshotWatch(root, config).files
    };
    await atomicWriteFile(resolveInside(root, snapshotRel, '测试快照路径'), `${JSON.stringify(snapshot, null, 2)}\n`);
  }
  return { event, file: rel, snapshot: snapshotRel };
}

export function listEvents(root, config, { stream = null } = {}) {
  const events = [];
  const malformed = [];
  const baseRel = stream ? `${config.paths.events}/${stream}` : config.paths.events;
  const baseAbs = resolveInside(root, baseRel);
  if (!fs.existsSync(baseAbs)) return { events, malformed };
  for (const rel of walkFiles(baseAbs, '', { maxFiles: 100000 })) {
    if (!rel.endsWith('.json')) continue;
    const abs = path.join(baseAbs, ...rel.split('/'));
    const relDisplay = `${baseRel}/${rel}`;
    let raw;
    let parsed;
    try {
      raw = fs.readFileSync(abs, 'utf8');
      parsed = JSON.parse(raw);
    } catch (error) {
      malformed.push({ path: relDisplay, message: `不是合法 JSON：${error.message}` });
      continue;
    }
    if (!isPlainObject(parsed) || typeof parsed.id !== 'string' || typeof parsed.ts !== 'string'
      || typeof parsed.stream !== 'string' || typeof parsed.type !== 'string'
      || !EVENT_TYPES.includes(parsed.type) || !isPlainObject(parsed.payload)) {
      malformed.push({ path: relDisplay, message: '缺少事件必需字段或字段类型不对' });
      continue;
    }
    events.push({ ...parsed, _file: relDisplay });
  }
  events.sort((a, b) => (a.ts === b.ts ? a._file.localeCompare(b._file) : a.ts.localeCompare(b.ts)));
  return { events, malformed };
}

export function countEventFilesByMonth(root, config) {
  const baseAbs = resolveInside(root, config.paths.events);
  const counts = {};
  if (!fs.existsSync(baseAbs)) return counts;
  for (const rel of walkFiles(baseAbs, '', { maxFiles: 100000 })) {
    if (!rel.endsWith('.json')) continue;
    const parts = rel.split('/');
    if (parts.length < 3) continue;
    const key = `${parts[0]}/${parts[1]}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

export { WorkspaceError };
