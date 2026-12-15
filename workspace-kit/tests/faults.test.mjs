import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  NOW, SOURCE_CLI, initFixture, cli, write, read, exists, leafMarkdown, decisionMarkdown, cleanFlow, listJsonFiles
} from './helpers.mjs';

const execFileAsync = promisify(execFile);

function dispose(t, root) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('事件: 12 个并发写入不丢不撞，文件不可变、按月分片，非法载荷被拒', async (t) => {
  const root = dispose(t, initFixture('all'));
  const kit = path.join(root, 'tools/workspace-kit/ws.mjs');
  const jobs = [];
  for (let i = 0; i < 12; i++) {
    const type = i % 3 === 0 ? 'tests.run' : 'note';
    const stream = type === 'tests.run' ? 'tests' : 'notes';
    const payload = type === 'tests.run'
      ? JSON.stringify({ command: `job-${i}`, exit: i % 2, passed: 1, failed: i % 2 })
      : JSON.stringify({ n: i, text: `并发${i}` });
    jobs.push(execFileAsync(process.execPath, [kit, 'event', 'add', stream, type, payload, '--actor', `worker-${i}`], {
      cwd: root, encoding: 'utf8'
    }).then((r) => ({ i, ok: true, stdout: r.stdout }), (e) => ({ i, ok: false, error: e })));
  }
  const results = await Promise.all(jobs);
  for (const r of results) assert.equal(r.ok, true, `job ${r.i} failed: ${r.error?.stdout}${r.error?.stderr}`);

  const list = cli(root, ['event', 'list', '--json']);
  assert.equal(list.ok, true, list.stderr);
  assert.equal(list.json.malformed.length, 0, JSON.stringify(list.json.malformed));
  const notes = list.json.events.filter((e) => e.stream === 'notes');
  const tests = list.json.events.filter((e) => e.stream === 'tests');
  assert.equal(notes.length, 8);
  assert.equal(tests.length, 4);
  assert.equal(new Set(list.json.events.map((e) => e.id)).size, 12);
  assert.deepEqual(notes.map((e) => e.payload.n).sort((a, b) => a - b), [1, 2, 4, 5, 7, 8, 10, 11]);
  const noteFiles = listJsonFiles(path.join(root, 'events/notes'));
  assert.equal(noteFiles.length, 8);
  assert.equal(noteFiles.every((f) => /events[\\/]notes[\\/]2026-12[\\/]/.test(f)), true);
  for (const f of noteFiles) {
    const evt = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(evt.schemaVersion, 1);
    assert.equal(typeof evt.id, 'string');
    assert.equal(evt.id.length > 10, true);
    const mtime1 = fs.statSync(f).mtimeMs;
    fs.utimesSync(f, new Date(mtime1 - 5000), new Date(mtime1 - 5000));
    const mtime2 = fs.statSync(f).mtimeMs;
    assert.equal(mtime2 < mtime1, true);
  }
  // 测试快照落在缓存里，最后一次并发写完仍是有效 JSON
  const snapshot = JSON.parse(read(root, '.workspace/cache/tests.json'));
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(Number.isInteger(snapshot.exit), true);
  assert.equal(typeof snapshot.finishedAt, 'string');
  // 新写入的事件文件不会被再次改写：再写一条，老文件哈希不变
  const before = Object.fromEntries(noteFiles.map((f) => [f, fs.readFileSync(f, 'utf8')]));
  assert.equal(cli(root, ['event', 'add', 'notes', 'note', JSON.stringify({ n: 99 })]).ok, true);
  for (const [f, text] of Object.entries(before)) assert.equal(fs.readFileSync(f, 'utf8'), text);

  const badType = cli(root, ['event', 'add', 'notes', 'not.a.type', '{}']);
  assert.equal(badType.status, 2);
  const badPayload = cli(root, ['event', 'add', 'tests', 'tests.run', '{"exit":"0"}']);
  assert.equal(badPayload.status, 2);
  const badJson = cli(root, ['event', 'add', 'notes', 'note', '{oops']);
  assert.equal(badJson.status, 2);
  assert.equal(listJsonFiles(path.join(root, 'events/notes')).length, 9);
  const badStream = cli(root, ['event', 'add', 'nope', 'note', '{}']);
  assert.equal(badStream.status, 2);
});

