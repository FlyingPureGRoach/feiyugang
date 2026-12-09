/**
 * dsh-turn-gate —— 证据记录（第 2 步）的测试。
 *
 * 接缝只有一个：`lib/judge.js` 导出的两个纯函数
 *   - `collectChangedFiles(toolCalls)`  ← 从本回合的工具调用里挑出改过的文件
 *   - `buildEvidenceRecord(input)`      ← 拼一条记录，并给出 PASS / UNVERIFIED / INCOMPLETE
 *
 * 为什么只测这两个：`lib/index.js` 是胶水，它做的是「收到事件 → 攒状态 → 调这两个
 * 函数 → 写一行 jsonl」。胶水里的东西全依赖宿主时序，测它等于测一个假的宿主。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM）：
 *   node --test --test-isolation=none tests/evidence.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CODE_FILE_EXTENSIONS,
  buildEvidenceRecord,
  collectChangedFiles,
  deriveStatus,
  summarizeVerifications,
} from '../lib/judge.js'
import { apply } from '../lib/index.js'
import { CONTENT_HASH_MAX_BYTES } from '../lib/judge-evidence.js'

test('collectChangedFiles: 认得 write 的 file_path', () => {
  const files = collectChangedFiles([
    { name: 'write', arguments: { file_path: 'E:/p/a.js', content: 'x' } },
  ])
  assert.deepEqual(files, ['E:/p/a.js'])
})

test('collectChangedFiles: 认得 edit 的 file_path', () => {
  const files = collectChangedFiles([
    { name: 'edit', arguments: { file_path: 'E:/p/b.md', old_string: 'a', new_string: 'b' } },
  ])
  assert.deepEqual(files, ['E:/p/b.md'])
})

test('collectChangedFiles: 同一文件改两次只记一次', () => {
  const files = collectChangedFiles([
    { name: 'edit', arguments: { file_path: 'E:/p/a.js' } },
    { name: 'edit', arguments: { file_path: 'E:/p/a.js' } },
  ])
  assert.deepEqual(files, ['E:/p/a.js'])
})

test('collectChangedFiles: 读文件不算改', () => {
  const files = collectChangedFiles([
    { name: 'read', arguments: { file_path: 'E:/p/a.js' } },
    { name: 'grep', arguments: { pattern: 'x' } },
    { name: 'glob', arguments: { pattern: '*.js' } },
  ])
  assert.deepEqual(files, [])
})

test('collectChangedFiles: 参数不是对象、名字是空都要扛住', () => {
  const files = collectChangedFiles([
    null,
    { name: 'write' },
    { name: 'write', arguments: null },
    { name: '', arguments: { file_path: 'E:/p/a.js' } },
  ])
  assert.deepEqual(files, [])
})

test('collectChangedFiles: 输入不是数组就返回空数组', () => {
  assert.deepEqual(collectChangedFiles(undefined), [])
  assert.deepEqual(collectChangedFiles('nope'), [])
})

test('deriveStatus: 没有任何验证动作 → UNVERIFIED', () => {
  assert.equal(
    deriveStatus({ changedFiles: ['E:/p/a.js'], verifications: [] }),
    'UNVERIFIED',
  )
})

test('deriveStatus: 跑过但报错 → INCOMPLETE', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/a.js'],
      verifications: [{ tool: 'pwsh', ok: false }],
    }),
    'INCOMPLETE',
  )
})

test('deriveStatus: 改过代码 + 只有弱验证（看一眼目录）→ UNVERIFIED（2026-12-03 补的洞）', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/a.js'],
      verifications: [{ tool: 'pwsh', ok: true, strength: 'weak' }],
    }),
    'UNVERIFIED',
  )
})

test('deriveStatus: 改过代码 + 强验证（跑测试）→ PASS', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/a.js'],
      verifications: [{ tool: 'pwsh', ok: true, strength: 'strong' }],
    }),
    'PASS',
  )
})

test('deriveStatus: 老记录里没有 strength 字段 → 不认，判 UNVERIFIED（宁严不松）', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/a.js'],
      verifications: [{ tool: 'pwsh', ok: true }],
    }),
    'UNVERIFIED',
  )
})

test('deriveStatus: 只改过文档 + 只跑命令没读回 → UNVERIFIED（2026-12-02 说已写入却其实没写那次）', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/readme.md', 'E:/p/notes.txt'],
      verifications: [{ tool: 'pwsh', ok: true }],
    }),
    'UNVERIFIED',
  )
})

test('deriveStatus: 命令行写文件 + 那条命令自己算「跑过」→ UNVERIFIED（验收 C 的漏洞）', () => {
  // 12-03 18:42 真机：`Set-Content` 写文件，门禁数不到文件（files 为空），
  // 却把写文件那条 pwsh 当成验证证据 → 判了 PASS。写文件的那条命令不能给自己作证。
  assert.equal(
    deriveStatus({
      changedFiles: [],
      shellWrote: true,
      verifications: [{ tool: 'pwsh', ok: true, strength: 'weak' }],
    }),
    'UNVERIFIED',
  )
})

test('deriveStatus: 命令行写文件 + 另跑了一条强验证 → PASS', () => {
  assert.equal(
    deriveStatus({
      changedFiles: [],
      shellWrote: true,
      verifications: [{ tool: 'pwsh', ok: true, strength: 'strong' }],
    }),
    'PASS',
  )
})

test('deriveStatus: 只改过文档 + 读回了那份文件 → PASS', () => {
  assert.equal(
    deriveStatus({
      changedFiles: ['E:/p/readme.md'],
      verifications: [],
      sameTargetChecked: true,
    }),
    'PASS',
  )
})

test('deriveStatus: 有成功验证，一个文件都没改 → PASS（纯查证型回合）', () => {
  assert.equal(
    deriveStatus({ changedFiles: [], verifications: [{ tool: 'pwsh', ok: true }] }),
    'PASS',
  )
})

test('deriveStatus: 成功与失败混着，按失败算 → INCOMPLETE', () => {
  assert.equal(
    deriveStatus({
      changedFiles: [],
      verifications: [
        { tool: 'pwsh', ok: true },
        { tool: 'pwsh', ok: false },
      ],
    }),
    'INCOMPLETE',
  )
})

test('CODE_FILE_EXTENSIONS 里有常见的那几个，没有 .md', () => {
  assert.ok(CODE_FILE_EXTENSIONS.includes('.js'))
  assert.ok(CODE_FILE_EXTENSIONS.includes('.ts'))
  assert.ok(CODE_FILE_EXTENSIONS.includes('.py'))
  assert.ok(!CODE_FILE_EXTENSIONS.includes('.md'))
})

test('buildEvidenceRecord: 字段齐、状态从 deriveStatus 来', () => {
  const record = buildEvidenceRecord({
    at: '2026-12-01T19:20:00.000Z',
    turn: 42,
    session: 'session-a1b2c3d4',
    claim: '做完了',
    changedFiles: ['E:/p/readme.md'],
    verifications: [{ tool: 'pwsh', ok: true, summary: '96 pass' }],
  })
  assert.equal(record.at, '2026-12-01T19:20:00.000Z')
  assert.equal(record.turn, 42)
  assert.equal(record.session, 'session-a1b2c3d4', '会话 id 必须落在记录上，否则按轮次统计会张冠李戴')
  assert.equal(record.claim, '做完了')
  assert.deepEqual(record.changedFiles, ['E:/p/readme.md'])
  assert.equal(record.verifications.length, 1)
  // 只改文档 + 只跑命令没读回 → UNVERIFIED。这条顺手把 P0 的语义盯死：
  // 「跑过 pwsh」和「那份 .md 真的改对了」是两件事。
  assert.equal(record.status, 'UNVERIFIED')
})

test('buildEvidenceRecord: 宣称那句话过长要截断', () => {
  const record = buildEvidenceRecord({
    at: '2026-12-01T19:20:00.000Z',
    turn: 1,
    session: 'session-a1b2c3d4',
    claim: '完'.repeat(500),
    changedFiles: [],
    verifications: [],
  })
  assert.ok(record.claim.length <= 200, `实际 ${record.claim.length} 字`)
  assert.equal(record.session, 'session-a1b2c3d4')
})

test('buildEvidenceRecord: 什么都不给也要出一份完整记录，不抛错', () => {
  const record = buildEvidenceRecord()
  assert.equal(record.turn, 0)
  assert.equal(record.session, '', '拿不到会话 id 时留空串，不许瞎拼一个假的')
  assert.equal(record.claim, '')
  assert.deepEqual(record.changedFiles, [])
  assert.deepEqual(record.verifications, [])
  assert.equal(record.status, 'UNVERIFIED')
  assert.equal(typeof record.at, 'string')
})

test('buildEvidenceRecord: session 不是字符串时退回空串，不塞 undefined 进 jsonl', () => {
  const record = buildEvidenceRecord({ turn: 3, session: 42 })
  assert.equal(record.session, '')
})

test('buildEvidenceRecord: 命令行写了文件要留痕，不然复盘看不出原因', () => {
  // 2026-12-03：turn-gate.jsonl 里 turn=33 那条 status=UNVERIFIED，可记录里没有任何字段
  // 说明「是命令行写的文件」。跟「改了文件没验」修法完全不同，事后只能去翻 debug 日志。
  const record = buildEvidenceRecord({
    turn: 33,
    session: 's',
    claim: '这件事我做完了',
    changedFiles: [],
    verifications: [{ tool: 'pwsh', key: 'k', ok: true, strength: 'weak' }],
    shellWrote: true,
  })
  assert.equal(record.shellWrote, true)
  assert.equal(record.status, 'UNVERIFIED')

  const plain = buildEvidenceRecord({ turn: 1, changedFiles: ['a.js'], verifications: [] })
  assert.equal('shellWrote' in plain, false, '没在命令行写文件时不该多出这个字段')
})

// ——— 下面测「真的写到盘上」这一环 ———

/** 搭一个最小宿主，只为了让 apply() 跑起来。 */
function createHarness(config) {
  const handlers = new Map()
  const steers = []
  const logs = []
  const session = { id: 'test-session' }
  const agent = { session, steer: message => steers.push(message) }
  const ctx = {
    logger: {
      debug: (...args) => logs.push(['debug', ...args]),
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
    },
    on(type, handler) {
      handlers.set(type, handler)
    },
  }
  // 每个用例一份一次性日志落点。不传 `debugPath` 的话 `apply` 会按默认算成真机
  // `~/.dsh/turn-gate-debug.log`，跑一遍测试就往真机日志里灌一遍 ——
  // 2026-12-03 那 262KB 就是这么来的。
  const debugPath = join(mkdtempSync(join(tmpdir(), 'turn-gate-log-')), 'debug.log')
  apply(ctx, { debugPath, ...config })
  return {
    logs,
    steers,
    session,
    emit: event => handlers.get('session/event')?.(session, event),
    stop: turn => handlers.get('agent/turn-stopping')?.({
      agent,
      turn,
      signal: new AbortController().signal,
    }),
  }
}

