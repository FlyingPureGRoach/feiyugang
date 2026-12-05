// tests/contract.test.mjs —— 宿主的 payload 一旦改形，门禁必须出声，不许静默。
//
// 缘起：specs\评审-12-03.md 第 86 行 —— `agent/pre-step` 的 payload 该有
// `agent/messages/turn/step/signal`，`agent/turn-stopping` 该有 `agent/turn/signal`。
// 当时这两处畸形就 `return`，外部只能观察到「什么都没发生」：
// 「门禁没生效」和「门禁判成没事」长得一模一样。
// 12-03 诊断的 P0-3 已修（`gate()` 开头三处都 log warn），这个文件把那些出口锁住 ——
// 谁哪天为了「清爽」把它们删掉，这里立刻红。
//
// 为什么是静态读源码而不是真调 gate()：`gate` 是 index.js 的模块私有函数，
// 不导出。为测试导出一个内部函数要改运行代码、跟着升版本重启，代价比这几条断言大。
// 静态断言挡不住「逻辑写错」，但挡得住「把告警删了」—— 那是这类事故的真正形态。

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(HERE, '..', 'lib', 'index.js'), 'utf8')

test('收尾事件缺 agent / turn 不是数字 / 没有 session —— 三处都要出声', () => {
  const expected = [
    '收尾事件的 payload 里没有 agent',
    '收尾事件的 turn 不是数字',
    'agent 上没有 session',
  ]
  for (const phrase of expected) {
    assert.ok(source.includes(phrase), `lib/index.js 里找不到告警「${phrase}」，是不是被删了`)
  }
})

test('pre-step 拿不到会话时要出声（否则提醒投不出去也没人知道）', () => {
  assert.ok(source.includes('本轮 pre-step 拿不到会话'), 'lib/index.js 里找不到「本轮 pre-step 拿不到会话」告警')
})

test('两个宿主挂点都在，且各自吞错留痕', () => {
  assert.match(source, /ctx\.on\('agent\/pre-step'/, '没有注册 agent/pre-step')
  assert.match(source, /ctx\.on\('agent\/turn-stopping'/, '没有注册 agent/turn-stopping')
  // serial 事件里抛错会掀掉整个轮次的收尾，所以必须吞 —— 但吞了要留 warn。
  const stopping = source.slice(source.indexOf("ctx.on('agent/turn-stopping'"))
  assert.match(stopping, /log\('warn'/, 'turn-stopping 的 catch 里没有 log warn')
  assert.match(stopping, /catch\s*\(/, 'turn-stopping 没有包 try/catch')
})

test('pre-step 的 next() 在 try 之外、且只调一次（waterfall 的规矩）', () => {
  const start = source.indexOf("ctx.on('agent/pre-step'")
  const body = source.slice(start, source.indexOf("ctx.on('agent/turn-stopping'"))
  const calls = body.match(/\bawait next\(\)/g) ?? []
  assert.equal(calls.length, 1, `next() 应该只调一次，实际 ${calls.length} 次`)
  // next() 不能出现在任何 try 块里面 —— 抛错时再调一次就是二次调用。
  const tryBlocks = body.match(/try\s*\{[\s\S]*?\n\s{2,4}\}/g) ?? []
  for (const block of tryBlocks) {
    assert.ok(!block.includes('await next()'), 'next() 被放进了 try 块，抛错时可能二次调用')
  }
})
