// tests/no-events.test.mjs —— 治「observe 静默丢事件」的盲区。
//
// 缘起：specs\评审-12-03.md 第 85 行记着 11-28 真丢了一整个回合的事件，
// 当时 `observe` 遇到不认识的 type 直接 `return undefined`，调用方无从区分
// 「这条事件正常」和「这条事件我不认识」。1.4.11 修了：default 分支把 type 名返回出来，
// 调用方（lib\index.js:255）只对 `tool/*`、`turn/*`、`assistant/*` 三类报 warn
// （`step/start`、`user/message` 这些本来就不归门禁管，一律报会把日志刷成噪声）。
//
// 这个文件锁住那套行为的三条底线：
//   1. 畸形输入绝不抛 —— observe 在 session/event 监听器里跑，抛一次就丢一条事件；
//   2. 畸形输入绝不污染状态 —— 半个 tool/call 不能把 state.calls 塞进垃圾；
//   3. 不认识的 type 必须把名字交出来，让调用方能报。

import test from 'node:test'
import assert from 'node:assert/strict'
import { beginTurn, observe } from '../lib/tracking.js'

/** 造一个刚开轮的状态。 */
function freshState(turn = 1) {
  const state = { nudgedTurn: null, notices: [], noticesTurn: null, docBlockedTurn: null, docLengthNoticed: false, dutyNoticed: new Set(), staleNoticeTurn: null }
  beginTurn(state, turn)
  return state
}

/** 快照与判定有关的字段，用来比对「有没有被污染」。 */
function snapshot(state) {
  return {
    turn: state.turn,
    tools: [...state.tools],
    calls: state.calls.map((call) => call?.key ?? call?.name ?? null),
    verifications: [...state.verifications],
    verified: state.verified,
    strongVerified: state.strongVerified,
    shellWrote: state.shellWrote,
    lastText: state.lastText,
  }
}

test('畸形事件一律不抛', () => {
  const state = freshState()
  const junk = [null, undefined, 0, '', 'tool/call', [], {}, { type: null }, { type: 42 }, { type: 'tool/call' }, { type: 'tool/call', data: null }, { type: 'tool/call', data: 'x' }, { data: {} }]
  for (const event of junk) {
    assert.doesNotThrow(() => observe(state, event, {}), `喂 ${JSON.stringify(event)} 时抛了`)
  }
})

test('畸形事件不污染状态', () => {
  const state = freshState()
  const before = snapshot(state)
  observe(state, { type: 'tool/call', data: null }, {})
  observe(state, { type: 'tool/call', data: 'not-an-object' }, {})
  observe(state, { type: 'assistant/message' }, {})
  observe(state, { type: 'tool/result', data: null }, {})
  observe(state, null, {})
  assert.deepEqual(snapshot(state), before)
})

test('不认识的 type 把名字交出来（调用方靠它决定要不要报）', () => {
  const state = freshState()
  assert.equal(observe(state, { type: 'tool/call.v2', data: {} }, {}), 'tool/call.v2')
  assert.equal(observe(state, { type: 'turn/start.v2', data: {} }, {}), 'turn/start.v2')
  assert.equal(observe(state, { type: 'assistant/attempt', data: {} }, {}), 'assistant/attempt')
})

test('认识的 type 不返回名字（返回 undefined，调用方靠 typeof 判断不告警）', () => {
  const state = freshState()
  assert.equal(observe(state, { type: 'tool/call', data: { name: 'write', input: { path: 'a.js' } } }, {}), undefined)
  assert.equal(observe(state, { type: 'assistant/message', data: { text: '写好了' } }, {}), undefined)
})

test('逐字跑通一个「没有任何 tool/call」的回合也不抛', () => {
  const state = freshState(33)
  const events = [
    { type: 'turn/start', data: { turn: 33 } },
    { type: 'assistant/message', data: { text: '我先看看这段代码。' } },
    { type: 'assistant/attempt', data: {} },
  ]
  for (const event of events) assert.doesNotThrow(() => observe(state, event, {}))
  // 没见过工具调用，就不该冒出任何「已验证」。
  assert.equal(state.calls.length, 0)
  assert.equal(state.verified, false)
  assert.equal(state.strongVerified, false)
  assert.equal(state.turn, 33)
})
