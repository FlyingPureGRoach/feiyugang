/**
 * silent-failure.test.mjs —— 「失败必须出声」的回归测试。
 *
 * 这份测试要钉死三件在真机上才会暴露的事，纯业务断言抓不到：
 *
 * 1. **宿主的 `ctx.logger` 是对象，不是工厂函数。**
 *    cordis 4 的 `ctx.logger` 是一个 Logger 实例，`warn/info/debug/error` 直接挂在
 *    对象上。旧代码写的是 `typeof ctx?.logger === 'function' ? ctx.logger('tool-scope') : undefined`
 *    —— 恒为 false，于是 `logger` 永远是 undefined，插件从上线到现在**没往宿主
 *    日志写过一行**。假宿主如果照着错误形状造（`logger()` 是函数），这条永远测不出来，
 *    所以这里必须用**对象形状**的 logger。
 *
 * 2. **落盘行必须带包名和级别。**
 *    turn-gate 的落盘格式是 `时间  正文`，grep `warn` 捞不到任何东西。本包落盘要写成
 *    `时间  [tool-scope] [WARN] 正文`，且一条日志只占一行（堆栈里的换行要折掉）。
 *
 * 3. **每条静默 catch 都得写「为什么可以静默」。**
 *    静默本身不是错，没写理由的静默才是 —— 下一个人看不出这是权衡还是漏了。
 *    这条用静态扫描兜底，扫的是 `lib/*.js` 的每个 catch 块。
 *
 * 跑法（node 不在 PATH，用绝对路径）：
 *   node --test --test-isolation=none dsh_plugins/dsh-tool-scope/tests/silent-failure.test.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

import * as plugin from '../lib/index.js'

// 默认不落盘：本文件只有「落盘」那条用例会临时打开它，并指向临时目录。
// 其余用例一律只走宿主 logger —— 绝不往真机的 tool-scope-debug.log 里塞测试数据。
process.env.DSH_TOOL_SCOPE_NO_LOG = '1'

const CWD = 'E:\\work\\testarea'
const LIB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib')

/**
 * cordis 4 的真实形状：`ctx.logger` 是对象，级别方法挂在它上面。
 * @returns {{ events: {level: string, msg: unknown, args: unknown[]}[], logger: object }}
 */
function makeObjectLogger() {
  const events = []
  const record = (level) => (msg, ...args) => { events.push({ level, msg, args }) }
  return {
    events,
    logger: {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    },
  }
}

