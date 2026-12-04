/**
 * 集成测试：把 `apply()` 真跑一遍，用假宿主顶替 cordis 上下文。
 *
 * 这些用例存在的理由很实际 —— 0.2.0 上线后「一个工具都没砍、弹窗也没出现」，
 * 光靠纯函数测试一个都发现不了，因为错的不是规则，是**时机**：`agent/created`
 * 那一刻工具表还是空的。所以这里要能复现「建会话时有工具表 / 没有工具表」
 * 两种情况，并断言 `restrict()` 到底在什么时候被调、带的是什么。
 *
 * 假宿主只实现本插件用到的那几样：`on` / `effect` / `logger` /
 * `workingDirectory.get` / `userQuestions.ask`，以及 agent 侧的
 * `ctx.effect` / `ctx.tools.definitions` / `ctx.tools.restrict`。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { apply } from '../lib/index.js'

// 测试不许往真日志里写：跑一次就是几十行，会把宿主真实的运行记录冲乱。
process.env.DSH_TOOL_SCOPE_NO_LOG = '1'

const CWD = 'E:\\work\\testarea'

/** 建一个只够本插件用的假宿主上下文。 */
function makeHost({ cwd = CWD, ask } = {}) {
  const listeners = new Map()
  const guards = []
  const tools = []
  /**
   * 插件说过的每一句话（`warn()` 落到 `ctx.logger().warn` 的那一层）。
   * 用来断言「子代理那条跳过原因只记一次、且不带 error 对象」——
   * 带了 error 就会被 `%o` 展开成整段堆栈，正是 2026-12-01 要修的病。
   */
  const logs = []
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
      logger() {
        return { warn(msg, ...args) { logs.push({ msg, args }) } }
      },
      workingDirectory: { get: () => cwd },
      userQuestions: ask === undefined ? undefined : { ask },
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
    logs,
  }
  return host
}

/**
 * 建一个假 agent。
 * @param {string[] | (() => string[])} names 工具名；传函数可以模拟「此刻还拿不到」
 */