test('事件: notes 流拒绝 tests.run；tests 流测试快照记录文件哈希，变更后 doctor 报 tests-stale', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'knowledge-trees/a.md', leafMarkdown({ id: 'a', title: '甲' }));
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);
  assert.equal(cli(root, ['event', 'add', 'notes', 'tests.run', '{"exit":0}']).status, 2);
  assert.equal(cli(root, ['event', 'add', 'tests', 'tests.run', '{"exit":0,"passed":2,"failed":0,"command":"node --test"}']).ok, true);
  const snap = JSON.parse(read(root, '.workspace/cache/tests.json'));
  assert.equal(snap.exit, 0);
  assert.equal(snap.passed, 2);
  assert.equal(snap.command, 'node --test');
  assert.equal(typeof snap.files['knowledge-trees/a.md'], 'string');
  assert.equal('交接.md' in snap.files, true);
  let doctor = cli(root, ['doctor', '--json']);
  assert.equal(doctor.json.warnings.some((w) => w.code === 'tests-stale' || w.code === 'handoff-stale'), false, JSON.stringify(doctor.json));

  // 改叶子后测试快照过期；重跑通过后恢复
  const leafPath = path.join(root, 'knowledge-trees/a.md');
  fs.appendFileSync(leafPath, '\n新增一段。\n', 'utf8');
  const now = Date.now();
  fs.utimesSync(leafPath, new Date(now + 5000), new Date(now + 5000));
  doctor = cli(root, ['doctor', '--json']);
  let codes = doctor.json.warnings.map((w) => w.code);
  assert.equal(codes.includes('tests-stale'), true, JSON.stringify(doctor.json));
  assert.equal(codes.includes('handoff-stale'), true);
  assert.equal(codes.includes('unverified-changes'), true);
  // 失败测试 → 快照记失败
  assert.equal(cli(root, ['event', 'add', 'tests', 'tests.run', '{"exit":1,"passed":1,"failed":1}']).ok, true);
  assert.equal(cli(root, ['doctor', '--json']).json.warnings.some((w) => w.code === 'tests-failed'), true);
  // 新测试通过后 tests-failed 消失
  fs.appendFileSync(path.join(root, '交接.md'), '\n更新说明。\n', 'utf8');
  assert.equal(cli(root, ['event', 'add', 'tests', 'tests.run', '{"exit":0,"passed":2,"failed":0}']).ok, true);
  doctor = cli(root, ['doctor', '--json']);
  codes = doctor.json.warnings.map((w) => w.code);
  assert.equal(codes.includes('tests-failed'), false);
});

test('故障注入: 抛错模块/未知模块/坏接口不会拖垮内置检查和其他模块', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'tools/mods/boom.mjs', [
    'export default {',
    '  id: "boom",',
    '  apiVersion: 1,',
    '  check() { throw new Error("故意炸"); },',
    '  generate() { throw new Error("生成也炸"); }',
    '};',
    ''
  ].join('\n'));
  write(root, 'tools/mods/invalid.mjs', 'export default { id: "half", apiVersion: 2, check() { return { findings: [] }; } };\n');
  const config = JSON.parse(read(root, 'workspace.json'));
  config.modules = [...config.modules, 'tools/mods/boom.mjs', 'tools/mods/invalid.mjs', 'no-such-module'];
  write(root, 'workspace.json', JSON.stringify(config, null, 2));
  assert.equal(cli(root, ['generate']).status, 1);
  const verify = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(verify.status, 1);
  const resultIds = verify.json.results.map((r) => r.id);
  for (const id of ['core', 'links', 'limits', 'knowledge', 'boom']) assert.equal(resultIds.includes(id), true, JSON.stringify(resultIds));
  const results = Object.fromEntries(verify.json.results.map((r) => [r.id, r]));
  assert.equal(results.core.status, 'pass');
  assert.equal(results.links.status, 'pass');
  assert.equal(results.boom.status, 'error');
  assert.match(results.boom.message || JSON.stringify(results.boom), /故意炸/);
  const findings = JSON.stringify(verify.json.findings);
  assert.match(findings, /module-invalid/);
  assert.match(findings, /module-unknown/);
  // 配置文件与正常模块文件没有被破坏
  assert.equal(exists(root, 'knowledge-trees/index.md'), true);
  assert.equal(exists(root, 'tools/mods/boom.mjs'), true);
});

