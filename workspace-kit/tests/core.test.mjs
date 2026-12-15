import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  NOW, SOURCE_CLI, initFixture, cli, write, read, exists, leafMarkdown, decisionMarkdown, cleanFlow, setMtime
} from './helpers.mjs';

function dispose(t, root) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('init: 四种预设都能初始化、生成并验证通过，运行时副本独立可用', (t) => {
  for (const preset of ['minimal', 'code', 'doc', 'all']) {
    const root = dispose(t, initFixture(preset));
    assert.equal(exists(root, 'workspace.json'), true);
    assert.equal(exists(root, 'AGENT.md'), true);
    assert.equal(exists(root, '交接.md'), true);
    assert.equal(exists(root, 'tools/workspace-kit/ws.mjs'), true);
    assert.equal(exists(root, 'tools/workspace-kit/tests'), false);
    assert.equal(exists(root, 'knowledge-trees'), preset === 'minimal' ? false : true);
    assert.equal(exists(root, 'decisions'), preset === 'minimal' ? false : true);
    assert.equal(exists(root, 'events'), false);
    const gen = cli(root, ['generate']);
    assert.equal(gen.ok, true, `${preset}: ${gen.stdout}${gen.stderr}`);
    const verify = cli(root, ['verify', '--now', NOW]);
    assert.equal(verify.ok, true, `${preset}: ${verify.stdout}${verify.stderr}`);
    const state = JSON.parse(read(root, '.workspace/cache/state.json'));
    assert.equal(state.verifiedAt, NOW);
    assert.equal('AGENT.md' in state.files, true);
    const status = cli(root, ['status', '--json']);
    assert.equal(status.ok, true);
    assert.equal(status.json.preset, preset);
    assert.equal(status.json.lastVerifiedAt, NOW);
  }
});

test('init: 非空目标拒绝覆盖', (t) => {
  const root = dispose(t, initFixture('code'));
  const before = read(root, 'workspace.json');
  const second = cli(root, ['init', root, '--preset', 'all'], { cliPath: SOURCE_CLI });
  assert.equal(second.status, 1);
  assert.match(second.stderr, /init-target-busy/);
  assert.equal(read(root, 'workspace.json'), before);
});

