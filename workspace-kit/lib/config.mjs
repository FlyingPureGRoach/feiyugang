import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceError, fail } from './errors.mjs';
import { assertSafeRel } from './fs-safe.mjs';

export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_PATHS = Object.freeze({
  agent: 'AGENT.md',
  handoff: '交接.md',
  knowledge: 'knowledge-trees',
  decisions: 'decisions',
  events: 'events',
  cache: '.workspace/cache',
  archive: '_archive_backup/ws-kit'
});

export const LIMIT_DEFAULTS = Object.freeze({
  agentMaxChars: 8000,
  handoffMaxChars: 2500,
  activeDecisionMax: 40,
  activeDecisionMaxChars: 60000,
  eventMonthMaxFiles: 500
});

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion', 'preset', 'kitVersion', 'name', 'description',
  'modules', 'limits', 'paths', 'providers', 'watch'
]);

const PATH_KEYS = Object.keys(DEFAULT_PATHS);

export function kitVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function loadPreset(id) {
  const safe = /^[a-z0-9-]+$/.test(String(id)) ? String(id) : null;
  if (!safe) return null;
  const file = path.join(KIT_DIR, 'presets', `${safe}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listPresets() {
  const dir = path.join(KIT_DIR, 'presets');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -5))
    .sort();
}

export function buildInitialConfig(presetId, { name = path.basename(process.cwd()) } = {}) {
  const preset = loadPreset(presetId);
  if (!preset) fail('preset-unknown', `没有名为 ${presetId} 的预设（可选：${listPresets().join(' / ')}）`);
  return {
    schemaVersion: 1,
    name,
    preset: preset.id,
    kitVersion: kitVersion(),
    modules: [...preset.modules],
    limits: { ...LIMIT_DEFAULTS, ...(preset.limits || {}) },
    paths: { ...DEFAULT_PATHS },
    providers: {},
    watch: []
  };
}

function lineOfKey(text, key) {
  const lines = text.split(/\r?\n/);
  const needle = `"${key}"`;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes(needle)) return i + 1;
  }
  return null;
}

function lineFromJsonError(text, error) {
  const message = String(error?.message || '');
  const posMatch = message.match(/position\s+(\d+)/i);
  if (posMatch) {
    const pos = Number(posMatch[1]);
    return text.slice(0, pos).split(/\r?\n/).length;
  }
  const lineMatch = message.match(/line\s+(\d+)/i);
  return lineMatch ? Number(lineMatch[1]) : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateConfig(raw, text = '', warnings = []) {
  if (!isPlainObject(raw)) {
    fail('config-invalid', 'workspace.json 顶层必须是一个对象', { path: 'workspace.json', line: 1 });
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      warnings.push({ code: 'config-unknown-field', path: 'workspace.json', line: lineOfKey(text, key), message: `未知配置项 ${key}（已保留，不参与本次运行）` });
    }
  }
  if (raw.schemaVersion !== 1) {
    fail('config-invalid', `schemaVersion 必须是 1，当前是 ${JSON.stringify(raw.schemaVersion)}`, {
      path: 'workspace.json', line: lineOfKey(text, 'schemaVersion')
    });
  }
  if (typeof raw.preset !== 'string' || raw.preset.trim() === '') {
    fail('config-invalid', 'preset 必须是非空字符串', { path: 'workspace.json', line: lineOfKey(text, 'preset') });
  }
  const preset = loadPreset(raw.preset);
  if (!preset) {
    fail('config-invalid', `没有名为 ${raw.preset} 的预设（可选：${listPresets().join(' / ')}）`, {
      path: 'workspace.json', line: lineOfKey(text, 'preset')
    });
  }
  const modules = raw.modules === undefined ? preset?.modules : raw.modules;
  if (!Array.isArray(modules) || modules.length === 0) {
    fail('config-invalid', 'modules 必须是非空数组', { path: 'workspace.json', line: lineOfKey(text, 'modules') });
  }
  const seen = new Set();
  for (const entry of modules) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      fail('config-invalid', 'modules 里的每一项都必须是非空字符串', { path: 'workspace.json', line: lineOfKey(text, 'modules') });
    }
    if (seen.has(entry)) {
      fail('config-invalid', `modules 里重复声明了 ${entry}`, { path: 'workspace.json', line: lineOfKey(text, 'modules') });
    }
    seen.add(entry);
    const looksLikePath = entry.includes('/') || entry.includes('\\') || entry.startsWith('.') || entry.endsWith('.mjs');
    if (looksLikePath) {
      try {
        assertSafeRel(entry, `模块 ${entry}`);
      } catch (error) {
        fail('config-invalid', error.message, { path: 'workspace.json', line: lineOfKey(text, 'modules') });
      }
    } else if (!/^[a-z0-9_-]+$/.test(entry)) {
      fail('config-invalid', `模块名不合法：${entry}`, { path: 'workspace.json', line: lineOfKey(text, 'modules') });
    }
  }
  const limits = { ...LIMIT_DEFAULTS, ...(preset?.limits || {}) };
  if (raw.limits !== undefined) {
    if (!isPlainObject(raw.limits)) {
      fail('config-invalid', 'limits 必须是对象', { path: 'workspace.json', line: lineOfKey(text, 'limits') });
    }
    for (const [key, value] of Object.entries(raw.limits)) {
      if (!(key in LIMIT_DEFAULTS)) {
        fail('config-invalid', `limits 里有不认识的项：${key}`, { path: 'workspace.json', line: lineOfKey(text, key) });
      }
      if (!Number.isInteger(value) || value <= 0) {
        fail('config-invalid', `limits.${key} 必须是正整数`, { path: 'workspace.json', line: lineOfKey(text, key) });
      }
      limits[key] = value;
    }
  }
  const paths = { ...DEFAULT_PATHS };
  if (raw.paths !== undefined) {
    if (!isPlainObject(raw.paths)) {
      fail('config-invalid', 'paths 必须是对象', { path: 'workspace.json', line: lineOfKey(text, 'paths') });
    }
    for (const [key, value] of Object.entries(raw.paths)) {
      if (!PATH_KEYS.includes(key)) {
        fail('config-invalid', `paths 里有不认识的项：${key}`, { path: 'workspace.json', line: lineOfKey(text, key) });
      }
      if (typeof value !== 'string') {
        fail('config-invalid', `paths.${key} 必须是字符串`, { path: 'workspace.json', line: lineOfKey(text, key) });
      }
      try {
        paths[key] = assertSafeRel(value, `paths.${key}`);
      } catch (error) {
        fail('config-invalid', error.message, { path: 'workspace.json', line: lineOfKey(text, key) });
      }
    }
  }
  const providers = raw.providers === undefined ? {} : raw.providers;
  if (!isPlainObject(providers)) {
    fail('config-invalid', 'providers 必须是对象', { path: 'workspace.json', line: lineOfKey(text, 'providers') });
  }
  for (const [key, value] of Object.entries(providers)) {
    if (!(value === true || value === false || value === null || typeof value === 'string')) {
      fail('config-invalid', `providers.${key} 只能是 true/false/字符串/null`, { path: 'workspace.json', line: lineOfKey(text, key) });
    }
  }
  const watch = raw.watch === undefined ? [] : raw.watch;
  if (!Array.isArray(watch)) {
    fail('config-invalid', 'watch 必须是路径数组', { path: 'workspace.json', line: lineOfKey(text, 'watch') });
  }
  const safeWatch = [];
  for (const entry of watch) {
    if (typeof entry !== 'string') {
      fail('config-invalid', 'watch 里每一项都必须是字符串', { path: 'workspace.json', line: lineOfKey(text, 'watch') });
    }
    try {
      safeWatch.push(assertSafeRel(entry, 'watch'));
    } catch (error) {
      fail('config-invalid', error.message, { path: 'workspace.json', line: lineOfKey(text, 'watch') });
    }
  }
  const config = {
    ...raw,
    schemaVersion: 1,
    preset: raw.preset,
    kitVersion: typeof raw.kitVersion === 'string' ? raw.kitVersion : kitVersion(),
    modules: [...modules],
    limits,
    paths,
    providers: { ...providers },
    watch: safeWatch
  };
  return config;
}

export function loadConfig(root, { warnings = [] } = {}) {
  const file = path.join(path.resolve(root), 'workspace.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error.code === 'ENOENT') {
      fail('config-missing', '找不到 workspace.json，请先运行 ws init 或确认工作目录', { path: 'workspace.json' });
    }
    fail('config-unreadable', `读不了 workspace.json：${error.message}`, { path: 'workspace.json' });
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    fail('config-invalid', `workspace.json 不是合法 JSON：${error.message}`, {
      path: 'workspace.json',
      line: lineFromJsonError(text, error)
    });
  }
  return { root: path.resolve(root), file, text, config: validateConfig(raw, text, warnings), warnings };
}

export function providerAvailable(config, name) {
  const value = config.providers?.[name];
  return value === true || (typeof value === 'string' && value.trim() !== '');
}

export function loadConfigForDoctor(root) {
  const warnings = [];
  try {
    return loadConfig(root, { warnings });
  } catch (error) {
    if (error instanceof WorkspaceError && !['config-missing', 'config-bad-path'].includes(error.code)) {
      return { root: path.resolve(root), config: null, error, warnings };
    }
    return { root: path.resolve(root), config: null, error, warnings };
  }
}