/** 只够本插件用的假宿主上下文（与 integration.test.mjs 同形，但 logger 是对象）。 */
function makeHost(logger) {
  const listeners = new Map()
  const guards = []
  const tools = []
  const host = {
    ctx: {
      on(name, fn) {
        listeners.set(name, fn)
        return () => {}
      },
      effect(fn) {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      logger,
      workingDirectory: { get: () => CWD },
      userQuestions: undefined,
      tools: {
        guard(fn) {
          guards.push(fn)
          return () => {}
        },
        register(definition) {
          tools.push(definition)
          return () => {}
        },
      },
    },
    listeners,
    guards,
    tools,
  }
  return host
}

function makeAgent(names) {
  const restrictions = []
  const agent = {
    session: { id: 'sess-silent' },
    ctx: {
      effect(fn) {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      tools: {
        definitions() {
          return names.map((name) => ({ name }))
        },
        restrict(filter) {
          restrictions.push(filter)
          return () => {}
        },
      },
    },
  }
  return { agent, restrictions }
}

function makeStore(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-scope-silent-'))
  const file = path.join(dir, 'tool-scope.json')
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  return file
}

const REAL_NAMES = ['pwsh', 'read', 'edit', 'schedule_list']

/** 把一条会抛错的 `execution` 塞给兜底 guard 用。 */
const explodingExecution = {
  get agent() {
    throw new Error('宿主给了个读不了的 execution')
  },
  name: 'schedule_list',
}

describe('失败必须出声', () => {
  it('ctx.logger 是对象时日志真的进宿主（旧代码这里恒 false、一条都进不去）', () => {
    const { events, logger } = makeObjectLogger()
    const host = makeHost(logger)
    const storePath = makeStore('{"version":1,"dirs":{}}')

    // 一条坏规则会被丢弃 —— 这是 apply 期间最稳定的一条 warn，不依赖会话时序。
    plugin.apply(host.ctx, {
      storePath,
      askOnNewDirectory: false,
      rules: [{ cwd: CWD }],
    })

    assert.ok(events.length > 0, '对象形状的 ctx.logger 一条日志都没收到：说明还在用 typeof === "function" 判断')
    assert.ok(
      events.some((event) => event.level === 'warn' && String(event.msg).includes('静态规则')),
      '丢弃坏规则那条 warn 应该进宿主日志，实际收到：' + JSON.stringify(events),
    )
  })

  it('兜底 guard 自己出错时必须留 warn，不能悄悄放过', () => {
    const { events, logger } = makeObjectLogger()
    const host = makeHost(logger)
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { agent } = makeAgent(REAL_NAMES)

    plugin.apply(host.ctx, { storePath, askOnNewDirectory: false })
    host.listeners.get('agent/created')({ agent, source: 'startup' })
    host.listeners.get('session/event')(agent.session, { type: 'turn/start' })

    const before = events.length
    // guard 自己读 execution 时抛错：不能掀会话，但必须报一次。
    assert.equal(host.guards[0](explodingExecution), undefined, '出错时不能让工具调用跟着崩')

    const fresh = events.slice(before)
    assert.ok(
      fresh.some((event) => event.level === 'warn' && String(event.msg).includes('兜底 guard')),
      '兜底 guard 失灵必须留 warn，实际新增：' + JSON.stringify(fresh),
    )

    // 同一个错误只报一次：guard 每次工具调用都跑，不能变成刷屏。
    const afterFirst = events.length
    host.guards[0](explodingExecution)
    assert.equal(events.length, afterFirst, '同一个 guard 错误只该报一次')
  })

  it('落盘行带包名 + 级别，且一条日志只占一行', () => {
    assert.equal(typeof plugin.formatLogLine, 'function', '应导出 formatLogLine（落盘格式的可测入口）')
    assert.equal(plugin.formatLogLine('warn', '挂限制失败'), '[tool-scope] [WARN] 挂限制失败')
    assert.equal(plugin.formatLogLine('info', '本次启动'), '[tool-scope] [INFO] 本次启动')
    const withNewline = plugin.formatLogLine('warn', '第一行\n第二行')
    assert.equal(withNewline.includes('\n'), false, '堆栈换行必须折掉，否则第二行 grep 不到级别')
  })

  it('落盘真的写到 DSH_TOOL_SCOPE_LOG_PATH，并且行里能 grep 到级别', () => {
    assert.equal(typeof plugin.writeDebugLine, 'function', '应导出 writeDebugLine（落盘的可测入口）')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-scope-log-'))
    const file = path.join(dir, 'debug.log')
    const previousNoLog = process.env.DSH_TOOL_SCOPE_NO_LOG
    const previousPath = process.env.DSH_TOOL_SCOPE_LOG_PATH
    process.env.DSH_TOOL_SCOPE_LOG_PATH = file
    delete process.env.DSH_TOOL_SCOPE_NO_LOG
    try {
      assert.equal(plugin.writeDebugLine('warn', '落盘级别自测'), true)
      const text = fs.readFileSync(file, 'utf8')
      assert.match(text, /\[tool-scope\] \[WARN\] 落盘级别自测/)
      assert.equal(text.trimEnd().split(/\r?\n/).length, 1, '一条日志应该只落一行')
    } finally {
      if (previousNoLog === undefined) delete process.env.DSH_TOOL_SCOPE_NO_LOG
      else process.env.DSH_TOOL_SCOPE_NO_LOG = previousNoLog
      if (previousPath === undefined) delete process.env.DSH_TOOL_SCOPE_LOG_PATH
      else process.env.DSH_TOOL_SCOPE_LOG_PATH = previousPath
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('lib 里每条静默 catch 都写了「为什么可以静默」', () => {
    const offenders = []
    for (const file of fs.readdirSync(LIB_DIR).filter((name) => name.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(LIB_DIR, file), 'utf8')
      for (const block of findCatchBlocks(source)) {
        if (block.speaks || block.reason) continue
        offenders.push(`${file}:${block.line}`)
      }
    }
    assert.deepEqual(
      offenders,
      [],
      '这些 catch 既不出声也没写理由，下一个人分不清是权衡还是漏了：' + offenders.join(', '),
    )
  })
})

// ── 静态扫描：找 catch 块、判断它出声了没、写理由了没 ─────────────────────────

/**
 * 把注释和字符串内容抹成空格（保留换行），这样括号配对不会被正文里的花括号骗到。
 * @param {string} source 源码
 * @returns {string} 等长的「只剩代码」文本
 */
function maskNonCode(source) {
  const chars = source.split('')
  let state = 'code'
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    const next = chars[i + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch === '/' && next === '*') { state = 'block'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch === "'" || ch === '"' || ch === '`') { state = 'string'; chars[i] = ' '; continue }
      continue
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; continue }
      chars[i] = ' '
      continue
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch !== '\n') chars[i] = ' '
      continue
    }
    // string
    if (ch === '\\') { chars[i] = ' '; if (i + 1 < chars.length && chars[i + 1] !== '\n') { chars[i + 1] = ' '; i += 1 } continue }
    if (ch === "'" || ch === '"' || ch === '`') { state = 'code'; chars[i] = ' '; continue }
    if (ch !== '\n') chars[i] = ' '
  }
  return chars.join('')
}

/**
 * 扫出每个 catch 块：它出声了没（speaks）、写理由了没（reason）、在第几行。
 * @param {string} source 源码
 * @returns {{line:number, speaks:boolean, reason:boolean}[]}
 */
function findCatchBlocks(source) {
  const mask = maskNonCode(source)
  const blocks = []
  const pattern = /\bcatch\s*(?:\([^)]*\))?\s*\{/g
  let match
  while ((match = pattern.exec(mask)) !== null) {
    const open = mask.indexOf('{', match.index)
    let depth = 0
    let close = open
    for (; close < mask.length; close += 1) {
      if (mask[close] === '{') depth += 1
      else if (mask[close] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    const bodyMask = mask.slice(open + 1, close)
    const bodyRaw = source.slice(open + 1, close + 1)
    // catch 那行前面紧挨着的注释也算（`// 说明` 写在 catch 上一行）。
    const lineStart = source.lastIndexOf('\n', match.index) + 1
    const before = source.slice(Math.max(0, lineStart - 220), lineStart)
    const speaks = /\b(?:warn|info|debug|error|logAt|console\.(?:warn|error|log))\s*[.(]|\bthrow\b/.test(bodyMask)
    const reason = /\/\/|\/\*/.test(bodyRaw) || /\/\/|\/\*/.test(before)
    const line = source.slice(0, match.index).split('\n').length
    blocks.push({ line, speaks, reason })
  }
  return blocks
}