test('generate: 知识/决策索引、待整理、确定性、手改备份与 --adopt 冲突', (t) => {
  const root = dispose(t, initFixture('all'));
  write(root, 'knowledge-trees/leaf-a.md', leafMarkdown({
    id: 'leaf-a', title: '带竖线的标题|测试', when: ['排查 A 时', '复盘 B 时'], status: 'active'
  }));
  write(root, 'knowledge-trees/bad.md', '没有前置元数据，只有正文。\n');
  write(root, 'decisions/0001-choice.md', decisionMarkdown({
    id: '0001', title: '选择通用底座', scope: '飞鱼港自建脚本', status: 'active'
  }));
  write(root, 'decisions/0002-old.md', decisionMarkdown({
    id: '0002', title: '一个旧决定', scope: '旧项目', status: 'superseded'
  }));

  const gen = cli(root, ['generate']);
  assert.equal(gen.ok, true, `${gen.stdout}${gen.stderr}`);
  const knowledge = read(root, 'knowledge-trees/index.md');
  assert.match(knowledge, /# 知识树索引/);
  assert.match(knowledge, /`leaf-a`/);
  assert.match(knowledge, /带竖线的标题/);
  assert.match(knowledge, /排查 A 时；复盘 B 时/);
  assert.match(knowledge, /## 待整理（1 篇）/);
  assert.match(knowledge, /bad\.md/);
  const decisions = read(root, 'decisions/index.md');
  assert.match(decisions, /选择通用底座/);
  assert.doesNotMatch(decisions, /一个旧决定/);
  assert.match(read(root, '交接.md'), /自动状态：生效决策 1 条｜知识叶子 1 篇（待整理 1 篇）/);
  const manifest = JSON.parse(read(root, '.workspace/cache/generated.json'));
  assert.equal('knowledge-trees/index.md' in manifest.files, true);
  assert.equal('decisions/index.md' in manifest.files, true);

  // 确定性：再次 generate 不改索引
  const again = cli(root, ['generate']);
  assert.equal(again.ok, true);
  assert.equal(read(root, 'knowledge-trees/index.md'), knowledge);

  // 手改生成物：verify/doctor 报，generate 备份后修回
  write(root, 'knowledge-trees/index.md', `${knowledge}\n手改这一行不该丢\n`);
  const badVerify = cli(root, ['verify', '--now', NOW]);
  assert.equal(badVerify.status, 1);
  assert.match(badVerify.stdout + badVerify.stderr, /generated-out-of-date/);
  const badDoctor = cli(root, ['doctor', '--json']);
  assert.equal(badDoctor.status, 1);
  assert.ok(badDoctor.json.warnings.some((w) => w.code === 'generated-out-of-date'));
  const repaired = cli(root, ['generate']);
  assert.equal(repaired.ok, true, `${repaired.stdout}${repaired.stderr}`);
  assert.equal(read(root, 'knowledge-trees/index.md'), knowledge);
  const backups = fs.readdirSync(path.join(root, '_archive_backup/ws-kit/generated'));
  assert.equal(backups.length >= 1, true);
  const backed = fs.readFileSync(
    path.join(root, '_archive_backup/ws-kit/generated', backups[0], 'knowledge-trees/index.md'), 'utf8'
  );
  assert.match(backed, /手改这一行不该丢/);

  // 无清单且内容不同：冲突拒绝；--adopt 备份后覆盖
  fs.rmSync(path.join(root, '.workspace/cache/generated.json'));
  write(root, 'knowledge-trees/index.md', '# 完全由主人手写的索引\n');
  const conflict = cli(root, ['generate']);
  assert.equal(conflict.status, 1);
  assert.match(conflict.stdout + conflict.stderr, /generated-conflict/);
  assert.equal(read(root, 'knowledge-trees/index.md'), '# 完全由主人手写的索引\n');
  const adopted = cli(root, ['generate', '--adopt']);
  assert.equal(adopted.ok, true, `${adopted.stdout}${adopted.stderr}`);
  assert.equal(read(root, 'knowledge-trees/index.md'), knowledge);
  const backupRoot = path.join(root, '_archive_backup/ws-kit/generated');
  const allBackups = fs.readdirSync(backupRoot)
    .map((dir) => fs.readFileSync(path.join(backupRoot, dir, 'knowledge-trees/index.md'), 'utf8'));
  assert.equal(allBackups.some((text) => text.includes('手改这一行不该丢')), true);
  assert.equal(allBackups.some((text) => text.includes('# 完全由主人手写的索引')), true);

  // 无清单但内容相同：直接登记所有权，不覆盖
  fs.rmSync(path.join(root, '.workspace/cache/generated.json'));
  const same = cli(root, ['generate']);
  assert.equal(same.ok, true, `${same.stdout}${same.stderr}`);
  assert.equal('knowledge-trees/index.md' in JSON.parse(read(root, '.workspace/cache/generated.json')).files, true);
});

test('自动块: 只改块内、保留 BOM/CRLF/块外文字；标记错拒绝且不落盘', (t) => {
  const root = dispose(t, initFixture('code'));
  const handoffPath = path.join(root, '交接.md');
  fs.writeFileSync(handoffPath, Buffer.from([
    '\uFEFF# 主人手写进度',
    '',
    '这段',
    '跨行文字要原样保留。',
    '',
    '<!-- ws:auto:begin:status -->',
    '旧内容手工改了',
    '<!-- ws:auto:end:status -->',
    '',
    '末尾还有一句。'
  ].join('\r\n'), 'utf8'));
  write(root, 'knowledge-trees/a.md', leafMarkdown({ id: 'a', title: '甲' }));
  const gen = cli(root, ['generate']);
  assert.equal(gen.ok, true, `${gen.stdout}${gen.stderr}`);
  const bytes = fs.readFileSync(handoffPath);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.toString('utf8');
  assert.equal(text.includes('\r\n'), true);
  assert.equal(text.includes('旧内容手工改了'), false);
  assert.equal(text.startsWith('\uFEFF# 主人手写进度\r\n\r\n这段\r\n跨行文字要原样保留。\r\n\r\n'), true);
  assert.equal(text.endsWith('\r\n\r\n末尾还有一句。'), true);
  assert.match(text, /> 自动状态：(生效决策 0 条｜)?知识叶子 1 篇（待整理 0 篇）\r\n/);

  // 标记错误：generate 拒绝、verify 与 doctor 都报、文件字节不动
  const broken = text.replace('<!-- ws:auto:end:status -->', '');
  fs.writeFileSync(handoffPath, broken, 'utf8');
  const genBroken = cli(root, ['generate']);
  assert.equal(genBroken.status, 1);
  assert.match(genBroken.stdout + genBroken.stderr, /auto-block-malformed/);
  assert.equal(fs.readFileSync(handoffPath, 'utf8'), broken);
  const verify = cli(root, ['verify', '--now', NOW]);
  assert.equal(verify.status, 1);
  assert.match(verify.stdout + verify.stderr, /auto-block-malformed/);
  const doctor = cli(root, ['doctor', '--json']);
  assert.equal(doctor.status, 1);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'auto-block-malformed'));
  assert.equal(fs.readFileSync(handoffPath, 'utf8'), broken);
});

