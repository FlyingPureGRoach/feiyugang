/**
 * 静默失效回归测试 —— 钉住「功能没了，日志里必须有 warn 以上的痕迹」。
 *
 * 2026-12-03 凌晨先红后绿：写这份文件时 1.4.2 的 `lib/` 里有 10 处 catch 只留 debug
 * 或干脆不留，其中 5 处会让某个功能悄悄失效（账本简报没进收件箱、维护日志只留内存、
 * 「上轮没结算」查不出来……）。改完之后 6 条全绿，并接进 `package.json` 的 `test`。
 *
 * 单独跑：
 *   node --test --test-isolation=none tests/silent-failure.test.mjs
 *
 * 为什么不能靠现有那些测试：它们的夹具只覆盖「失败后恢复成功」这一条路，
 * **没有一条断言「恢复也失败时有没有出声」**。全目录原来只有 1 条 warn 级断言
 * （`judge.test.mjs`「打回流程出错」），而 `lib/` 里有 23 个 catch 块。
 * 这就是两个静默失效能连过两版测试的原因。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { apply } from '../lib/index.js'
import { emptyLedger, serializeLedger } from '../lib/ledger.js'
import { observe, stateFor } from '../lib/tracking.js'

/** 建一个临时目录，退出时删掉。 */
function sandbox(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/**
 * 假宿主。这里刻意**能**把每一处外部依赖弄坏 —— 与 `tests/` 里其它夹具的区别就在这里：
 * 它们的 `agent.inject` 永远不抛，所以「宿主拒绝」那条路在测试里从没被走过。
 *
 * @param {object} options - `{ config, cwd, evidencePath, debugPath, injectBehaviour, workingDirectoryBehaviour }`。
 * @returns {object} `{ agent, logs, injected, created, emit, stop, wait }`。
 */
function buildHost(options) {
  const logs = []
  const injected = []
  const handlers = new Map()
  const agent = { session: { id: 'silent-failure-session' } }

  let attempts = 0
  agent.inject = (message) => {
    attempts += 1
    if (typeof options.injectBehaviour === 'function') options.injectBehaviour(message, attempts)
    injected.push(message)
    return true
  }
  agent.steer = (message) => {
    if (typeof options.steerBehaviour === 'function') options.steerBehaviour(message)
    return undefined
  }

  const logger = {
    debug: line => logs.push({ level: 'debug', line }),
    info: line => logs.push({ level: 'info', line }),
    warn: line => logs.push({ level: 'warn', line }),
    error: line => logs.push({ level: 'error', line }),
  }

  const ctx = {
    logger,
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    workingDirectory: {
      get(session) {
        if (typeof options.workingDirectoryBehaviour === 'function') options.workingDirectoryBehaviour(session)
        return options.cwd
      },
    },
  }

  apply(ctx, {
    enabled: true,
    // 干跑模式下 pre-step 一条提醒都不注入（2026-12-05），这里测的正是注入，得开真拦。
    dryRun: false,
    recordEvidence: false,
    ledger: false,
    ledgerFile: 'ledger.json',
    evidencePath: options.evidencePath,
    debugPath: options.debugPath,
    ...options.config,
  })

  return {
    agent,
    logs,
    injected,
    created() {
      handlers.get('agent/created')({ agent })
    },
    emit(event) {
      handlers.get('session/event')(agent.session, event)
    },
    async stop(turn) {
      await handlers.get('agent/turn-stopping')({ agent, turn })
    },
    /** 走一次 `agent/pre-step`，`overrides` 可以换掉 payload 里的 agent。 */
    async preStep(turn, messages = [], overrides = {}) {
      return handlers.get('agent/pre-step')?.(
        {
          agent,
          messages,
          turn,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: {},
          ...overrides,
        },
        () => Promise.resolve({ kind: 'enter', messages }),
      )
    },
    wait(milliseconds = 60) {
      return new Promise(resolve => setTimeout(resolve, milliseconds))
    },
  }
}

/** 日志里 warn / error 级的那几条。 */
function loud(logs) {
  return logs.filter(item => item.level === 'warn' || item.level === 'error')
}

/** 失败时的说明：把实际留下的日志带上，省得下次还得复现一遍。 */
function describe(logs) {
  if (logs.length === 0) return '一条日志都没有'
  return logs.map(item => `${item.level}: ${item.line}`).join(' | ')
}

/** 断言「必须出声」：至少要有一条 warn/error。 */
function assertLoud(logs, what) {
  const loudLogs = loud(logs)
  assert.ok(
    loudLogs.length > 0,
    `${what} 必须留一条 warn 以上的日志，实际只留下 ${describe(logs)}`,
  )
}

/** 造一份能读通的 ledger.json。 */
function writeLedger(dir) {
  const ledger = emptyLedger('静默失效回归')
  ledger.objective = '功能失效必须出声'
  ledger.log = [{
    at: '2026-12-02T00:00:00.000Z',
    kind: 'change',
    what: '改了 src/a.js',
    files: ['src/a.js'],
    verification: 'PASS',
    turn: 1,
  }]
  const path = join(dir, 'ledger.json')
  writeFileSync(path, serializeLedger(ledger), 'utf8')
  mkdirSync(join(dir, 'src'), { recursive: true })
  return path
}

// ---------------------------------------------------------------------------
// 动态：把宿主的某个依赖弄坏，然后问「功能丢了，日志知道吗」
//
// 静态那一层（扫 lib/*.js 的 catch 块、按函数+序号登记豁免）留给
// `_archive_temp/diag-silent/scan.mjs` / `probe.mjs` —— 它需要词法处理才判得准，
// 塞进单元测试只会维护出第二份豁免清单。
// ---------------------------------------------------------------------------

test('pre-step 拿不到会话时必须 warn（提醒全投不出去）', async () => {
  const box = sandbox('turn-gate-silent-inject-')
  try {
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
      config: { ledger: true },
    })
    writeLedger(box.dir)
    host.created()
    host.emit({ type: 'turn/start', data: { turn: 1 } })

    // 2026-12-03：提醒不再走 `agent.inject()`（那条路会撞上宿主正在发布，
    // 延后一次又落在 claim 之后）。改走 pre-step 之后，「投不出去」只剩一种形状：
    // pre-step 里拿不到会话。热更新之后 agent 还没挂上时就是这条。
    const decision = await host.preStep(1, [{ id: 'u1' }], { agent: undefined })

    assert.equal(decision.messages.length, 1, '拿不到会话就只放行原来的消息')
    assertLoud(host.logs, 'pre-step 拿不到会话、提醒投不出去时')
  } finally {
    box.cleanup()
  }
})

