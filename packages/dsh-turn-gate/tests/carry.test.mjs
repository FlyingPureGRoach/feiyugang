/**
 * 跨回合证据池：**验过的那一版，在产物没变时继续算数。**
 *
 * 为什么单独一个文件：`evidence.test.mjs` 管「这一轮写了什么」，这里管
 * 「上一轮的结论能不能带到这一轮」。两个问题的接缝不同，混在一起会让人以为
 * 每条测试都在测同一件事。
 *
 * 测什么（外部行为，不摸内部函数）：
 *   1. 证据行里有没有记下产物的指纹；
 *   2. 上一轮验过、这一轮只聊了几句，状态会不会被打回 UNVERIFIED；
 *   3. 这一轮又动了同一个文件但内容没变，算不算沿用；
 *   4. 内容真变了、却没重验，有没有降级 + 下一轮开头有没有提醒。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../lib/index.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'turn-gate-carry-'))
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * 一个只够用的宿主：一个会话、一个 agent、事件手递手喂进去。
 *
 * `ledger: false` 让这套测试不读任何账本文件 —— 那件事归 `ledger.test.mjs` 管。
 */
function createHarness(root, config = {}) {
  const handlers = new Map()
  const injected = []
  const steers = []
  const logs = []
  const session = { id: 'session-carry' }
  const agent = {
    session,
    steer(message) {
      steers.push(message)
    },
    inject(message) {
      injected.push(message)
    },
  }
  const ctx = {
    logger: {
      debug: line => logs.push({ level: 'debug', line }),
      info: line => logs.push({ level: 'info', line }),
      warn: line => logs.push({ level: 'warn', line }),
    },
    on(type, handler) {
      handlers.set(type, handler)
    },
    workingDirectory: {
      get() {
        return root
      },
    },
  }

  apply(ctx, {
    recordEvidence: true,
    evidencePath: join(root, 'evidence.jsonl'),
    // 落盘日志也落在临时目录：不传就会被算成真机 `~/.dsh/turn-gate-debug.log`。
    debugPath: join(root, 'debug.log'),
    // 干跑模式下 pre-step 一条提醒都不注入（2026-12-05），这里测的正是注入，得开真拦。
    dryRun: false,
    ledger: false,
    ...config,
  })
  handlers.get('agent/created')?.({ agent, source: 'startup' })

  return {
    injected,
    steers,
    logs,
    session,
    agent,
    emit: event => handlers.get('session/event')?.(session, event),
    stop: turn => handlers.get('agent/turn-stopping')?.({ agent, turn, signal: new AbortController().signal }),
    /** 走一次 `agent/pre-step`，返回这一步入场的消息。 */
    preStep: (turn, messages = []) =>
      handlers.get('agent/pre-step')?.(
        { agent, messages, turn, step: 1, signal: new AbortController().signal, modelSelection: {} },
        () => Promise.resolve({ kind: 'enter', messages }),
      ),
    records() {
      const text = readFileSync(join(root, 'evidence.jsonl'), 'utf8')
      return text.trim().length === 0
        ? []
        : text.trim().split('\n').map(line => JSON.parse(line))
    },
    lastRecord() {
      const all = this.records()
      return all[all.length - 1]
    },
  }
}

/** 一次「改了某个文件」的完整事件：调用 + 结果。 */
function emitEdit(harness, filePath, callId) {
  harness.emit({
    type: 'tool/call',
    data: { name: 'edit', callId, arguments: { file_path: filePath } },
  })
  harness.emit({ type: 'tool/result', data: { message: { toolCallId: callId } } })
}

/**
 * 一次「跑了条命令」的完整事件。
 *
 * `failed: true` 表示命令跑挂了（宿主给 `message.isError`）。2026-12-02 第三方审查指出
 * 「先跑通、后跑挂」时证据与门禁各说各话，这条参数就是为那个场景加的。
 */
function emitCommand(harness, command, callId, failed = false) {
  harness.emit({
    type: 'tool/call',
    data: { name: 'pwsh', callId, arguments: { command } },
  })
  harness.emit({
    type: 'tool/result',
    data: { message: { toolCallId: callId, isError: failed === true } },
  })
}