test('自定义模块: 缺 provider 时跳过不执行；提供后 generate 产物进所有权清单并受备份保护', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'tools/mods/good.mjs', [
    'export default {',
    '  id: "good",',
    '  apiVersion: 1,',
    '  requires: ["git"],',
    '  generate(ctx) {',
    '    return { writes: [{ path: "generated/custom.txt", content: "来自自定义模块\\n" }] };',
    '  },',
    '  check() { return { findings: [] }; }',
    '};',
    ''
  ].join('\n'));
  const config = JSON.parse(read(root, 'workspace.json'));
  config.modules = [...config.modules, 'tools/mods/good.mjs'];
  config.providers = { git: false };
  write(root, 'workspace.json', JSON.stringify(config, null, 2));
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(exists(root, 'generated/custom.txt'), false);
  const skipped = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(skipped.status, 1);
  const goodRes = skipped.json.results.find((r) => r.id === 'good');
  assert.equal(goodRes.status, 'skipped');
  const doctor = cli(root, ['doctor', '--json']);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'module-skipped'));
  // 提供 git 后：生成、验证通过
  config.providers.git = true;
  write(root, 'workspace.json', JSON.stringify(config, null, 2));
  const generated = cli(root, ['generate']);
  assert.equal(generated.ok, true, `${generated.stdout}${generated.stderr}`);
  assert.equal(read(root, 'generated/custom.txt'), '来自自定义模块\n');
  assert.equal('generated/custom.txt' in JSON.parse(read(root, '.workspace/cache/generated.json')).files, true);
  const verified = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(verified.ok, true, JSON.stringify(verified.json));
  // 手改自定义模块产物（有所有权记录）：generate 备份后修回
  write(root, 'generated/custom.txt', '我手改的\n');
  const repaired = cli(root, ['generate']);
  assert.equal(repaired.ok, true, `${repaired.stdout}${repaired.stderr}`);
  assert.equal(read(root, 'generated/custom.txt'), '来自自定义模块\n');
  // 所有权清单丢失且产物内容不同：不带 --adopt 拒绝覆盖；带 --adopt 备份后接管
  fs.rmSync(path.join(root, '.workspace/cache/generated.json'));
  write(root, 'generated/custom.txt', '我手改的\n');
  const conflict = cli(root, ['generate']);
  assert.equal(conflict.status, 1);
  assert.equal(read(root, 'generated/custom.txt'), '我手改的\n');
  const adopt = cli(root, ['generate', '--adopt']);
  assert.equal(adopt.ok, true, `${adopt.stdout}${adopt.stderr}`);
  assert.equal(read(root, 'generated/custom.txt'), '来自自定义模块\n');
  const dirs = fs.readdirSync(path.join(root, '_archive_backup/ws-kit/generated'));
  assert.equal(dirs.length >= 1, true);
});

test('自定义路径: 改配置与文件位置后 generate/verify/doctor 仍全绿；嵌套工作区互不干扰', (t) => {
  const outer = dispose(t, initFixture('all'));
  fs.mkdirSync(path.join(outer, 'docs/kb'), { recursive: true });
  fs.renameSync(path.join(outer, 'knowledge-trees/index.md'), path.join(outer, 'docs/kb/index.md'));
  fs.renameSync(path.join(outer, '交接.md'), path.join(outer, 'HANDOFF.md'));
  write(outer, 'docs/kb/entry.md', leafMarkdown({ id: 'entry', title: '自定义路径的叶子' }));
  const config = JSON.parse(read(outer, 'workspace.json'));
  config.paths = { knowledge: 'docs/kb', handoff: 'HANDOFF.md' };
  write(outer, 'workspace.json', JSON.stringify(config, null, 2));
  write(outer, 'AGENT.md', read(outer, 'AGENT.md').replaceAll('交接.md', 'HANDOFF.md'));
  // 旧 knowledge-trees/index.md 已移走，旧目录现在为空
  assert.equal(cli(outer, ['generate']).ok, true);
  assert.equal(cli(outer, ['verify', '--now', NOW]).ok, true);
  assert.equal(cli(outer, ['event', 'add', 'tests', 'tests.run', JSON.stringify({ exit: 0, passed: 1, failed: 0 })]).ok, true);
  const outerDoctor = cli(outer, ['doctor', '--json']);
  assert.equal(outerDoctor.status, 0, JSON.stringify(outerDoctor.json));
  assert.match(read(outer, 'docs/kb/index.md'), /自定义路径的叶子/);
  assert.equal(exists(outer, 'HANDOFF.md'), true);

  // 嵌套一个独立工作区在子目录
  const innerTarget = path.join(outer, 'inner-workspace');
  const init = cli(outer, ['init', innerTarget, '--preset', 'minimal'], { cwd: outer, cliPath: SOURCE_CLI });
  assert.equal(init.ok, true, `${init.stdout}${init.stderr}`);
  const inner = innerTarget;
  assert.equal(cli(inner, ['generate']).ok, true);
  assert.equal(cli(inner, ['verify', '--now', NOW]).ok, true);
  assert.equal(cli(inner, ['event', 'add', 'tests', 'tests.run', JSON.stringify({ exit: 0, passed: 1, failed: 0 })]).ok, true);
  const innerDoctor = cli(inner, ['doctor', '--json']);
  assert.equal(innerDoctor.status, 0, JSON.stringify(innerDoctor.json));
  // 内层改动不影响外层已通过的检查
  write(inner, 'AGENT.md', `${read(inner, 'AGENT.md')}\n内层修改。\n`);
  assert.equal(cli(outer, ['verify', '--now', NOW]).ok, true);
  assert.equal(cli(outer, ['doctor', '--json']).status, 0);
});