test('取不到会话目录时必须 warn', () => {
  const box = sandbox('turn-gate-silent-cwd-')
  try {
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
      config: { ledger: true },
      workingDirectoryBehaviour() {
        throw new Error('service workingDirectory not registered')
      },
    })
    writeLedger(box.dir)
    host.created()
    assertLoud(host.logs, '本会话读不了维护日志时')
  } finally {
    box.cleanup()
  }
})

test('会话事件 payload 变形时必须 warn', () => {
  const box = sandbox('turn-gate-silent-event-')
  try {
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
    })
    host.emit({
      type: 'turn/start',
      data: {
        get turn() {
          throw new TypeError("Cannot read properties of undefined (reading 'turn')")
        },
      },
    })
    assertLoud(host.logs, '一条会话事件被整条丢掉时')
  } finally {
    box.cleanup()
  }
})

test('维护日志写盘失败时必须 warn（这一轮的记录会随退出消失）', async () => {
  const box = sandbox('turn-gate-silent-ledger-')
  try {
    const ledgerPath = writeLedger(box.dir)
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
      config: { ledger: true, recordEvidence: true },
    })
    host.created()
    host.emit({ type: 'turn/start', data: { turn: 1 } })
    host.emit({
      type: 'tool/call',
      data: { callId: 'c1', name: 'edit', arguments: { file_path: join(box.dir, 'src', 'a.js') } },
    })
    // 必须有结果事件，改文件才进 `state.calls` —— 只发 tool/call 是「还没结算的调用」。
    host.emit({
      type: 'tool/result',
      data: { callId: 'c1', message: { isError: false, content: [{ type: 'text', text: 'ok' }] } },
    })
    // 把 ledger.json 换成目录：读兜住了，写会抛 —— 这一轮记录只留在内存里。
    rmSync(ledgerPath, { force: true })
    mkdirSync(ledgerPath, { recursive: true })
    await host.stop(1)
    assertLoud(host.logs, '维护日志写不进去时')
  } finally {
    box.cleanup()
  }
})

