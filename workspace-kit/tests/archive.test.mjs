import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOW, initFixture, cli, write, read, exists, decisionMarkdown, cleanFlow } from './helpers.mjs';

function dispose(t, root) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('archive: 旧月份事件和失效决策只移动不删除，更新索引，可重复执行', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'decisions/0001-keep.md', decisionMarkdown({ id: '0001', title: '仍在生效的决定', status: 'active' }));
  write(root, 'decisions/0002-old.md', decisionMarkdown({ id: '0002', title: '已经被替代的决定', status: 'superseded' }));
  write(root, 'decisions/0003-arch.md', decisionMarkdown({ id: '0003', title: '已经归档的决定', status: 'archived' }));
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);

  const oldAdd = cli(root, ['event', 'add', 'notes', 'note', '{"text":"十月的旧事"}', '--now', '2026-10-05T01:02:03.000Z', '--json']);
  assert.equal(oldAdd.ok, true, oldAdd.stdout + oldAdd.stderr);
  const oldEventFile = oldAdd.json.file;
  const oldEventBytes = read(root, oldEventFile);
  const newAdd = cli(root, ['event', 'add', 'notes', 'note', '{"text":"十二月的新事"}', '--now', '2026-12-15T01:02:03.000Z', '--json']);
  assert.equal(newAdd.ok, true, newAdd.stdout + newAdd.stderr);
  const activeBytes = read(root, 'decisions/0001-keep.md');
  const supersededBytes = read(root, 'decisions/0002-old.md');
  const archivedBytes = read(root, 'decisions/0003-arch.md');

  const result = cli(root, ['archive', '--now', NOW, '--json']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.ok, true);
  assert.deepEqual(result.json.moved.map((x) => `${x.kind}:${x.from}`).sort(), [
    'decision:decisions/0002-old.md',
    'decision:decisions/0003-arch.md',
    'event:' + oldEventFile
  ].sort());
  assert.equal(exists(root, oldEventFile), false);
  assert.equal(exists(root, 'decisions/0002-old.md'), false);
  assert.equal(exists(root, 'decisions/0003-arch.md'), false);
  assert.equal(exists(root, 'decisions/0001-keep.md'), true);
  assert.equal(read(root, 'decisions/0001-keep.md'), activeBytes);
  assert.equal(read(root, 'decisions/_archive/0002-old.md'), supersededBytes);
  assert.equal(read(root, 'decisions/_archive/0003-arch.md'), archivedBytes);
  const archivedEventRel = result.json.moved.find((x) => x.kind === 'event').to;
  assert.match(archivedEventRel, /^_archive_backup\/ws-kit\/events\/notes\/2026-10\//);
  assert.equal(read(root, archivedEventRel), oldEventBytes);
  assert.equal(exists(root, newAdd.json.file), true);

  const index = read(root, 'decisions/index.md');
  assert.match(index, /仍在生效的决定/);
  assert.doesNotMatch(index, /已经被替代的决定/);
  assert.doesNotMatch(index, /已经归档的决定/);
  const listed = cli(root, ['event', 'list', '--json']);
  assert.equal(listed.json.events.length, 1);
  assert.match(listed.json.events[0].payload.text, /十二月的新事/);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);
  assert.equal(cli(root, ['generate']).ok, true);
  assert.equal(cli(root, ['verify', '--now', NOW]).ok, true);

  const again = cli(root, ['archive', '--now', NOW, '--json']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(again.json.moved.length, 0);
});

test('archive: 目标已存在时拒绝覆盖，且不会先移动别的文件', (t) => {
  const root = dispose(t, initFixture('code'));
  write(root, 'decisions/0002-old.md', decisionMarkdown({ id: '0002', title: '旧决定', status: 'superseded' }));
  assert.equal(cli(root, ['generate']).ok, true);
  const oldAdd = cli(root, ['event', 'add', 'notes', 'note', '{"text":"旧事件"}', '--now', '2026-10-05T01:02:03.000Z', '--json']);
  assert.equal(oldAdd.ok, true);
  write(root, 'decisions/_archive/0002-old.md', '已经存在的归档副本，不能被覆盖。\n');
  const beforeEvent = read(root, oldAdd.json.file);

  const result = cli(root, ['archive', '--now', NOW]);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /archive-conflict/);
  assert.equal(exists(root, oldAdd.json.file), true);
  assert.equal(read(root, oldAdd.json.file), beforeEvent);
  assert.equal(exists(root, 'decisions/0002-old.md'), true);
  assert.equal(read(root, 'decisions/_archive/0002-old.md'), '已经存在的归档副本，不能被覆盖。\n');
});