/** 一个临时目录，测完自己清。 */
function tempDir() {
  const dir = join(tmpdir(), `turn-gate-${randomUUID()}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

test('链路：说「搞定了」会往证据文件追加一行', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 7 } })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 7, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '搞定了' }] }, stream: [] },
  })
  await harness.stop(7)

  const lines = readFileSync(evidencePath, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1, '应正好一行')
  const record = JSON.parse(lines[0])
  assert.equal(record.turn, 7)
  assert.equal(record.session, 'test-session', '会话 id 要落到行上')
  assert.equal(record.claim, '搞定了')
  assert.equal(record.status, 'UNVERIFIED', '没跑任何验证命令')
})

test('链路：改过代码 + 跑过成功命令 → 记 PASS', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 3 } })
  harness.emit({
    type: 'tool/call',
    data: { turn: 3, step: 1, callId: 'c1', name: 'edit', arguments: { file_path: 'E:/p/a.js' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 3, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [], isError: false } },
  })
  harness.emit({
    type: 'tool/call',
    data: { turn: 3, step: 1, callId: 'c2', name: 'pwsh', arguments: { command: 'node --test' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 3, step: 1, message: { role: 'tool', toolCallId: 'c2', content: [], isError: false } },
  })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 3, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '改完了' }] }, stream: [] },
  })
  await harness.stop(3)

  const record = JSON.parse(readFileSync(evidencePath, 'utf8').trim())
  assert.deepEqual(record.changedFiles, ['E:/p/a.js'])
  assert.equal(record.verifications.length, 1)
  assert.equal(record.verifications[0].tool, 'pwsh')
  assert.equal(record.status, 'PASS')
})

test('链路：跑的命令报了错 → 记 INCOMPLETE', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 9 } })
  harness.emit({
    type: 'tool/call',
    data: { turn: 9, step: 1, callId: 'c1', name: 'pwsh', arguments: { command: 'node --test' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 9, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [], isError: true } },
  })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 9, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好了' }] }, stream: [] },
  })
  await harness.stop(9)

  const record = JSON.parse(readFileSync(evidencePath, 'utf8').trim())
  assert.equal(record.verifications[0].ok, false)
  assert.equal(record.status, 'INCOMPLETE')
})

test('链路：没说完成也要记一行（1.0.1 起每轮无条件记账）', async () => {
  // 旧行为是「没宣称就不记」，于是该拦没拦的轮次（审计里 turn 53、56）在账本上一片
  // 空白 —— 恰恰是最该看的那几轮一个字都没留下。现在每轮收尾都写一行。
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 2 } })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我看看这个文件' }] }, stream: [] },
  })
  await harness.stop(2)

  const lines = readFileSync(evidencePath, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1, 'claim 为 false 的那一轮也必须多一行')
  const record = JSON.parse(lines[0])
  assert.equal(record.turn, 2)
  assert.equal(record.session, 'test-session')
  assert.equal(record.claim, '我看看这个文件', '没宣称时 claim 放本回合最后一条文本，复盘要看原文')
  assert.deepEqual(record.changedFiles, [])
  assert.equal(record.status, 'UNVERIFIED')
})

test('链路：同一个 turn 收尾两次也只记一行（steer 之后不重复记账）', async () => {
  // steer 会让调度器再跑一步，轮次号不变，`turn-stopping` 会再触发一次。判定与记账都在
  // 第一次收尾发生，重复写只会把审计数据灌成两倍。
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: false, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 4 } })
  harness.emit({
    type: 'tool/call',
    data: { turn: 4, step: 1, callId: 'c1', name: 'write', arguments: { file_path: 'E:/p/a.js' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 4, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [], isError: false } },
  })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 4, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '搞定了' }] }, stream: [] },
  })
  await harness.stop(4)
  await harness.stop(4)

  const lines = readFileSync(evidencePath, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1, '同一 turn 只该一行')
  assert.equal(harness.steers.length, 1, '顺手确认这一轮真被打回了（不是被放过才只写一行）')
})

test('链路：recordEvidence=false 时一条都不记', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath, recordEvidence: false })

  harness.emit({ type: 'turn/start', data: { turn: 5 } })
  harness.emit({
    type: 'assistant/message',
    data: { turn: 5, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '搞定了' }] }, stream: [] },
  })
  await harness.stop(5)

  assert.equal(existsSync(evidencePath), false)
})

test('链路：同一条命令在本回合跑三次，证据里只留一条', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  // 2026-12-02 晚的真实样本：一回合卡了 62 步，一条证据行里塞了 27 条一模一样的
  // `pwsh 3 轮`。翻日志时看不出「这条命令跑了几遍、最后成没成」。
  harness.emit({ type: 'turn/start', data: { turn: 9 } })
  for (const callId of ['c1', 'c2', 'c3']) {
    harness.emit({
      type: 'tool/call',
      data: { turn: 9, step: 1, callId, name: 'pwsh', arguments: { command: 'node --test' } },
    })
    harness.emit({
      type: 'tool/result',
      data: { turn: 9, step: 1, message: { role: 'tool', toolCallId: callId, content: [], isError: false } },
    })
  }
  await harness.stop(9)

  const record = JSON.parse(readFileSync(evidencePath, 'utf8').trim())
  assert.equal(record.verifications.length, 1, '同一条命令只该占一条')
  assert.equal(record.verifications[0].tool, 'pwsh')
  assert.equal(record.verifications[0].count, 3, '跑了几次要看得出来')
  assert.equal(record.status, 'PASS')
})

test('链路：同一条命令先成后败，留下的是最后一次的结果', async () => {
  const dir = tempDir()
  const evidencePath = join(dir, 'evidence.jsonl')
  const harness = createHarness({ enabled: true, dryRun: true, evidencePath })

  harness.emit({ type: 'turn/start', data: { turn: 4 } })
  harness.emit({
    type: 'tool/call',
    data: { turn: 4, step: 1, callId: 'c1', name: 'pwsh', arguments: { command: 'node --test' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 4, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [], isError: false } },
  })
  // 同一条命令又跑了一遍，这次挂了 —— 那一轮不能算验过。
  harness.emit({
    type: 'tool/call',
    data: { turn: 4, step: 1, callId: 'c2', name: 'pwsh', arguments: { command: 'node --test' } },
  })
  harness.emit({
    type: 'tool/result',
    data: { turn: 4, step: 1, message: { role: 'tool', toolCallId: 'c2', content: [], isError: true } },
  })
  await harness.stop(4)

  const record = JSON.parse(readFileSync(evidencePath, 'utf8').trim())
  assert.equal(record.verifications.length, 1)
  assert.equal(record.verifications[0].ok, false, '最后一次是失败，就该记失败')
  assert.equal(record.verifications[0].count, 2)
})

// ——— 内容指纹（2026-12-05 加）———
//
// 旧的 `artifacts[].sha256` 已经有了，为什么还要这一层：那个字段是调用方按 utf8
// 文本算的、不限大小；这一层在**记录层**补，按原始字节算、带 2MB 上限。要挡的是
// 「改一个字但字节数不变」和「mtime 被工具保留」—— 光看 size + mtime 的指纹，这两种都骗得过去。

/** 建一个临时目录，测完连目录一起清（测试失败也清，靠 t.after）。 */
function scratchDir(t) {
  const dir = join(tmpdir(), `turn-gate-content-${randomUUID()}`)
  mkdirSync(dir, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 把文件当作一条产物指纹喂给 buildEvidenceRecord，取回补过字段的那条。 */
function recordArtifact(filePath) {
  const record = buildEvidenceRecord({
    turn: 1,
    artifacts: [{ path: filePath, sha256: 'deadbeef' }],
  })
  assert.equal(record.artifacts.length, 1, 'path / sha256 合法的条目不该被过滤掉')
  return record.artifacts[0]
}

test('内容指纹：内容相同 → 哈希相同', t => {
  const dir = scratchDir(t)
  const first = join(dir, 'first.js')
  const second = join(dir, 'second.js')
  writeFileSync(first, 'export const answer = 42\n')
  writeFileSync(second, 'export const answer = 42\n')

  const a = recordArtifact(first)
  const b = recordArtifact(second)
  assert.match(a.contentHash, /^[0-9a-f]{64}$/, '应该是 64 位十六进制 sha256')
  assert.equal(a.contentHash, b.contentHash, '同一份内容、不同文件名，指纹该一样')
})

test('内容指纹：改内容 → 哈希变', t => {
  const file = join(scratchDir(t), 'value.js')
  writeFileSync(file, 'export const answer = 42\n')
  const before = recordArtifact(file).contentHash

  writeFileSync(file, 'export const answer = 43\n')
  const after = recordArtifact(file).contentHash
  assert.notEqual(before, after, '内容变了，指纹必须跟着变')
})

test('内容指纹：字节数不变、只改一个字 → 哈希也得变（size + mtime 的漏洞）', t => {
  const file = join(scratchDir(t), 'same-size.js')
  const one = 'let value = 1\n'
  const two = 'let value = 2\n'
  assert.equal(Buffer.byteLength(one), Buffer.byteLength(two), '这条测试要的就是「大小一样」')

  writeFileSync(file, one)
  const before = recordArtifact(file).contentHash
  writeFileSync(file, two)
  const after = recordArtifact(file).contentHash
  assert.notEqual(before, after, '改一个字但字节数不变，内容哈希得认出来')
})

test('内容指纹：文件读不到时不抛，退化成 null', t => {
  const missing = join(scratchDir(t), 'not-there.js')
  let artifact
  assert.doesNotThrow(() => {
    artifact = recordArtifact(missing)
  }, '收尾路径上抛错会把整回合的记账一起弄没')
  assert.equal(artifact.contentHash, null)
  assert.equal(artifact.contentReason, 'unreadable')
  assert.equal(artifact.sha256, 'deadbeef', '旧字段不能被新逻辑弄丢')
})

test('内容指纹：超过上限的大文件退回「大小 + mtime」，不读内容', t => {
  const file = join(scratchDir(t), 'bundle.js')
  writeFileSync(file, 'x'.repeat(CONTENT_HASH_MAX_BYTES + 1))

  const artifact = recordArtifact(file)
  assert.equal(artifact.contentHash, null, '大文件不算哈希，免得拖慢回合收尾')
  assert.equal(artifact.contentReason, 'too-large')
  assert.equal(artifact.contentSize, CONTENT_HASH_MAX_BYTES + 1, '至少要留下大小')
  assert.equal(typeof artifact.contentMtimeMs, 'number', '再留下 mtime，凑成弱凭据')
})

test('内容指纹：旧证据行没有这个字段也读得通，非代码文件不白读盘（向后兼容）', t => {
  const dir = scratchDir(t)
  const missing = join(dir, 'old.js')
  // 旧 jsonl 的条目只有 path + sha256。`deriveStatus` 压根不看 artifacts，这里把
  // 「读旧数据不崩、旧字段不丢」钉住。
  const old = {
    changedFiles: [missing],
    verifications: [{ tool: 'pwsh', ok: true, strength: 'strong' }],
    artifacts: [{ path: missing, sha256: 'abc123' }],
  }
  assert.equal(deriveStatus(old), 'PASS')

  const record = buildEvidenceRecord(old)
  assert.equal(record.artifacts[0].sha256, 'abc123')
  assert.equal(record.artifacts[0].contentHash, null, '盘上没有这份文件 → 留 null，不抛')
  assert.equal(record.artifacts[0].contentReason, 'unreadable')

  const doc = recordArtifact(join(dir, 'notes.md'))
  assert.equal('contentHash' in doc, false, '.md 不参与内容指纹，别为它读盘')
  assert.equal(doc.sha256, 'deadbeef')
})

test('summarizeVerifications: 命令进程层三个字段能穿过组装层落盘', () => {
  // 1.12.2 的教训：settleCall 产出了 exitCode/exitMarker/commandResult，
  // 但 index.js 手写白名单没带上，测试只测上游 → 真实 jsonl 里永远是旧形态。
  const out = summarizeVerifications([
    {
      tool: 'pwsh',
      ok: true,
      strength: 'weak',
      count: 1,
      exitCode: 1,
      exitMarker: '[exit code: 1]',
      commandResult: 'failed',
    },
    {
      tool: 'pwsh',
      ok: true,
      strength: 'strong',
      count: 2,
      exitCode: null,
      exitMarker: null,
      commandResult: 'unknown',
    },
  ], 7)
  assert.equal(out.length, 2)
  assert.equal(out[0].exitCode, 1)
  assert.equal(out[0].exitMarker, '[exit code: 1]')
  assert.equal(out[0].commandResult, 'failed')
  assert.equal(out[0].summary, '7 轮')
  assert.equal(out[1].exitCode, null, 'null 表示查过、没有，不能被当成缺字段丢掉')
  assert.equal(out[1].commandResult, 'unknown')
})

test('summarizeVerifications: 旧形态没有新字段，不补 null 冒充「查过了」', () => {
  const out = summarizeVerifications([{ tool: 'pwsh', ok: true, strength: 'weak' }], 1)
  assert.equal(out.length, 1)
  assert.equal('exitCode' in out[0], false)
  assert.equal('exitMarker' in out[0], false)
  assert.equal('commandResult' in out[0], false)
  assert.equal(out[0].count, 1)
  assert.equal(out[0].ok, true)
})
