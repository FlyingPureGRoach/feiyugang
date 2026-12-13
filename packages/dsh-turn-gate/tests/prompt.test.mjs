import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

/**
 * 假宿主：只搭 `apply` 真会用到的那几样。
 *
 * `withPrompt: false` 模拟"宿主没装 systemPrompt 服务"——真宿主一定装，
 * 但要保证缺了也不把插件带崩。
 */
function fakeHost({ withPrompt = true } = {}) {
  const sections = []
  const ctx = {
    logger: { debug() {}, info() {}, warn() {} },
    effect(fn) {
      return fn()
    },
    on() {},
    get(name) {
      if (name !== 'systemPrompt' || !withPrompt) return undefined
      return {
        section(options) {
          sections.push(options)
          return () => {}
        },
      }
    },
  }
  return { ctx, sections }
}

function run(options = {}) {
  const debugPath = join(mkdtempSync(join(tmpdir(), 'tg-prompt-')), 'debug.log')
  const { ctx, sections } = fakeHost(options)
  apply(ctx, { debugPath, recordEvidence: false, ...(options.config ?? {}) })
  return sections
}

test('注册门禁说明书：段名、序号、该说的事都在', () => {
  const sections = run()
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'tool:turn-gate')
  assert.equal(sections[0].order, 206)
  const text = sections[0].text
  assert.match(text, /完成门禁/)
  assert.match(text, /Get-ChildItem/) // 明说「看一眼的命令不算验证」
  assert.match(text, /Node --check|node --check|构建|测试/)
})

test('宿主没有 systemPrompt 服务：不崩，门禁照常装', () => {
  assert.doesNotThrow(() => run({ withPrompt: false }))
})

test('dryRun 时注明只记账不拦截；关掉后不再提 dryRun', () => {
  const dry = run({ config: { dryRun: true } })
  assert.match(dry[0].text, /dryRun/)

  const live = run({ config: { dryRun: false } })
  assert.doesNotMatch(live[0].text, /dryRun/)
  assert.match(live[0].text, /被打回/)
})
