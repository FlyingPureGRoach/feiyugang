/**
 * 验「宿主收不收这个 schema」，不是验「逻辑对不对」。
 *
 * 存在理由很直接：0.7.0 到 0.8.1 连着三个版本，`tool_scope` 工具一次都没注册成功过
 * （property 里写了 `required: true`），而当时 96 个测试全绿 —— 它们验的全是逻辑。
 * 这一层补的就是那个洞：把插件真正注册出去的每个 `output.schema` 拿出来过一遍
 * 宿主的校验规则。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { apply } from '../lib/index.js'
import { assertSupportedSchema, collectSchemaViolations } from '../lib/schema-check.js'

process.env.DSH_TOOL_SCOPE_NO_LOG = '1'

/** 建一个只够 apply() 跑起来的最小假宿主。 */
function makeHost() {
  const tools = []
  const ctx = {
    on() {
      return () => {}
    },
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    logger() {
      return { warn() {} }
    },
    workingDirectory: { get: () => 'E:\\work\\testarea' },
    tools: {
      guard() {
        return () => {}
      },
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
  }
  return { ctx, tools }
}

describe('校验器：认得出真实踩过的坑', () => {
  it('property 里写 required: true —— 就是 0.8.1 那次', () => {
    const bad = {
      type: 'object',
      properties: {
        ok: { type: 'boolean', required: true, description: '成功' },
      },
    }
    const v = collectSchemaViolations(bad)
    assert.ok(v.length > 0, '应该报违规')
    assert.ok(
      v.some(line => line.includes('ok.required')),
      '要指名道姓点到 properties.ok.required，实际：' + v.join(' | '),
    )
    assert.throws(() => assertSupportedSchema(bad), /宿主不会收/)
  })

  it('用了白名单外的关键字', () => {
    const v = collectSchemaViolations({
      type: 'string',
      pattern: '^a',
    })
    assert.ok(v.some(line => line.includes('pattern')), '实际：' + v.join(' | '))
  })

  it('properties 写在非 object 类型上', () => {
    const v = collectSchemaViolations({
      type: 'string',
      properties: { a: { type: 'string' } },
    })
    assert.ok(v.some(line => line.includes('not supported on type')), '实际：' + v.join(' | '))
  })

  it('required 不是字符串数组', () => {
    const v = collectSchemaViolations({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: 'a',
    })
    assert.ok(v.some(line => line.includes('required must be an array of strings')))
  })

  it('required 里的名字不在 properties 里', () => {
    const v = collectSchemaViolations({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a', 'b'],
    })
    assert.ok(v.some(line => line.includes('"b"')), '实际：' + v.join(' | '))
  })

  it('type 和 oneOf 同时写', () => {
    const v = collectSchemaViolations({
      type: 'object',
      oneOf: [{ type: 'object' }, { type: 'null' }],
    })
    assert.ok(v.some(line => line.includes('both type and oneOf')))
  })

  it('合规的 schema 一条都不报', () => {
    const good = {
      type: 'object',
      properties: {
        ok: { type: 'boolean', description: '成功' },
        preset: { type: 'string', description: '档位' },
        note: { type: 'string' },
        error: { type: 'string' },
      },
      required: ['ok', 'preset', 'note', 'error'],
      additionalProperties: false,
    }
    assert.deepEqual(collectSchemaViolations(good), [])
    assert.doesNotThrow(() => assertSupportedSchema(good))
  })
})

describe('本插件注册出去的工具，schema 宿主都会收', () => {
  it('apply() 至少注册了一个工具，且每个 output.schema 都合规', () => {
    const { ctx, tools } = makeHost()
    apply(ctx, { rules: [], storePath: 'C:\\Users\\user\\.dsh\\tool-scope.json' })

    assert.ok(tools.length > 0, 'apply() 应该注册工具')
    for (const definition of tools) {
      assert.ok(definition.name, '工具要有名字')
      assert.ok(definition.output, `${definition.name} 缺少 output`)
      assert.doesNotThrow(
        () => assertSupportedSchema(definition.output.schema, `工具 ${definition.name} 的 output.schema`),
        `${definition.name} 的 output.schema 宿主会拒`,
      )
    }
  })

  it('parameters 走另一套校验，required: true 在这里合法', () => {
    const { ctx, tools } = makeHost()
    apply(ctx, { rules: [] })
    const withRequired = tools.find(t => Object.values(t.parameters ?? {}).some(p => p.required === true))
    assert.ok(withRequired, 'tool_scope 的 preset 参数应该是 required: true')
  })
})
