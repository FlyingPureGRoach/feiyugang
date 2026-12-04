/**
 * 档位与前缀展开的测试。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM，必须单进程）：
 *   node --test --test-isolation=none tests/presets.test.mjs
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { PRESETS, PRESET_IDS, buildFilter, expandDeny, isPresetId } from '../lib/presets.js'

/** 一份贴近真实宿主的小工具表。 */
const NAMES = [
  'pwsh', 'read', 'write', 'edit', 'glob', 'grep', 'todo_write',
  'bookkeeping_append', 'bookkeeping_query', 'tts_speak',
  'rag_search', 'rag_ingest', 'office_docx', 'office_xlsx',
  'openmaic_render', 'openmaic_slide', 'schedule_add', 'team_task_start',
  'mcp__wincu__windows_computer_use_click', 'dlt_run', 'dlt_build',
  'plugin_manager', 'exit_plan_mode',
]

describe('expandDeny', () => {
  it('按前缀展开成精确名', () => {
    const { deny } = expandDeny(['bookkeeping_'], NAMES)
    assert.deepEqual(deny.sort(), ['bookkeeping_append', 'bookkeeping_query'])
  })

  it('不带下划线的前缀也能精确命中', () => {
    const { deny } = expandDeny(['plugin_manager'], NAMES)
    assert.deepEqual(deny, ['plugin_manager'])
  })

  it('一个都没匹配上时记进 unmatched', () => {
    const { deny, unmatched } = expandDeny(['nothing_', 'tts_'], NAMES)
    assert.deepEqual(deny, ['tts_speak'])
    assert.deepEqual(unmatched, ['nothing_'])
  })

  it('多个前缀命中同一工具时去重', () => {
    const { deny } = expandDeny(['openmaic_', 'openmaic_render', 'openmaic_'], NAMES)
    assert.deepEqual(deny.sort(), ['openmaic_render', 'openmaic_slide'])
  })

  it('空输入不炸', () => {
    assert.deepEqual(expandDeny([], NAMES), { deny: [], unmatched: [] })
    assert.deepEqual(expandDeny(null, NAMES), { deny: [], unmatched: [] })
    assert.deepEqual(expandDeny(['tts_'], null), { deny: [], unmatched: ['tts_'] })
  })

  it('空字符串前缀被忽略', () => {
    const { deny } = expandDeny(['', 'tts_'], NAMES)
    assert.deepEqual(deny, ['tts_speak'])
  })
})

describe('buildFilter', () => {
  it('全开档不产生过滤器', () => {
    assert.equal(buildFilter('all', NAMES), null)
  })

  it('写代码档砍掉非代码工具、留下代码工具', () => {
    const filter = buildFilter('code', NAMES)
    assert.ok(filter !== null)
    assert.ok(filter.deny.includes('bookkeeping_append'))
    assert.ok(filter.deny.includes('office_docx'))
    assert.ok(!filter.deny.includes('pwsh'))
    assert.ok(!filter.deny.includes('edit'))
  })

  it('写文档档砍掉电脑操控与编译，留下文件工具', () => {
    const filter = buildFilter('doc', NAMES)
    assert.ok(filter !== null)
    assert.ok(filter.deny.includes('mcp__wincu__windows_computer_use_click'))
    assert.ok(filter.deny.includes('dlt_run'))
    assert.ok(filter.deny.includes('plugin_manager'))
    assert.ok(!filter.deny.includes('read'))
    assert.ok(!filter.deny.includes('office_docx'))
  })

  it('工具表里一个都对不上时，静态名单照样并进来', () => {
    const filter = buildFilter('code', ['pwsh', 'read'])
    assert.notEqual(filter, null)
    // 动态一个都没命中也得砍：静态名单是补充、不是退路。这就是 42 vs 46 的修法。
    assert.ok(filter.deny.includes('schedule_list'))
    assert.ok(!filter.deny.includes('pwsh'))
    // 动态为空，没有可降级的第二档。
    assert.equal(filter.tiers.length, 1)
    assert.deepEqual(filter.tiers[0].deny, filter.deny)
  })

  it('清单里漏了一组时给出两档降级顺序', () => {
    // 复现实测：definitions() 里没有 schedule_*，它们明明能调。
    const partial = NAMES.filter((name) => !name.startsWith('schedule_'))
    const filter = buildFilter('code', partial)
    assert.notEqual(filter, null)
    assert.equal(filter.tiers.length, 2)
    assert.ok(filter.tiers[0].deny.includes('schedule_list'))
    assert.ok(!filter.tiers[1].deny.includes('schedule_list'))
    assert.ok(filter.tiers[1].deny.includes('bookkeeping_append'))
  })

  it('压根拿不到工具表时退回静态名单（写代码档）', () => {
    const filter = buildFilter('code', [])
    assert.notEqual(filter, null)
    assert.ok(filter.deny.includes('schedule_list'))
    assert.ok(filter.deny.includes('bookkeeping_add'))
    assert.ok(!filter.deny.includes('pwsh'))
  })

  it('没有静态名单的档位拿不到工具表时仍是 null', () => {
    assert.equal(buildFilter('doc', []), null)
    assert.equal(buildFilter('all', []), null)
  })

  it('不认识的档位返回 null', () => {
    assert.equal(buildFilter('nope', NAMES), null)
    assert.equal(buildFilter(undefined, NAMES), null)
  })
})

describe('isPresetId', () => {
  it('认得三个档', () => {
    for (const id of PRESET_IDS) assert.equal(isPresetId(id), true)
  })

  it('不认别的', () => {
    assert.equal(isPresetId('nope'), false)
    assert.equal(isPresetId(''), false)
    assert.equal(isPresetId(null), false)
    assert.equal(isPresetId(42), false)
  })
})

describe('PRESETS 形状', () => {
  it('每档都有中文标签、说明和前缀表', () => {
    for (const id of PRESET_IDS) {
      const preset = PRESETS[id]
      assert.equal(typeof preset.label, 'string')
      assert.ok(preset.label.length > 0)
      assert.equal(typeof preset.description, 'string')
      assert.ok(Array.isArray(preset.denyPrefixes))
    }
  })

  it('全开档确实一个都不砍', () => {
    assert.deepEqual(PRESETS.all.denyPrefixes, [])
  })

  it('写代码档的前缀一个都没有多余的空串', () => {
    for (const prefix of PRESETS.code.denyPrefixes) {
      assert.ok(typeof prefix === 'string' && prefix.length > 0)
    }
  })
})
