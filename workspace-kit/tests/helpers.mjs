import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_CLI = path.join(KIT_DIR, 'ws.mjs');
export const NOW = '2026-12-15T10:00:00.000Z';

export function tempRoot(prefix = 'feiyugang-ws-kit-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cli(root, args, { cliPath = null, cwd = root, env = {} } = {}) {
  const target = cliPath || path.join(root, 'tools', 'workspace-kit', 'ws.mjs');
  const result = spawnSync(process.execPath, [target, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env }
  });
  let json = null;
  const trimmed = (result.stdout || '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { json = JSON.parse(trimmed); } catch { /* 不是 JSON 输出 */ }
  }
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    json,
    ok: result.status === 0
  };
}

export function initFixture(preset = 'code', { name = null } = {}) {
  const root = tempRoot();
  const args = ['init', root, '--preset', preset];
  if (name) args.push('--name', name);
  const result = cli(root, args, { cliPath: SOURCE_CLI, cwd: KIT_DIR });
  if (result.status !== 0) {
    throw new Error(`init ${preset} failed: ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return root;
}

export function write(root, rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}

export function read(root, rel) {
  return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
}

export function exists(root, rel) {
  return fs.existsSync(path.join(root, ...rel.split('/')));
}

export function leafMarkdown({
  id = 'leaf-1', title = '一条叶子', when = '排查这类问题时', status = 'active', reviewBy = '2027-12-31', body = '\n正文。\n'
} = {}) {
  const whenBlock = Array.isArray(when)
    ? `\n${when.map((item) => `- ${item}`).join('\n')}`
    : ` ${when}`;
  return `---\nid: ${id}\ntitle: ${title}\nwhen:${whenBlock}\nstatus: ${status}\nreviewBy: ${reviewBy}\n---\n${body}`;
}

export function decisionMarkdown({
  id = '0001', title = '一条决策', status = 'active', scope = '整个工作区', date = '2026-12-15', body = '\n正文。\n'
} = {}) {
  return `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\nscope: ${scope}\ndate: ${date}\n---\n${body}`;
}

export function cleanFlow(preset = 'code', { leaf = true } = {}) {
  const root = initFixture(preset);
  if (leaf) write(root, 'knowledge-trees/first.md', leafMarkdown());
  const gen = cli(root, ['generate']);
  if (!gen.ok) throw new Error(`generate failed: ${gen.stdout}${gen.stderr}`);
  const verify = cli(root, ['verify', '--now', NOW]);
  if (!verify.ok) throw new Error(`verify failed: ${verify.stdout}${verify.stderr}`);
  const tests = cli(root, ['event', 'add', 'tests', 'tests.run', JSON.stringify({ command: 'fake-tests', exit: 0, passed: 3, failed: 0 })]);
  if (!tests.ok) throw new Error(`tests event failed: ${tests.stdout}${tests.stderr}`);
  return root;
}

export function setMtime(root, rel, date) {
  fs.utimesSync(path.join(root, ...rel.split('/')), date, date);
}

export function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsonFiles(abs));
    else if (entry.name.endsWith('.json')) out.push(abs);
  }
  return out;
}