function makeAgent(names) {
  const restrictions = []
  const agent = {
    session: { id: 'sess-1' },
    ctx: {
      effect(fn) {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      tools: {
        definitions() {
          const list = typeof names === 'function' ? names() : names
          return list.map((name) => ({ name }))
        },
        restrict(filter) {
          const deny = Array.isArray(filter?.deny) ? filter.deny : []
          if (deny.includes('_nonexistent_tool')) throw new Error('unknown global tool')
          restrictions.push(filter)
          return () => {}
        },
      },
    },
  }
  return { agent, restrictions }
}

/** 建一个临时记忆文件，返回路径。 */
function makeStore(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-scope-'))
  const file = path.join(dir, 'tool-scope.json')
  if (content !== undefined) fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  return file
}

/** 等一小会儿，让 `void askOnce(...)` 里的异步跑完。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

const REAL_NAMES = ['pwsh', 'read', 'edit', 'schedule_list', 'bookkeeping_add', 'office_convert']

describe('apply（假宿主）', () => {
  it('记忆文件命中时，turn/start 真的挂上限制', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    assert.equal(restrictions.length, 0, '建会话那一刻不该挂（工具表还没就绪）')

    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    assert.equal(restrictions.length, 1, 'turn/start 时必须挂上')
    assert.ok(restrictions[0].deny.includes('schedule_list'))
    assert.ok(restrictions[0].deny.includes('bookkeeping_add'))
    assert.ok(!restrictions[0].deny.includes('pwsh'))
  })

  it('拿不到工具表时退回静态名单，而不是干脆不挂', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent([])

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    assert.equal(restrictions.length, 1)
    assert.ok(restrictions[0].deny.includes('schedule_list'), '静态名单里应该有 schedule_list')
  })

  it('清单里只有不认识的名字时，静态名单照样挂上', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(['pwsh', 'read'])

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    assert.equal(restrictions.length, 1, '动态一个都没命中，也要用静态名单挂上')
    assert.ok(restrictions[0].deny.includes('schedule_list'))
    assert.ok(!restrictions[0].deny.includes('pwsh'))
  })

  it('restrict 拒了完整名单就退到动态那一档，而不是彻底不挂', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    // 模拟「静态名单里混进一个当前环境根本没有的名字」：完整档被拒，只有动态那档能过。
    const tools = agent.ctx.tools
    const original = tools.restrict
    tools.restrict = (filter) => {
      if (filter.deny.includes('bookkeeping_budget')) throw new Error('unknown global tool')
      return original(filter)
    }

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    assert.equal(restrictions.length, 1, '退到第二档也必须挂上，不能一个都不砍')
    assert.ok(!restrictions[0].deny.includes('bookkeeping_budget'))
    assert.ok(restrictions[0].deny.includes('schedule_list'))
  })

  it('新目录会问一次，答完当场挂上并写进记忆文件', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    const asked = []
    const { ctx, listeners } = makeHost({
      ask: async (request) => {
        asked.push(request)
        return { answers: [{ id: 'tool-scope-preset', selected: ['写代码'] }] }
      },
    })
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()

    assert.equal(asked.length, 1, '新目录应该问一次')
    assert.equal(asked[0].questions[0].id, 'tool-scope-preset')
    assert.deepEqual(asked[0].questions[0].options.map((o) => o.label), ['写代码', '写文档', '全开'])
    assert.equal(restrictions.length, 1, '答完当场挂上，不用重启')

    const saved = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    const entry = saved.dirs[CWD]
    assert.equal(entry.preset, 'code')
  })

  it('主人选了「全开」就不挂限制', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    const { ctx, listeners } = makeHost({ ask: async () => ({ answers: [{ id: 'tool-scope-preset', selected: ['全开'] }] }) })
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()

    assert.equal(restrictions.length, 0)

    const saved = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    assert.equal(saved.dirs[CWD].preset, 'all')
  })

  it('宿主没有 userQuestions 服务时不炸，退回全开', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })
    assert.doesNotThrow(() => listeners.get('session/event')(agent.session, { type: 'turn/start' }))
    await settle()
    assert.equal(restrictions.length, 0)
  })

  it('ask 抛错（主人关掉 / 超时）不炸，允许下一轮再问', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    let calls = 0
    const { ctx, listeners } = makeHost({
      ask: async () => {
        calls += 1
        throw new Error('ASK_ABORTED')
      },
    })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    assert.equal(calls, 1)

    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    assert.equal(calls, 2, '失败后应允许再问一次')

    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    assert.equal(calls, 2, '问满 MAX_ASK_ATTEMPTS 次就放弃')
  })

  /**
   * 2026-12-01 线上事故的回归测试。
   *
   * 子代理（subagent）的 agent 被另一个活着的 agent 拥有，宿主直接拒绝人机问答：
   * `UserQuestionError: human interaction is unavailable while the calling agent is
   * owned by another live agent`。旧代码把它当普通失败 → 重试 → `%o` 打整段堆栈，
   * 同一秒能刷出好几条。
   *
   * 断言四件事：① 不抛；② 只问一次（等价于问询次数一次拉满 —— 普通失败会问两次）；
   * ③ 跳过原因只记一行、参数里没有 error 对象；④ 后续轮次静默、且插件没收废
   * （手动换档仍能挂上 restrict）。
   */
  it('子代理弹问被宿主拒绝：不抛、不再重试、只记一行、不打堆栈、后续静默', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    let calls = 0
    const { ctx, listeners, logs, tools } = makeHost({
      ask: async () => {
        calls += 1
        // 宿主真实抛的就是这一句（取自 2026-12-01 的 tool-scope-debug.log）
        const error = new Error(
          'human interaction is unavailable while the calling agent is owned by another live agent; '
          + 'include the unresolved question or decision in the child agent\'s final result',
        )
        error.name = 'UserQuestionError'
        error.code = 'DELEGATED_CALLER'
        throw error
      },
    })
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })

    // 第 1 轮：弹问被拒 —— 不抛，也不再试第二次
    assert.doesNotThrow(() => listeners.get('session/event')(agent.session, { type: 'turn/start' }))
    await settle()
    assert.equal(calls, 1, '认得出「不能弹问」就一次拉满次数；没拉满的话这里会是 2')

    // 只记一行，且参数里绝不能有 error 对象（`%o` 会把它展开成整段堆栈）
    const skipped = logs.filter((entry) => String(entry.msg).includes('跳过弹问'))
    assert.equal(skipped.length, 1, '跳过原因只记一次')
    assert.ok(!skipped[0].args.some((arg) => arg instanceof Error), '不许把 error 对象交给 logger')
    assert.ok(!String(skipped[0].msg).includes('\n'), '原因本身不带换行/堆栈')
    assert.equal(restrictions.length, 0, '弹问失败就按全量工具跑，不挂限制')

    // 第 2、3 轮：静默 —— 不再问，也不重复记
    const logCount = logs.length
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    assert.equal(calls, 1, '第二次进这个 session 不该再问')
    assert.equal(logs.length, logCount, '同样的原因不该每轮重记一遍')

    // 插件没被这一下搞废：会话里手动换档，restrict 照常被调用一次
    const switched = await tools[0].execute({ preset: 'code' }, { agent })
    assert.equal(switched.ok, true)
    assert.equal(restrictions.length, 1, '换档仍能挂上限制（restrict 被调用一次）')
    assert.ok(restrictions[0].deny.includes('schedule_list'))
  })

  it('宿主只给错误码（CALLER_NOT_LIVE / DELEGATED_CALLER）时也认得出不能弹问', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    let calls = 0
    const { ctx, listeners } = makeHost({
      ask: async () => {
        calls += 1
        const error = new Error('human interaction refused')
        error.code = 'CALLER_NOT_LIVE'
        throw error
      },
    })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: true })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()

    assert.equal(calls, 1, '认出错误码就不该再试第二次')
  })

  it('静态规则优先于记忆文件', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'all', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, {
      rules: [{ cwd: CWD, deny: ['schedule_list'] }],
      storePath,
      askOnNewDirectory: false,
    })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    assert.equal(restrictions.length, 1)
    assert.deepEqual(restrictions[0].deny, ['schedule_list'])
  })

  it('askOnNewDirectory 设 false 就永不弹问', async () => {
    const storePath = makeStore('{"version":1,"dirs":{}}')
    let calls = 0
    const { ctx, listeners } = makeHost({ ask: async () => { calls += 1; return { answers: [] } } })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await settle()
    assert.equal(calls, 0)
  })

  it('每轮 turn/start 都重挂一次（限制活不过一轮，不能挂一次就撒手）', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    // 实测 2026-12-01：13:49 挂上的限制，13:56 同一个会话里 schedule_list 又能调了。
    // 所以不能只挂一次，必须每轮补挂；每次挂之前 attachRestriction 会先摘掉旧的，不叠。
    assert.equal(restrictions.length, 3)
    assert.ok(restrictions.every((r) => r.deny.includes('schedule_list')))
  })

  it('非 turn/start 的事件完全不管', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'assistant/message' })
    assert.equal(restrictions.length, 0)
  })

  it('兜底 guard：定过档的会话，该砍的工具在执行前直接按掉', () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners, guards } = makeHost()
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    assert.equal(guards.length, 1, '装插件时就该挂上兜底 guard')

    // 还没定档：一个都不拦。
    assert.equal(guards[0]({ agent, name: 'schedule_list' }), undefined)

    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })

    // 定档后：该砍的按掉，不该砍的放过。
    assert.match(String(guards[0]({ agent, name: 'schedule_list' })), /不开放/)
    assert.equal(guards[0]({ agent, name: 'pwsh' }), undefined)
    // 不是这个会话的调用，一律不管。
    assert.equal(guards[0]({ agent: { session: { id: 'another' } }, name: 'schedule_list' }), undefined)
    // 没有 agent 的调用（比如宿主内部）也不管。
    assert.equal(guards[0]({ name: 'schedule_list' }), undefined)
  })

  it('tool_scope 工具：换档只改本会话，不动工作区默认', async () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const { ctx, listeners, tools } = makeHost()
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    assert.equal(tools.length, 1, '应该注册一个 tool_scope 工具')
    assert.equal(tools[0].name, 'tool_scope')

    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    const before = restrictions.length
    assert.ok(before > 0, '先得按 code 档挂上')

    const res = await tools[0].execute({ preset: 'all' }, { agent })
    assert.equal(res.ok, true)

    // 切成全开之后，下一轮不再挂限制。
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    assert.equal(restrictions.length, before, '切到全开就不该再挂')

    // 但记忆文件里这个目录还是 code —— 工作区默认没动。
    const onDisk = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    assert.equal(onDisk.dirs[CWD].preset, 'code')
  })

  it('tool_scope 工具：档位名写错会明确报错，不静默', async () => {
    const storePath = makeStore({ version: 1, dirs: {} })
    const { ctx, listeners, tools } = makeHost()
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askOnNewDirectory: false })
    listeners.get('agent/created')({ agent, source: 'startup' })

    const res = await tools[0].execute({ preset: '写代码' }, { agent })
    assert.equal(res.ok, false)
    assert.match(String(res.error), /code \/ doc \/ all/)
  })

  it('每个新会话都弹：记忆里记过也要问一遍', async () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const asked = []
    const ask = async (request) => {
      asked.push(request)
      return { answers: [{ id: 'tool-scope-preset', selected: ['写文档'] }] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 1, '记过也要问')
    assert.match(String(asked[0].questions[0].detail), /上次这个目录选的是「写代码」/)
    assert.equal(restrictions.length, 1, '答完当场挂上')
  })

  it('关掉 askEverySession 后，记忆命中的就不再问', async () => {
    const storePath = makeStore({ version: 1, dirs: { [CWD]: { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } } })
    const asked = []
    const ask = async () => {
      asked.push(1)
      return { answers: [] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent, restrictions } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath, askEverySession: false })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 0, '关掉就别问')
    assert.ok(restrictions.length > 0, '直接用记忆里那档')
  })

  it('同一个会话只问一次，第二个回合不再弹', async () => {
    const storePath = makeStore({ version: 1, dirs: {} })
    const asked = []
    const ask = async () => {
      asked.push(1)
      return { answers: [{ id: 'tool-scope-preset', selected: ['全开'] }] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath })
    listeners.get('agent/created')({ agent, source: 'startup' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 1)
  })

  it('旧会话（resume）不弹窗 —— 重启一次不该把所有老会话都弹一遍', async () => {
    const storePath = makeStore({ version: 1, dirs: {} })
    const asked = []
    const ask = async () => {
      asked.push(1)
      return { answers: [{ id: 'tool-scope-preset', selected: ['写代码'] }] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath })
    listeners.get('agent/created')({ agent, source: 'resume' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 0, '旧会话不弹')
  })

  it('压缩后重建（compact）也不弹', async () => {
    const storePath = makeStore({ version: 1, dirs: {} })
    const asked = []
    const ask = async () => {
      asked.push(1)
      return { answers: [] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath })
    listeners.get('agent/created')({ agent, source: 'compact' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 0)
  })

  it('清了上下文（clear）要重新问 —— 模型已经不记得刚才选什么了', async () => {
    const storePath = makeStore({ version: 1, dirs: {} })
    const asked = []
    const ask = async () => {
      asked.push(1)
      return { answers: [{ id: 'tool-scope-preset', selected: ['写代码'] }] }
    }
    const { ctx, listeners } = makeHost({ ask })
    const { agent } = makeAgent(REAL_NAMES)

    apply(ctx, { storePath })
    listeners.get('agent/created')({ agent, source: 'clear' })
    listeners.get('session/event')(agent.session, { type: 'turn/start' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(asked.length, 1)
  })
})