test('前置元数据: 坏叶子被隔离进待整理并报错误，不阻断 generate；修正后全绿', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'knowledge-trees/good.md', leafMarkdown({ id: 'good', title: '好叶子' }));
  write(root, 'knowledge-trees/no-fm.md', '# 没前置元数据\n');
  write(root, 'knowledge-trees/bad-date.md', leafMarkdown({ id: 'bad-date', title: '坏日期', reviewBy: '2026-13-40' }));
  write(root, 'decisions/0001-draft.md', decisionMarkdown({ id: '0001', title: '缺字段决策', status: 'maybe' }));
  const gen = cli(root, ['generate']);
  assert.equal(gen.ok, true, `${gen.stdout}${gen.stderr}`);
  const index = read(root, 'knowledge-trees/index.md');
  assert.match(index, /`good`/);
  assert.match(index, /## 待整理（2 篇）/);
  assert.match(index, /no-fm\.md/);
  assert.match(index, /bad-date\.md/);
  assert.match(read(root, 'decisions/index.md'), /0001-draft\.md/);
  const verify = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(verify.status, 1);
  assert.ok(verify.json.findings.some((f) => f.code === 'leaf-invalid'));
  assert.ok(verify.json.findings.some((f) => f.code === 'decision-invalid'));
  const doctor = cli(root, ['doctor', '--json']);
  assert.equal(doctor.status, 1);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'leaf-invalid'));
  assert.ok(doctor.json.warnings.some((w) => w.code === 'decision-invalid'));
  // 修正后 generate + verify 全绿
  write(root, 'knowledge-trees/no-fm.md', leafMarkdown({ id: 'no-fm', title: '补好' }));
  write(root, 'knowledge-trees/bad-date.md', leafMarkdown({ id: 'bad-date', title: '修好' }));
  write(root, 'decisions/0001-draft.md', decisionMarkdown({ id: '0001', title: '修好' }));
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);
  assert.doesNotMatch(read(root, 'knowledge-trees/index.md'), /待整理（/);
});

test('链接与字数上限: verify 报路径行号；代码块内链接忽略；失败不更新已验证基线', (t) => {
  const root = dispose(t, initFixture('code'));
  const gen = cli(root, ['generate']);
  assert.equal(gen.ok, true);
  const firstVerify = cli(root, ['verify', '--now', NOW]);
  assert.equal(firstVerify.ok, true);

  write(root, 'knowledge-trees/结构 说明.md', leafMarkdown({ id: 'space', title: '带空格文件名' }));
  const agent = path.join(root, 'AGENT.md');
  fs.appendFileSync(agent, '\n[正常](<knowledge-trees/结构 说明.md>)\n[坏链接](missing.md)\n[越界](../../outside.md)\n\n```md\n[代码块里](不存在.md)\n```\n', 'utf8');
  const bad = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(bad.status, 1);
  const linkFindings = bad.json.findings.filter((f) => f.code.startsWith('link-'));
  assert.ok(linkFindings.some((f) => f.code === 'link-broken' && f.path === 'AGENT.md' && f.line > 0 && /missing\.md/.test(f.message)), JSON.stringify(linkFindings));
  assert.ok(linkFindings.some((f) => f.code === 'link-outside' && f.path === 'AGENT.md'));
  assert.equal(linkFindings.some((f) => /结构 说明/.test(f.message)), false);
  assert.equal(linkFindings.some((f) => /不存在\.md/.test(f.message)), false);

  // 一次失败的 verify 不能洗白基线
  const doctor = cli(root, ['doctor', '--json']);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'unverified-changes' && /AGENT\.md/.test(w.message)));
  // 修复链接后，generate 更新索引、verify 通过，基线更新
  const cleaned = read(root, 'AGENT.md').replace('[坏链接](missing.md)', '[已修](交接.md)').replace('[越界](../../outside.md)', '[也是交接](交接.md)');
  write(root, 'AGENT.md', cleaned);
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW, '--json']).ok, true);

  // 字数上限
  write(root, 'AGENT.md', `${cleaned}\n${'长'.repeat(8001)}\n`);
  const tooLong = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(tooLong.status, 1);
  assert.ok(tooLong.json.findings.some((f) => f.code === 'limit-exceeded' && f.path === 'AGENT.md'));
  write(root, 'AGENT.md', cleaned);
  const hugeHandoff = read(root, '交接.md').replace('末尾', '末尾');
  write(root, '交接.md', `${hugeHandoff}\n${'多'.repeat(2501)}\n`);
  const longHandoff = cli(root, ['verify', '--now', NOW, '--json']);
  // 交接里多出文字超过 2500 上限
  assert.equal(longHandoff.status, 1);
  assert.ok(longHandoff.json.findings.some((f) => f.code === 'limit-exceeded' && f.path === '交接.md'));
});