test('事件轮转提醒: 同流同月文件超上限时只在 doctor 提醒，不丢事件', (t) => {
  const root = dispose(t, initFixture('code'));
  const config = JSON.parse(read(root, 'workspace.json'));
  config.limits.eventMonthMaxFiles = 1;
  write(root, 'workspace.json', JSON.stringify(config, null, 2));
  assert.equal(cli(root, ['event', 'add', 'notes', 'note', JSON.stringify({ text: '一' })]).ok, true);
  assert.equal(cli(root, ['event', 'add', 'notes', 'note', JSON.stringify({ text: '二' })]).ok, true);
  assert.equal(listJsonFiles(path.join(root, 'events/notes')).length, 2);
  const doctor = cli(root, ['doctor', '--json']);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'events-rotation-due'));
});

test('doctor: 未复审叶子按 --now 判定；缺 index/缺交接块/坏决策元数据有对应提醒', (t) => {
  const root = dispose(t, initFixture('all'));
  write(root, 'knowledge-trees/review.md', leafMarkdown({ id: 'review', title: '要复审', reviewBy: '2026-12-20' }));
  write(root, 'knowledge-trees/dup1.md', leafMarkdown({ id: 'same', title: '重复一' }));
  write(root, 'knowledge-trees/dup2.md', leafMarkdown({ id: 'same', title: '重复二' }));
  write(root, 'decisions/bad.md', '---\nid: bad\ntitle: 缺字段\nstatus: active\n---\n正文\n');
  assert.equal(cli(root, ['generate']).ok, true);
  const before = cli(root, ['doctor', '--json', '--now', '2026-12-15T10:00:00Z']);
  const codesBefore = before.json.warnings.map((w) => w.code);
  assert.equal(codesBefore.includes('knowledge-expired'), false, JSON.stringify(before.json));
  assert.equal(codesBefore.includes('leaf-duplicate-id'), true);
  assert.equal(codesBefore.includes('decision-invalid'), true);
  const after = cli(root, ['doctor', '--json', '--now', '2026-12-21T10:00:00Z']);
  const codesAfter = after.json.warnings.map((w) => w.code);
  assert.equal(codesAfter.includes('knowledge-expired'), true);
  // 删除交接标记 → doctor auto-block-missing
  const handoff = read(root, '交接.md').replace('<!-- ws:auto:begin:status -->', '').replace('<!-- ws:auto:end:status -->', '');
  write(root, '交接.md', handoff);
  assert.equal(cli(root, ['generate']).status, 1);
  const doc = cli(root, ['doctor', '--json']);
  assert.ok(doc.json.warnings.some((w) => w.code === 'auto-block-missing' || w.code === 'auto-block-malformed'), JSON.stringify(doc.json));
});

test('规模冒烟: 120 篇叶子的 generate 与 verify 在合理时间内完成', (t) => {
  const root = dispose(t, initFixture('code'));
  for (let i = 0; i < 120; i++) {
    write(root, `knowledge-trees/leaf-${String(i).padStart(3, '0')}.md`, leafMarkdown({
      id: `leaf-${i}`, title: `第 ${i} 篇叶子`, when: `排查第 ${i} 类问题时`
    }));
  }
  const start = performance.now();
  const gen = cli(root, ['generate']);
  const genMs = performance.now() - start;
  assert.equal(gen.ok, true, `${gen.stdout}${gen.stderr}`);
  const start2 = performance.now();
  const verify = cli(root, ['verify', '--now', NOW]);
  const verifyMs = performance.now() - start2;
  assert.equal(verify.ok, true, `${verify.stdout}${verify.stderr}`);
  t.diagnostic(`120 篇叶子：generate ${Math.round(genMs)}ms，verify ${Math.round(verifyMs)}ms`);
  assert.equal(genMs < 15000 && verifyMs < 15000, true);
  assert.match(read(root, 'knowledge-trees/index.md'), /第 119 篇叶子/);
});
