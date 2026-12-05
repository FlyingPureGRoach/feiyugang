/**
 * 「外置 JSON 配置 → 判定」这条路的测试。
 *
 * 接的是两个模块的缝：`loadConfig()` 读出来的规则，直接喂给
 * `checkPlacement(filePath, content, config)`。这里不测接线层（`doc-placement-hook.js`），
 * 也不重复测纯规则细节（那些在 `doc-placement.test.mjs`）。
 *
 * 重点只有一句：配置写了就照配置查；配置写坏 / 没写 rules，行为跟内置一模一样。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { checkPlacement, DEFAULT_RULES } from '../lib/doc-placement.js'
import { loadConfig, normalizeConfig } from '../lib/doc-placement-config.js'

/** 造一个只认 `交接.md` 的正规流水。 */
const FLOW = '- **2026-12-04** 修好了日志轮转，改成按大小切。\n'

/** 读不到文件的假读法（模拟第一次用，还没建配置）。 */
function enoent() {
  const error = new Error('ENOENT: no such file')
  error.code = 'ENOENT'
  throw error
}

// 2.1 外部配置生效：配置把管辖文件换成 `NOTES.md`、动词换成自己的，
// 内置规则不管这份文件，所以命中只可能来自配置。
test('外部配置：rules 来自 JSON 时按 JSON 查', () => {
  const json = JSON.stringify({
    mode: 'warn',
    rules: [{
      id: 'X1',
      type: 'line',
      files: ['NOTES.md'],
      verbs: ['折腾'],
      excludes: [],
      suggestedPath: 'logs/',
      level: 'warn',
    }],
  })
  const config = loadConfig('doc-placement.json', () => json)

  assert.equal(config.mode, 'warn')
  assert.equal(config.rules.length, 1)
  assert.equal(config.rules[0].id, 'X1')
  assert.deepEqual(config.warnings, [])

  const content = '- **2026-12-04** 折腾了一下日志目录。\n'
  // 内置规则不管 NOTES.md，先坐实「不传配置 = 不报」。
  assert.deepEqual(checkPlacement('NOTES.md', content), [])

  const found = checkPlacement('NOTES.md', content, config)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'X1')
  assert.equal(found[0].line, 1)
  assert.equal(found[0].suggestedPath, 'logs/')
  assert.equal(found[0].level, 'warn')
})

// 2.2 配了 rules 但只给最小字段：缺的按类型从内置规则抄，不能静默永不命中。
test('外部配置：最小规则（id / type / files）会补齐 verbs 等字段', () => {
  const config = normalizeConfig({
    rules: [{ id: 'X2', type: 'line', files: ['交接.md'] }],
  })
  assert.deepEqual(config.warnings, [])
  const rule = config.rules[0]
  assert.ok(Array.isArray(rule.verbs) && rule.verbs.length > 0)
  assert.equal(rule.suggestedPath, 'logs/')
  assert.equal(rule.level, 'block')
  assert.equal(rule.codeBlock, 'skip')

  const found = checkPlacement('交接.md', FLOW, config)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'X2')
})

// 2.3 配置文件在、但没写 rules：整组退回内置，行为跟以前一样。
test('外部配置：配置缺 rules 时退回内置规则', () => {
  const config = loadConfig('doc-placement.json', () => '{"mode": "warn"}')
  assert.equal(config.mode, 'warn')
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.deepEqual(config.warnings, [])

  // 内置 R1 认「交接.md + 日期流水」，换配置对象进来也要一样报。
  const found = checkPlacement('交接.md', FLOW, config)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R1')
})

// 2.4 坏 JSON：退回内置并留一条告警，不能抛，也不能变成「什么都不查」。
test('外部配置：坏 JSON 退回内置并留告警', () => {
  const config = loadConfig('doc-placement.json', () => '{"rules": [')
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.equal(config.warnings.length, 1)
  assert.match(config.warnings[0], /JSON/)

  // 退回的不只是「配好了但没生效」，是真的还在查。
  const found = checkPlacement('交接.md', FLOW, config)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R1')
})

// 2.5 配置文件根本没建（第一次用）：一声不吭地走内置，不能算「配置坏了」。
test('外部配置：文件不存在时走内置且不告警', () => {
  const config = loadConfig('doc-placement.json', enoent)
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.deepEqual(config.warnings, [])
})

// 2.6 `#root-md`：根目录下任意 md 都归这条规则管，子目录里的不管，
// README / CHANGELOG 这类约定文件也不管。
test('外部配置：#root-md 只匹配根目录下的 md', () => {
  const config = normalizeConfig({
    rules: [{ id: 'X3', type: 'detail', files: ['#root-md'] }],
  })
  const bareDotnet = '读文件用 [System.IO.File]::ReadAllText($p) 这一句就够。\n'

  // 根目录 md：命中，规则 id 是配置里那个。
  const root = checkPlacement('AGENT.md', bareDotnet, config)
  assert.equal(root.length, 1)
  assert.equal(root[0].rule, 'X3')

  // 子目录里的 md：不算根目录。
  assert.deepEqual(checkPlacement('docs/GUIDE.md', bareDotnet, config), [])

  // 根目录的 README / CHANGELOG：社区约定文件，本来就该写命令块。
  assert.deepEqual(checkPlacement('README.md', bareDotnet, config), [])
  assert.deepEqual(checkPlacement('CHANGELOG.md', bareDotnet, config), [])
})

// 2.7 `files` 里混进不是字符串的项：丢掉能用的照用，留一句告警，绝不抛。
test('外部配置：files 里的坏项被丢掉，规则照用', () => {
  const config = normalizeConfig({
    rules: [{ id: 'X4', type: 'line', files: ['交接.md', 42, null, ''] }],
  })
  assert.equal(config.rules.length, 1)
  assert.deepEqual(config.rules[0].files, ['交接.md'])
  assert.equal(config.warnings.length, 1)
  assert.match(config.warnings[0], /files/)

  const found = checkPlacement('交接.md', FLOW, config)
  assert.equal(found.length, 1)
})

// 2.8 `files` 一项能用的都没有：跳过这条规则；全组都废时退回内置（不是「什么都不查」）。
test('外部配置：files 全废时跳过规则，全组废时退回内置', () => {
  const config = normalizeConfig({ rules: [{ id: 'X5', type: 'line', files: [42] }] })
  assert.deepEqual(config.rules, DEFAULT_RULES)
  assert.ok(config.warnings.length >= 1)

  const found = checkPlacement('交接.md', FLOW, config)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R1')
})

// 2.9 老写法（直接传规则数组）不许被新写法搞坏。
test('外部配置：直接传规则数组仍然生效', () => {
  const rules = [{
    id: 'X6',
    type: 'line',
    files: ['交接.md'],
    verbs: ['修好了'],
    excludes: [],
    suggestedPath: 'logs/',
    level: 'block',
  }]
  const found = checkPlacement('交接.md', FLOW, rules)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'X6')
})