test('doctor 全链路: 改叶子后报过期/未复测/未验证；补交接、记通过测试、verify 后恢复全绿', (t) => {
  const root = dispose(t, cleanFlow('all'));
  const before = cli(root, ['doctor', '--json']);
  assert.equal(before.status, 0, JSON.stringify(before.json, null, 2));
  assert.deepEqual(before.json.warnings, []);

  // 只改现有叶子正文，索引内容不变，但交接/测试/验证基线落后
  const leaf = path.join(root, 'knowledge-trees/first.md');
  const old = fs.statSync(leaf).mtimeMs;
  fs.appendFileSync(leaf, '\n补一句。\n', 'utf8');
  fs.utimesSync(leaf, new Date(old + 2000), new Date(old + 2000));
  const afterEdit = cli(root, ['doctor', '--json']);
  assert.equal(afterEdit.status, 1);
  const codes = afterEdit.json.warnings.map((w) => w.code);
  for (const code of ['handoff-stale', 'tests-stale', 'unverified-changes']) {
    assert.equal(codes.includes(code), true, `缺 ${code}: ${JSON.stringify(afterEdit.json)}`);
  }
  // 交接更新 → 测试事件 → verify；全绿
  fs.appendFileSync(path.join(root, '交接.md'), '\n补充说明。\n', 'utf8');
  const now = Date.now();
  setMtime(root, 'AGENT.md', new Date(now - 4000));
  setMtime(root, 'knowledge-trees/first.md', new Date(now - 3000));
  setMtime(root, '交接.md', new Date(now - 2000));
  assert.equal(cli(root, ['event', 'add', 'tests', 'tests.run', JSON.stringify({ command: 'node --test', exit: 0, passed: 4, failed: 0 })]).ok, true);
  setMtime(root, '.workspace/cache/tests.json', new Date(now - 1000));
  const verified = cli(root, ['verify', '--now', NOW]);
  assert.equal(verified.ok, true, `${verified.stdout}${verified.stderr}`);
  const clean = cli(root, ['doctor', '--json']);
  assert.equal(clean.status, 0, JSON.stringify(clean.json, null, 2));
  assert.deepEqual(clean.json.warnings, []);
});

test('doctor: 测试失败、缺测试、缺验证、生成物缺失/过期、复审过期、事件损坏、轮转提醒', (t) => {
  const root = dispose(t, initFixture('all'));
  write(root, 'knowledge-trees/old.md', leafMarkdown({ id: 'old', title: '要复审', reviewBy: '2020-01-01' }));
  assert.equal(cli(root, ['generate']).ok, true);
  const failedTests = cli(root, ['event', 'add', 'tests', 'tests.run', JSON.stringify({ command: 'node --test', exit: 1, passed: 2, failed: 1 })]);
  assert.equal(failedTests.ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);
  const doctor = cli(root, ['doctor', '--json', '--now', '2026-12-15T10:00:00Z']);
  assert.equal(doctor.status, 1);
  const codes = doctor.json.warnings.map((w) => w.code);
  for (const code of ['tests-failed', 'knowledge-expired']) {
    assert.equal(codes.includes(code), true, `缺 ${code}: ${JSON.stringify(doctor.json)}`);
  }

  // 生成物被删 → verify 挂、doctor 提醒，generate 重建
  fs.rmSync(path.join(root, 'decisions/index.md'));
  const missingIndex = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(missingIndex.status, 1);
  assert.ok(missingIndex.json.findings.some((f) => f.code === 'generated-out-of-date'));
  assert.equal(cli(root, ['generate']).ok, true);

  // 坏事件文件：doctor 提醒，event list 仍能读出好事件
  write(root, 'events/notes/2026-12/broken.json', '{ not json');
  assert.equal(cli(root, ['event', 'add', 'notes', 'note', JSON.stringify({ text: '好事件' })]).ok, true);
  const list = cli(root, ['event', 'list', '--json']);
  assert.equal(list.status, 1);
  assert.ok(Array.isArray(list.json.events));
  assert.equal(list.json.events.length >= 1, true);
  assert.equal(list.json.malformed.length, 1);
  const doc2 = cli(root, ['doctor', '--json']);
  assert.ok(doc2.json.warnings.some((w) => w.code === 'events-malformed'));

  // 删除缓存目录 → doctor 报 tests-missing / never-verified；generate 可重新登记所有权
  fs.rmSync(path.join(root, '.workspace'), { recursive: true, force: true });
  const cachedGone = cli(root, ['doctor', '--json']);
  const goneCodes = cachedGone.json.warnings.map((w) => w.code);
  assert.equal(goneCodes.includes('tests-missing'), true);
  assert.equal(goneCodes.includes('never-verified'), true);
  const regen = cli(root, ['generate']);
  assert.equal(regen.ok, true, `${regen.stdout}${regen.stderr}`);
  assert.equal(exists(root, '.workspace/cache/generated.json'), true);
});

