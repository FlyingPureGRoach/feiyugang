/**
 * 重启后的诚实：**上一轮没收尾，得说出来。**
 *
 * 2026-12-02 晚的真实事故：DSH 重启正好砸在跑到一半的那一轮上，恢复之后
 * `agent/turn-stopping` 迟迟不来，六轮里门禁一次没判，日志一句话都没有。
 * 人要自己去翻会话文件才看出「那一轮没收尾」。
 *
 * 做法不读会话流（那条路要解 zstd，插件里没有这个依赖）：每轮开头在
 * `evidence.jsonl` 旁边落一个 `inflight/<会话>.json` 标记，正常收尾就删掉。
 * 下次起会话时还有标记 —— 就是「上一轮没结算」。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../lib/index.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'turn-gate-resume-'))
}

function createHarness(root) {
  const handlers = new Map()
  const injected = []
  const steers = []
  const logs = []
  const session = { id: 'session-resume' }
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
    /** 收尾时信号已经是「取消了」的状态 —— 用户按了 Esc、或回合被打断。 */
    stopAborted(turn) {
      const controller = new AbortController()
      controller.abort()
      handlers.get('agent/turn-stopping')?.({ agent, turn, signal: controller.signal })
    },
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

test('上一轮开了没结尾：下次起会话时会在第一步开头点出来', async () => {
  const root = tempDir()
  try {
    // 第一个宿主：开了一轮，然后进程被杀 —— 没有 stop，所以没收尾。
    const first = createHarness(root)
    first.emit({ type: 'turn/start', data: { turn: 4 } })

    // 第二个宿主：同一个目录、同一个会话，相当于重启后再进来。
    const second = createHarness(root)
    const decision = await second.preStep(5, [{ id: 'u1' }])
    const notices = decision.messages.filter(item => item.source?.kind === 'turn-gate-resume')
    assert.equal(notices.length, 1)
    assert.ok(notices[0].content[0].text.includes('第 4 轮'))
    assert.ok(
      second.logs.some(item => item.level === 'info' && item.line.includes('上一轮没结算')),
      '日志里也要留一行，不能只在收件箱里说',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('正常收尾过的会话，重启后不该被误报', async () => {
  const root = tempDir()
  try {
    const first = createHarness(root)
    first.emit({ type: 'turn/start', data: { turn: 1 } })
    await first.stop(1)

    const second = createHarness(root)
    const decision = await second.preStep(2, [])
    const notices = decision.messages.filter(item => item.source?.kind === 'turn-gate-resume')
    assert.equal(notices.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('跨了重启的那一轮，证据行里要标出来', async () => {
  const root = tempDir()
  try {
    const first = createHarness(root)
    first.emit({ type: 'turn/start', data: { turn: 2 } })

    const second = createHarness(root)
    // 恢复后这一轮跑到收尾：证据行得带上「这一轮跨了重启」。
    second.emit({ type: 'turn/start', data: { turn: 2 } })
    second.emit({
      type: 'assistant/message',
      data: { turn: 2, message: { content: [{ type: 'text', text: '搞定了' }] } },
    })
    await second.stop(2)

    const record = second.lastRecord()
    assert.equal(record.turn, 2)
    assert.equal(record.resumedFromRestart, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('用户自己按停的回合，重启后不该被报成「DSH 砸断」', async () => {
  const root = tempDir()
  try {
    const first = createHarness(root)
    first.emit({ type: 'turn/start', data: { turn: 5 } })
    // 按 Esc 打断：收尾时信号已经取消。这一轮本来就没跑完，不是「进程被砸断」。
    await first.stopAborted(5)

    const second = createHarness(root)
    const decision = await second.preStep(6, [])
    const notices = decision.messages.filter(item => item.source?.kind === 'turn-gate-resume')
    assert.equal(notices.length, 0, '把用户主动取消报成了进程异常退出')
    assert.equal(
      second.logs.some(item => item.line.includes('上一轮没结算')),
      false,
      '日志里也不该说「上一轮没结算」',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