test('证据行里记下产物的指纹（路径 + 内容摘要）', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    writeFileSync(target, 'export const a = 1\n', 'utf8')

    const harness = createHarness(root)
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    await harness.stop(1)

    const record = harness.lastRecord()
    assert.equal(record.status, 'PASS')
    assert.equal(record.artifacts.length, 1)
    assert.equal(record.artifacts[0].path, target)
    assert.equal(record.artifacts[0].sha256, sha256('export const a = 1\n'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('上一轮验过、这一轮只说了一句话，状态不会被打回 UNVERIFIED', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    writeFileSync(target, 'export const a = 1\n', 'utf8')

    const harness = createHarness(root)
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    await harness.stop(1)
    assert.equal(harness.lastRecord().status, 'PASS')

    // 第二轮：一句话，没有工具调用，文件一个字没动。
    harness.emit({ type: 'turn/start', data: { turn: 2 } })
    harness.emit({
      type: 'assistant/message',
      data: { turn: 2, message: { content: [{ type: 'text', text: '都改完了，测试也过了。' }] } },
    })
    await harness.stop(2)

    const second = harness.lastRecord()
    assert.equal(second.status, 'PASS')
    assert.equal(second.carriedFrom, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('这一轮又动了同一个文件、内容没变，仍算沿用上一轮的结论', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    writeFileSync(target, 'export const a = 1\n', 'utf8')

    const harness = createHarness(root)
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    await harness.stop(1)

    // 第二轮又把同一份内容写了一遍（改了，但产物没变），也没跑命令。
    harness.emit({ type: 'turn/start', data: { turn: 2 } })
    writeFileSync(target, 'export const a = 1\n', 'utf8')
    emitEdit(harness, target, 'call-3')
    await harness.stop(2)

    const second = harness.lastRecord()
    assert.equal(second.status, 'PASS')
    assert.equal(second.carriedFrom, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('内容真变了却没重验：降级成 UNVERIFIED，并在下一轮开头提醒', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    writeFileSync(target, 'export const a = 1\n', 'utf8')

    const harness = createHarness(root)
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    await harness.stop(1)
    assert.equal(harness.lastRecord().status, 'PASS')

    // 第二轮：真改了内容，却没重跑命令，嘴上还说好了。
    harness.emit({ type: 'turn/start', data: { turn: 2 } })
    writeFileSync(target, 'export const a = 2\n', 'utf8')
    emitEdit(harness, target, 'call-3')
    harness.emit({
      type: 'assistant/message',
      data: { turn: 2, message: { content: [{ type: 'text', text: '改好了。' }] } },
    })
    await harness.stop(2)

    const second = harness.lastRecord()
    assert.equal(second.status, 'UNVERIFIED')
    assert.equal(second.carriedFrom, undefined)

    // 第三轮开头：模型该被告知「上次的证据已经不作数了」。
    harness.emit({ type: 'turn/start', data: { turn: 3 } })
    const decision = await harness.preStep(3, [{ id: 'u1' }])
    const stale = decision.messages.filter(item => item.source?.kind === 'turn-gate-stale')
    assert.equal(stale.length, 1)
    assert.ok(stale[0].content[0].text.includes('a.js'))
    assert.equal(harness.injected.length, 0, '证据过期提醒不该再走 inject')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('用 office 工具改文件也算改了，不能拿上一轮的结论顶', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    const doc = join(root, 'b.docx')
    writeFileSync(target, 'export const a = 1\n', 'utf8')
    writeFileSync(doc, 'BEFORE', 'utf8')

    const harness = createHarness(root)
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    await harness.stop(1)
    assert.equal(harness.lastRecord().status, 'PASS')

    // 第二轮：一条验证命令都没跑，改用 office 工具把 docx 换了内容。
    // 2026-12-02 审查实测过：只认 write/edit 时，这一轮会被记成 PASS + carriedFrom=1，
    // 而那份 docx 从头到尾没人验过。
    harness.emit({ type: 'turn/start', data: { turn: 2 } })
    writeFileSync(doc, 'AFTER', 'utf8')
    harness.emit({
      type: 'tool/call',
      data: { name: 'office_edit_docx', callId: 'call-3', arguments: { file_path: doc, edits: [] } },
    })
    harness.emit({ type: 'tool/result', data: { message: { toolCallId: 'call-3' } } })
    harness.emit({
      type: 'assistant/message',
      data: { turn: 2, message: { content: [{ type: 'text', text: '文档也改好了。' }] } },
    })
    await harness.stop(2)

    const second = harness.lastRecord()
    assert.equal(second.status, 'UNVERIFIED')
    assert.equal(second.carriedFrom, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('一轮里先跑通、后跑挂：证据算没验过，门禁也要打回', async () => {
  const root = tempDir()
  try {
    const target = join(root, 'a.js')
    writeFileSync(target, 'export const a = 1\n', 'utf8')

    const harness = createHarness(root, { dryRun: false })
    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    emitEdit(harness, target, 'call-1')
    emitCommand(harness, 'node --test', 'call-2')
    emitCommand(harness, 'node --test tests\\b.test.mjs', 'call-3', true)
    harness.emit({
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text: '都跑通了。' }] } },
    })
    await harness.stop(1)

    // 证据说这轮没验成……
    assert.equal(harness.lastRecord().status, 'INCOMPLETE')
    // ……门禁就不能放它过去。2026-12-02 审查实测过：只看「有没有一条成功」时这里放行，
    // 于是同一条记录里证据说没验成、门禁说通过。
    assert.ok(harness.steers.length >= 1, '有失败项却放行了')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