test('doctor: 交接块被手改过期会报 generated-out-of-date', (t) => {
  const root = dispose(t, cleanFlow('code'));
  const text = read(root, '交接.md');
  write(root, '交接.md', text.replace(/自动状态：[^\r\n]*/, '自动状态：我自己写一个'));
  const doctor = cli(root, ['doctor', '--json']);
  assert.equal(doctor.status, 1);
  assert.ok(doctor.json.warnings.some((w) => w.code === 'generated-out-of-date' && w.path === '交接.md'));
  const verify = cli(root, ['verify', '--now', NOW, '--json']);
  assert.equal(verify.status, 1);
  assert.ok(verify.json.findings.some((f) => f.code === 'generated-out-of-date' && f.path === '交接.md'));
});

test('配置错误带文件与行号；doctor 在配置坏时仍检查项目规矩文件与坏链接', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'AGENT.md', `${read(root, 'AGENT.md')}\n[坏链接](missing.md)\n`);
  const content = read(root, 'workspace.json');
  // 在 limits 里插入一个非法值
  const patched = content.replace(/"handoffMaxChars":\s*\d+/, '"handoffMaxChars": -1');
  assert.notEqual(patched, content);
  write(root, 'workspace.json', patched);
  const verify = cli(root, ['verify', '--now', NOW]);
  assert.equal(verify.status, 2);
  assert.match(verify.stderr, /workspace\.json/);
  assert.match(verify.stderr, /第 \d+ 行/);
  // 坏 JSON 也带行号
  write(root, 'workspace.json', '{\n  "schemaVersion": 1,\n  "preset": "code",\n  oops\n}\n');
  const brokenJson = cli(root, ['generate']);
  assert.equal(brokenJson.status, 2);
  assert.match(brokenJson.stderr, /workspace\.json/);
  assert.match(brokenJson.stderr, /第 4 行/);
  // 再修回合法 JSON 但非法路径，确保路径越界也拦
  const original = JSON.parse(content);
  original.paths = { ...(original.paths || {}), knowledge: '../escape' };
  write(root, 'workspace.json', JSON.stringify(original, null, 2));
  const escape = cli(root, ['verify']);
  assert.equal(escape.status, 2);
  assert.match(escape.stderr, /workspace\.json/);
  // doctor 配置坏时仍然给 link-broken 与 config-invalid
  const doctor = cli(root, ['doctor', '--json']);
  assert.equal(doctor.status, 1);
  const codes = doctor.json.warnings.map((w) => w.code);
  assert.equal(codes.includes('config-invalid'), true);
  assert.equal(codes.includes('link-broken'), true);
});

test('配置字段错误: 未知 limits 键、未知 preset、重复模块、未知路径均给出位置并拒绝', (t) => {
  const root = dispose(t, initFixture('minimal'));
  const base = JSON.parse(read(root, 'workspace.json'));
  const cases = [
    [{ ...base, limits: { ...base.limits, unknownLimit: 5 } }, /unknownLimit/],
    [{ ...base, preset: 'no-such-preset' }, /preset/],
    [{ ...base, modules: ['core', 'core'] }, /重复/],
    [{ ...base, paths: { ...base.paths, weirdPath: 'x' } }, /weirdPath/]
  ];
  for (const [bad, regex] of cases) {
    write(root, 'workspace.json', JSON.stringify(bad, null, 2));
    const result = cli(root, ['verify']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, regex);
    assert.match(result.stderr, /workspace\.json/);
  }
});
