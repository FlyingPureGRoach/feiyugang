/**
 * Host 半身的系统提示注入测试。
 *
 * 这几条测的是「插件自己带说明书」这件承诺：注入段必须存在、名字固定、
 * 内容里真的提到了围栏写法与类名；宿主缺 systemPrompt 时不能把插件带崩；
 * 重复装配（DSH loader 的老毛病）要安静跳过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply, inject, name } from '../index.js'

/** 最小的假 ctx：effect 立即执行并返回 disposer，get 按名字取服务。 */
function fakeCtx({ services = {} } = {}) {
  const effects = []
  return {
    effects,
    get: (serviceName) => services[serviceName],
    effect(fn, label) {
      const dispose = fn()
      effects.push({ label, dispose })
      return dispose
    },
  }
}

test('插件名固定为 html-fence', () => {
  assert.equal(name, 'html-fence')
})

test('声明了 systemPrompt 依赖（没它就会被加载时序静默吞掉）', () => {
  assert.ok(Array.isArray(inject), 'inject 必须是数组')
  assert.ok(
    inject.includes('systemPrompt'),
    '必须声明 systemPrompt 依赖：本包在 bundle 里排得早，不声明时 apply 拿不到服务，注入会被静默跳过',
  )
})

test('往 systemPrompt 注册一段带围栏说明的段', () => {
  const sections = []
  const ctx = fakeCtx({
    services: {
      systemPrompt: {
        section(section) {
          sections.push(section)
          return () => {}
        },
      },
    },
  })

  apply(ctx)

  assert.equal(sections.length, 1, '应当注册且只注册一段')
  const [section] = sections
  assert.equal(section.name, 'tool:html-fence')
  assert.equal(section.order, 205)
  assert.match(section.text, /```html/, '必须告诉模型代码块语言标记是 html')
  assert.match(section.text, /dsh-grid/, '必须带上类名清单')
  assert.match(section.text, /900px/, '必须写明宽度上限')
  assert.match(section.text, /--dsh-accent/, '必须带上主题变量')
})

test('宿主没有 systemPrompt 服务时不抛，围栏仍可渲染', () => {
  const ctx = fakeCtx()
  assert.doesNotThrow(() => apply(ctx))
  assert.equal(ctx.effects.length, 1)
})

test('重复注册（already registered）安静跳过', () => {
  const ctx = fakeCtx({
    services: {
      systemPrompt: {
        section() {
          throw new Error('section "tool:html-fence" already registered')
        },
      },
    },
  })

  const originalWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    assert.doesNotThrow(() => apply(ctx))
  } finally {
    console.warn = originalWarn
  }
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /已注册/)
})

test('其他异常照常抛出，不吞掉真错误', () => {
  const ctx = fakeCtx({
    services: {
      systemPrompt: {
        section() {
          throw new Error('boom')
        },
      },
    },
  })
  assert.throws(() => apply(ctx), /boom/)
})