test('打「本轮已开始」标记失败时必须 warn（重启后查不出「上轮没结算」）', () => {
  const box = sandbox('turn-gate-silent-inflight-')
  try {
    // inflightDir = dirname(evidencePath)/inflight；用目录占住标记文件路径。
    mkdirSync(join(box.dir, 'inflight', 'silent-failure-session.json'), { recursive: true })
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
    })
    host.emit({ type: 'turn/start', data: { turn: 1 } })
    assertLoud(host.logs, '本轮开始标记写不进去时')
  } finally {
    box.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 可观测性：debug 落盘不带级别，等于「留痕」却 grep 不到
// ---------------------------------------------------------------------------

test('落盘日志每一行都要带级别标记', async () => {
  const box = sandbox('turn-gate-silent-disk-')
  try {
    const debugPath = join(box.dir, 'debug.log')
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath,
      config: { dryRun: false },
      steerBehaviour() {
        throw new Error('steer 通道坏了')
      },
    })
    host.created()
    host.emit({ type: 'turn/start', data: { turn: 1 } })
    host.emit({
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text: '搞定了，文件也改好了。' }] } },
    })
    host.emit({
      type: 'tool/call',
      data: { callId: 'c1', name: 'edit', arguments: { file_path: join(box.dir, 'src', 'a.js') } },
    })
    await host.stop(1)

    const lines = readFileSync(debugPath, 'utf8').split('\n').filter(line => line.trim().length > 0)
    assert.ok(lines.length > 0, '前提：这次收尾至少要往磁盘写几行日志')
    const bare = lines.filter(line => !/\[(debug|info|warn|error)\]/.test(line))
    assert.deepEqual(bare, [], `这些盘上日志没有级别标记，grep warn 永远捞不到：\n${bare.slice(0, 3).join('\n')}`)
  } finally {
    box.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 2026-12-03：日志写满 256KB 就永久闭嘴，而且一声不吭
//
// 真机上 `C:\Users\user\.dsh\turn-gate-debug.log` 涨到 262281 字节（上限 262144），
// 从那之后 `appendDebug` 每次都在第一行 `return` —— 一行写不进去、一句提示没有。
// 「日志里没 warn 就是没事」这句判断当场失效：不是没事，是根本不记。
//
// 现在的规则：超限就把旧文件改名成同一个路径加 `.1`（只留一份，有就覆盖），
// 改名之后当前这一行照样写进新文件；改名失败（被占用等）就退回继续追加原文件 ——
// 宁可文件超一点，也不许丢日志。
// ---------------------------------------------------------------------------

/** `appendDebug` 认定的上限，与 `lib/index.js` 里那个常量保持一致。 */
const DEBUG_LOG_LIMIT = 256 * 1024

/**
 * 造一份「已经超过上限」的旧日志。
 * @returns {string} 正文（纯 ASCII，字节数等于字符数，好算）。
 */
function oversizedLog() {
  return 'x'.repeat(DEBUG_LOG_LIMIT + 10)
}

test('debug 日志写满 256KB 后轮转：旧日志改名成 .1，这一行照样记下', () => {
  const box = sandbox('turn-gate-rotate-')
  try {
    const debugPath = join(box.dir, 'turn-gate-debug.log')
    const oldText = oversizedLog()
    writeFileSync(debugPath, oldText, 'utf8')

    // `apply` 装载时会写一行「已启用」—— 正好就是「触发轮转的那一次调用」。
    buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath,
    })

    const rotated = `${debugPath}.1`
    assert.equal(existsSync(rotated), true, '写满之后旧日志必须改名成 .1，不能原地闭嘴')
    assert.equal(readFileSync(rotated, 'utf8'), oldText, '.1 里要原样留着轮转前那份日志')

    const fresh = readFileSync(debugPath, 'utf8')
    assert.match(fresh, /日志超过 256KB，已轮转到 turn-gate-debug\.log\.1/, '新文件要留一句「发生过轮转」，下次看日志的人才知道')
    assert.match(fresh, /已启用/, '触发轮转的那一次调用不许把自己的日志丢掉')
  } finally {
    box.cleanup()
  }
})

