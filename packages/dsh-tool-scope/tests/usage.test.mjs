/**
 * 设置页频次统计的测试。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM，必须单进程）：
 *   node --test --test-isolation=none tests/usage.test.mjs
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { countToolUsage, mergeUsage } from '../lib/usage.js'

const line = (record) => JSON.stringify(record)

describe('countToolUsage', () => {
  it('从 transcript 数工具名', () => {
    const text = [
      line({ transcript: [{ tool: 'pwsh' }, { tool: 'read' }, { tool: 'pwsh' }] }),
      line({ transcript: [{ tool: 'read' }] }),
    ].join('\n')
    const counts = countToolUsage(text)
    assert.equal(counts.get('pwsh'), 2)
    assert.equal(counts.get('read'), 2)
  })

  it('transcript / calls / verifications 三处都数，同名累加', () => {
    const text = [
      line({ transcript: [{ tool: 'pwsh' }] }),
      line({ calls: [{ tool: 'pwsh' }, { tool: 'grep' }] }),
      line({ verifications: [{ tool: 'pwsh' }] }),
    ].join('\n')
    const counts = countToolUsage(text)
    assert.equal(counts.get('pwsh'), 3)
    assert.equal(counts.get('grep'), 1)
  })

  it('字符串条目也算', () => {
    const counts = countToolUsage(line({ calls: ['pwsh', 'pwsh'] }))
    assert.equal(counts.get('pwsh'), 2)
  })

  it('坏行、空行、缺字段的记录跳过，不抛错', () => {
    const text = [
      '',
      '{not json',
      line({ status: 'PASS' }),
      line({ transcript: 'not-an-array' }),
      line({ transcript: [null, 42, { tool: 7 }, { tool: '' }] }),
      line({ transcript: [{ tool: 'ok' }] }),
    ].join('\n')
    const counts = countToolUsage(text)
    assert.equal(counts.get('ok'), 1)
    assert.equal(counts.size, 1)
  })

  it('非字符串输入给空结果', () => {
    assert.equal(countToolUsage(undefined).size, 0)
    assert.equal(countToolUsage('').size, 0)
  })
})

describe('mergeUsage', () => {
  it('按频次降序，同频按名字', () => {
    const counts = new Map([['b', 2], ['a', 2], ['c', 9]])
    const rows = mergeUsage(['a', 'b', 'c'], counts)
    assert.deepEqual(rows.map((row) => row.name), ['c', 'a', 'b'])
  })

  it('清单外的历史工具也列出来，标 available:false', () => {
    const rows = mergeUsage(['read'], new Map([['retired', 5]]))
    assert.deepEqual(rows, [
      { name: 'retired', count: 5, available: false },
      { name: 'read', count: 0, available: true },
    ])
  })

  it('没有频次时全 0，按名字排', () => {
    const rows = mergeUsage(['z', 'a'], new Map())
    assert.deepEqual(rows.map((row) => [row.name, row.count, row.available]), [
      ['a', 0, true],
      ['z', 0, true],
    ])
  })

  it('脏名字被忽略（空串 / 非字符串）', () => {
    const rows = mergeUsage(['', null, 42, 'ok'], new Map())
    assert.deepEqual(rows.map((row) => row.name), ['ok'])
  })

  it('names 不是数组也不抛错', () => {
    const rows = mergeUsage(undefined, new Map([['x', 1]]))
    assert.deepEqual(rows.map((row) => row.name), ['x'])
  })
})
