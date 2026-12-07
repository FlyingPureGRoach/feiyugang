/**
 * dsh-turn-gate —— 观测字段（阶段 A）的测试。
 *
 * 2026-12-07：只给证据记录加 `transcript` / `observability`，**判定逻辑零改动**。
 * 这里钉住两件事：
 *   1. 新字段的默认值、上限、透传正确；
 *   2. 加不加新字段，`deriveStatus` 的结论完全一样 —— 万一哪天判定偷用了
 *      `transcript` 里的「成功」字样，这条测试会先炸。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM）：
 *   node --test --test-isolation=none tests/observability.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildEvidenceRecord, deriveStatus } from '../lib/judge.js'

/** 造一条能进 PASS 的输入（改过代码 + 强验证）。 */
function passingInput(extra = {}) {
  return {
    turn: 7,
    changedFiles: ['lib/a.js'],
    toolCalls: [],
    verifications: [{ tool: 'pwsh', ok: true, strength: 'strong' }],
    ...extra,
  }
}

test('observability: 默认值 —— 没显式给就一律保守（没看全、语义不可得）', () => {
  const record = buildEvidenceRecord(passingInput())
  assert.deepEqual(record.observability, {
    eventComplete: false,
    semanticComplete: false,
    missingEvents: 0,
  })
})

test('observability: eventComplete / missingEvents 如实透传', () => {
  const record = buildEvidenceRecord(passingInput({ eventComplete: true, missingEvents: 2 }))
  assert.equal(record.observability.eventComplete, true)
  assert.equal(record.observability.missingEvents, 2)
})

test('observability: missingEvents 负数归零，语义完整性恒 false', () => {
  const record = buildEvidenceRecord(passingInput({ eventComplete: true, missingEvents: -3 }))
  assert.equal(record.observability.missingEvents, 0)
  assert.equal(record.observability.semanticComplete, false)
})

test('transcript: 原样进记录', () => {
  const transcript = [{
    callId: 'c1',
    tool: 'pwsh',
    command: 'npm test',
    statements: [{ text: 'npm test', key: 'npm test', executionState: 'unknown', exitCode: null }],
    hostResult: { isError: false, exitCode: null, marker: null },
  }]
  const record = buildEvidenceRecord(passingInput({ transcript }))
  assert.equal(record.transcript.length, 1)
  assert.equal(record.transcript[0].command, 'npm test')
})

test('transcript: 空数组不写字段 —— 空回合每条多一个 [] 就是白占日志', () => {
  const record = buildEvidenceRecord(passingInput({ transcript: [] }))
  assert.equal('transcript' in record, false)
})

test('transcript: 最多收 24 条，多的截掉（jsonl 不能无上限膨胀）', () => {
  const transcript = Array.from({ length: 30 }, (_v, index) => ({
    callId: `c${index}`,
    tool: 'pwsh',
    command: `echo ${index}`,
    statements: [],
    hostResult: { isError: false, exitCode: null, marker: null },
  }))
  const record = buildEvidenceRecord(passingInput({ transcript }))
  assert.equal(record.transcript.length, 24)
})

test('transcript: 非对象条目被过滤，不会把坏数据写进日志', () => {
  const record = buildEvidenceRecord(passingInput({ transcript: [null, 'x', { callId: 'ok' }] }))
  assert.equal(record.transcript.length, 1)
  assert.equal(record.transcript[0].callId, 'ok')
})

test('判定不变：加不加 transcript / observability，结论完全一样', () => {
  const base = passingInput()
  const withObs = passingInput({
    transcript: [{ callId: 'c1', tool: 'pwsh', command: 'npm test' }],
    eventComplete: true,
    missingEvents: 0,
  })
  assert.equal(buildEvidenceRecord(base).status, buildEvidenceRecord(withObs).status)
  assert.equal(buildEvidenceRecord(base).status, 'PASS')
})

test('判定不变：观测字段说「完整」也不能把 UNVERIFIED 变 PASS', () => {
  const unverified = {
    turn: 8,
    changedFiles: ['lib/a.js'],
    toolCalls: [],
    verifications: [],
    eventComplete: true,
    transcript: [{ callId: 'c1', tool: 'pwsh', command: 'npm test' }],
  }
  assert.equal(buildEvidenceRecord(unverified).status, 'UNVERIFIED')
})

test('deriveStatus 本身不认 transcript 字段 —— 判定输入一个没加', () => {
  const without = deriveStatus({ changedFiles: ['lib/a.js'], verifications: [] })
  const withTranscript = deriveStatus({
    changedFiles: ['lib/a.js'],
    verifications: [],
    transcript: [{ callId: 'c1', tool: 'pwsh', command: 'npm test', hostResult: { exitCode: 0 } }],
  })
  assert.equal(without, withTranscript)
})