test('轮转只留一份旧日志：已经存在的 .1 直接被覆盖', () => {
  const box = sandbox('turn-gate-rotate-over-')
  try {
    const debugPath = join(box.dir, 'turn-gate-debug.log')
    writeFileSync(`${debugPath}.1`, '上一代轮转留下的内容', 'utf8')
    const oldText = oversizedLog()
    writeFileSync(debugPath, oldText, 'utf8')

    buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath,
    })

    assert.equal(readFileSync(`${debugPath}.1`, 'utf8'), oldText, '只留一份旧日志，上一代要被顶掉')
  } finally {
    box.cleanup()
  }
})

test('改名失败（.1 被占住）时退回继续追加原文件：宁可超一点也不丢日志', () => {
  const box = sandbox('turn-gate-rotate-busy-')
  try {
    const debugPath = join(box.dir, 'turn-gate-debug.log')
    const oldText = oversizedLog()
    writeFileSync(debugPath, oldText, 'utf8')
    // 用目录占住 `.1` 这个名字：改名到已存在的目录上必失败（Windows 上 EPERM）。
    mkdirSync(`${debugPath}.1`, { recursive: true })

    buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath,
    })

    const text = readFileSync(debugPath, 'utf8')
    assert.ok(text.startsWith(oldText), '改名失败时原文件内容不能被截断')
    assert.match(text.slice(oldText.length), /已启用/, '改名失败也要把这一行追加进原文件，不许丢')
  } finally {
    box.cleanup()
  }
})

test('debugPath 留空时默认落在 $DSH_HOME 里，不写死某个用户目录', () => {
  const box = sandbox('turn-gate-home-')
  const saved = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = box.dir
    // 故意传空串：走 `apply` 自己的默认落点。断言它跟着 DSH_HOME 走，
    // 而不是拼出一个写死的 `C:\Users\...\.dsh` —— 后者是换机器就静默断链的老坑。
    buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: '',
    })

    const fallback = join(box.dir, 'turn-gate-debug.log')
    assert.equal(existsSync(fallback), true, 'debugPath 留空时应当落到 $DSH_HOME/turn-gate-debug.log')
    assert.match(readFileSync(fallback, 'utf8'), /已启用/)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    box.cleanup()
  }
})

/**
 * 从引号处跳到该字符串字面量结束之后。
 * @param {string} source - 源码。
 * @param {number} i - 引号字符的下标。
 * @returns {number} 字面量结束后的下标。
 */
function skipLiteral(source, i) {
  const quote = source[i]
  let cursor = i + 1
  while (cursor < source.length) {
    if (source[cursor] === '\\') {
      cursor += 2
      continue
    }
    if (source[cursor] === quote) return cursor + 1
    cursor += 1
  }
  return cursor
}

/**
 * 把源码里每个 `apply(` 调用的括号内文本挑出来（跳过注释与字符串里的同名字面量）。
 * @param {string} source - 源文件文本。
 * @returns {string[]} 每个调用的配置文本。
 */
function applyCallBodies(source) {
  const bodies = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? source.length : end + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = skipLiteral(source, i)
      continue
    }
    const isApply = source.startsWith('apply(', i) && !/[A-Za-z0-9_$.]/.test(source[i - 1] ?? '')
    if (isApply) {
      let depth = 1
      let cursor = i + 'apply('.length
      while (cursor < source.length && depth > 0) {
        const c = source[cursor]
        if (c === '\'' || c === '"' || c === '`') {
          cursor = skipLiteral(source, cursor)
          continue
        }
        if (c === '(') depth += 1
        else if (c === ')') depth -= 1
        cursor += 1
      }
      bodies.push(source.slice(i + 'apply('.length, cursor - 1))
      i = cursor
      continue
    }
    i += 1
  }
  return bodies
}

