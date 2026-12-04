/**
 * 配置文件读取的切片测试。
 *
 * 配置坏了绝不能把整个检查搞挂 —— 主人一个手滑的逗号不该让门禁罢工，
 * 也不该悄悄退化成「什么都不查」（那等于把拦网拆了还没人说）。
 * 所以坏输入的约定是：**退回默认 + 留一条告警**，告警由调用方塞进日志。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_CONFIG,
  loadConfig,
  normalizeConfig,
} from '../lib/doc-placement-config.js'
import { DEFAULT_RULES } from '../lib/doc-placement.js'

// 3.1 第一次用还没写配置文件：全用默认，一声不吭。
test('配置：文件不存在时用默认值', () => {
  const config = loadConfig('C:\\Users\\admin\\.dsh\\doc-placement.json', () => {
    const error = new Error('ENOENT: no such file')
    error.code = 'ENOENT'
    throw error
  })
  assert.equal(config.mode, 'block')
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.deepEqual(config.warnings, [])
})

// 3.2 JSON 写坏了：退回默认，但要留痕，别让人以为改的规则生效了。
test('配置：坏 JSON 退回默认并留一条告警', () => {
  const config = loadConfig('doc-placement.json', () => '{"mode": ')
  assert.equal(config.mode, 'block')
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.equal(config.warnings.length, 1)
  assert.match(config.warnings[0], /JSON/)
})

// 3.3 三种模式都是合法值。
test('配置：mode 的 off / warn / block 都认', () => {
  for (const mode of ['off', 'warn', 'block']) {
    assert.equal(normalizeConfig({ mode }).mode, mode)
  }
})

// 3.4 写错模式：退回最保守的 block，并告诉人写错了。
test('配置：非法 mode 退回 block 并告警', () => {
  const config = normalizeConfig({ mode: 'block-all' })
  assert.equal(config.mode, 'block')
  assert.equal(config.warnings.length, 1)
})

// 3.5 自定义规则整组替换默认规则（不是合并 —— 合并会让默认规则删不掉）。
test('配置：自定义 rules 覆盖默认规则', () => {
  const custom = [{
    id: 'X1',
    type: 'line',
    files: ['交接.md'],
    verbs: ['安装'],
    excludes: [],
    suggestedPath: '工作区变动记录.md',
    level: 'warn',
  }]
  const config = normalizeConfig({ rules: custom })
  assert.equal(config.rules.length, 1)
  assert.equal(config.rules[0].id, 'X1')
  assert.deepEqual(config.warnings, [])
})

// 3.6 一条写残的规则不许带崩整组：丢掉它、留告警，好规则照用。
test('配置：残缺规则被丢掉，好的照用', () => {
  const config = normalizeConfig({
    rules: [null, {}, { id: 'X1' }, { id: 'X2', type: 'line', files: ['AGENT.md'] }],
  })
  assert.equal(config.rules.length, 1)
  assert.equal(config.rules[0].id, 'X2')
  assert.equal(config.warnings.length, 3)
})

// 3.7 配置根本读不出来（权限、目录被删）：也退回默认，不能抛。
test('配置：读取抛别的错也退回默认', () => {
  const config = loadConfig('doc-placement.json', () => {
    const error = new Error('EACCES: permission denied')
    error.code = 'EACCES'
    throw error
  })
  assert.equal(config.mode, 'block')
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.equal(config.warnings.length, 1)
})

// 3.8 默认配置本身要自洽：mode 是 block、rules 就是内置那两条。
test('配置：默认值自洽', () => {
  assert.equal(DEFAULT_CONFIG.mode, 'block')
  assert.deepEqual(DEFAULT_CONFIG.rules, DEFAULT_RULES)
  assert.deepEqual(DEFAULT_CONFIG.warnings, [])
})