test('tests 下每个 apply 调用都自带临时 debugPath：跑测试不许碰真机日志', () => {
  const testsDir = dirname(fileURLToPath(import.meta.url))
  const offenders = []
  let seen = 0
  for (const file of readdirSync(testsDir).filter(name => name.endsWith('.mjs'))) {
    const source = readFileSync(join(testsDir, file), 'utf8')
    for (const body of applyCallBodies(source)) {
      seen += 1
      // 配置必须直接写在 apply 调用里 —— 拆到外部变量，这条守卫就看不见了。
      if (!/\bdebugPath\b/.test(body)) {
        offenders.push(`${file}: ${body.replace(/\s+/g, ' ').slice(0, 120)}`)
      } else if (/\bhomedir\s*\(/.test(body)) {
        offenders.push(`${file}: debugPath 不许用 homedir() 拼，跑测试会写进真机日志`)
      }
    }
  }

  // 扫描器自己坏掉时这条守卫会变成「永远为真」，所以先数一下真扫到了几个。
  assert.ok(seen >= 6, `只扫到 ${seen} 个 apply 调用，扫描器可能失效了 —— 这条守卫就变成了废话断言`)
  assert.deepEqual(
    offenders,
    [],
    `这些 apply 调用没给自己传临时 debugPath，一跑测试就往真机 C:\\Users\\<用户>\\.dsh\\turn-gate-debug.log 里灌：\n${offenders.join('\n')}`,
  )
})

test('observe：不认识的事件名要把名字交出来，不能一声不吭（1.4.6 起的约定）', () => {
  const states = new WeakMap()
  const state = stateFor(states, {})
  const settings = { verificationTools: ['pwsh'] }

  assert.equal(
    observe(state, { type: 'tool/call.v2', data: { callId: 'c1', name: 'read', arguments: {} } }, settings),
    'tool/call.v2',
    '宿主把事件名改了，门禁会永久不判定 —— 名字必须交出来给调用方记日志',
  )

  for (const type of ['turn/start', 'tool/call', 'tool/result', 'assistant/message']) {
    assert.equal(
      observe(state, { type, data: { callId: 'c1', name: 'read', arguments: {}, toolCallId: 'c1' } }, settings),
      undefined,
      `认识的四个事件名不该交名字出来：${type}`,
    )
  }

  assert.equal(observe(state, { type: 'user/message', data: {} }, settings), 'user/message')
  assert.equal(observe(state, { data: {} }, settings), '', '事件没名字时退回空串，不要冒出一个 undefined')
})

test('turn/end 这类已知无害的事件不报「不认识」：天天喊狼来了，真出事就没人看', () => {
  const box = sandbox('turn-gate-ignored-event-')
  try {
    const host = buildHost({
      cwd: box.dir,
      evidencePath: join(box.dir, 'evidence.jsonl'),
      debugPath: join(box.dir, 'debug.log'),
    })
    const noisy = () => host.logs
      .map(item => String(item?.line ?? item))
      .filter(line => line.includes('不认识的事件名'))

    // `turn/end` 每轮收尾都会发；门禁用 `agent/turn-stopping`，压根不需要它。
    // `assistant/attempt` 不携带 turn / tool 数据。两个都不该报。
    host.emit({ type: 'turn/end', data: { turn: 1 } })
    host.emit({ type: 'assistant/attempt', data: {} })
    assert.deepEqual(noisy(), [], `已知无害的事件不该报警，实际报了：\n${noisy().join('\n')}`)

    // 但真没见过的名字仍然要报 —— 别把这条防线一起关掉。
    host.emit({ type: 'tool/call.v2', data: { callId: 'c1', name: 'read', arguments: {} } })
    assert.equal(noisy().length, 1, '换成没见过的名字必须照报')
  } finally {
    box.cleanup()
  }
})