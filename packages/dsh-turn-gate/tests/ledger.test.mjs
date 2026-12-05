/**
 * dsh-turn-gate 维护日志（2026-12-02 晚之前叫「项目账本」）的测试。
 *
 * 改造原因：账本原来的「手里这格 / 待办」跟任务树抢同一件事，两边迟早对不上。
 * 现在只记「目标 / 不能碰 / 一条条发生过什么」，规划交回任务树。
 *
 * 本文件只测纯逻辑与链路，不碰主人真实目录 —— 落盘全部走临时目录。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  BRIEF_MAX_REJECTED,
  BRIEF_RECENT,
  LEDGER_NAME,
  LEDGER_VERSION,
  LOG_KEEP,
  appendLog,
  emptyLedger,
  findLedgerPath,
  ledgerPathOf,
  parseLedger,
  renderBrief,
  serializeLedger,
} from '../lib/ledger.js'
import { apply } from '../lib/index.js'

// ── emptyLedger ───────────────────────────────────────────────

test('emptyLedger：只留目标 / 约束 / 日志三样，没有任务格', () => {
  const ledger = emptyLedger('deep_one')

  assert.equal(ledger.version, LEDGER_VERSION)
  assert.equal(ledger.project, 'deep_one')
  assert.equal(ledger.objective, '')
  assert.deepEqual(ledger.constraints, [])
  assert.deepEqual(ledger.log, [])
  // 1.x 的任务卡字段必须彻底消失，否则又会长回「模型给自己排活」。
  assert.equal('current' in ledger, false)
  assert.equal('pending' in ledger, false)
  assert.equal('done' in ledger, false)
  assert.equal('evidence' in ledger, false)
})

test('emptyLedger：项目名缺省时给空串，不抛', () => {
  assert.equal(emptyLedger().project, '')
  assert.equal(emptyLedger(undefined).project, '')
  assert.equal(emptyLedger(42).project, '')
})

// ── parseLedger ───────────────────────────────────────────────

test('parseLedger：坏输入一律返回 null，不抛', () => {
  assert.equal(parseLedger('{ 坏掉了'), null)
  assert.equal(parseLedger(''), null)
  assert.equal(parseLedger('   '), null)
  assert.equal(parseLedger(undefined), null)
  assert.equal(parseLedger(null), null)
  assert.equal(parseLedger(42), null)
  assert.equal(parseLedger('[]'), null)
  assert.equal(parseLedger('"字符串"'), null)
  assert.equal(parseLedger('null'), null)
})

test('parseLedger：字段类型不对时各字段各自兜底', () => {
  const ledger = parseLedger(
    JSON.stringify({ project: 7, objective: null, constraints: '不许', log: '不是数组' }),
  )

  assert.equal(ledger.project, '')
  assert.equal(ledger.objective, '')
  assert.deepEqual(ledger.constraints, [])
  assert.deepEqual(ledger.log, [])
})

test('parseLedger：日志里的非对象条目丢掉，合法的留下', () => {
  const ledger = parseLedger(
    JSON.stringify({
      project: 'p',
      log: [
        { at: 't1', kind: 'change', what: '改了一处' },
        '垃圾',
        42,
        null,
        [],
      ],
    }),
  )

  assert.equal(ledger.log.length, 1)
  assert.equal(ledger.log[0].what, '改了一处')
})

test('parseLedger：版本号缺省补成当前版本', () => {
  const ledger = parseLedger(JSON.stringify({ project: 'p' }))
  assert.equal(ledger.version, LEDGER_VERSION)
})

// ── 从 1.x 账本迁移 ────────────────────────────────────────────

/** 一份 1.2.0 时期的账本。 */
const V1_TEXT = JSON.stringify({
  version: 1,
  project: 'maomao_chat',
  objective: '维护两个角色',
  constraints: ['角色各自独立账号'],
  current: { id: 'task-1', objective: '改甲', acceptance: ['甲能跑'] },
  rejected: [{ what: 'JSON Object 模式', why: '两个角色的输出会串味', at: '2026-11-28' }],
  done: [{ what: '检查消息路由', evidence: 'pytest → 12 passed', at: '2026-11-29' }],
  pending: ['分析回复长度控制', '验证角色表达差异'],
  evidence: [{ at: '2026-12-02T13:00:00Z', what: '动了 router.ts', changed: 'router.ts' }],
})

test('迁移：1.x 的 evidence 变成 kind=change 的日志', () => {
  const ledger = parseLedger(V1_TEXT)
  const entry = ledger.log.find(item => item.what === '动了 router.ts')

  assert.ok(entry !== undefined)
  assert.equal(entry.kind, 'change')
  assert.equal(entry.at, '2026-12-02T13:00:00Z')
})

test('迁移：1.x 的 rejected 变成 kind=reject，理由一起带过来', () => {
  const ledger = parseLedger(V1_TEXT)
  const entry = ledger.log.find(item => item.kind === 'reject')

  assert.ok(entry !== undefined)
  assert.equal(entry.what, 'JSON Object 模式')
  assert.equal(entry.why, '两个角色的输出会串味')
  assert.equal(entry.at, '2026-11-28')
})

test('迁移：1.x 的 done 变成 kind=done，证据进 verification', () => {
  const ledger = parseLedger(V1_TEXT)
  const entry = ledger.log.find(item => item.kind === 'done')

  assert.ok(entry !== undefined)
  assert.equal(entry.what, '检查消息路由')
  assert.equal(entry.verification, 'pytest → 12 passed')
})

test('迁移：1.x 的 current 留一条记录，别把当时在干什么抹掉', () => {
  const ledger = parseLedger(V1_TEXT)

  assert.ok(ledger.log.some(item => item.what.includes('改甲')))
})

test('迁移：1.x 的 pending 直接丢掉 —— 待办归任务树', () => {
  const ledger = parseLedger(V1_TEXT)

  assert.equal(ledger.log.some(item => item.what.includes('分析回复长度控制')), false)
  assert.equal('pending' in ledger, false)
})

test('迁移：1.x 的目标和约束原样带过来', () => {
  const ledger = parseLedger(V1_TEXT)

  assert.equal(ledger.objective, '维护两个角色')
  assert.deepEqual(ledger.constraints, ['角色各自独立账号'])
  assert.equal(ledger.version, LEDGER_VERSION)
})

test('迁移：一份空壳 1.x 账本也能读，不抛', () => {
  const ledger = parseLedger(JSON.stringify({ project: 'p' }))

  assert.deepEqual(ledger.log, [])
  assert.equal(ledger.objective, '')
})

test('迁移：evidence 里的 `changed` 文件名不许丢', () => {
  const ledger = parseLedger(V1_TEXT)
  const entry = ledger.log.find(item => item.what === '动了 router.ts')

  assert.deepEqual(entry.files, ['router.ts'])
})

test('迁移：手里有 log 数组的老文件，evidence 也不能被顶掉', () => {
  const ledger = parseLedger(
    JSON.stringify({
      version: 1,
      project: 'p',
      log: [],
      evidence: [{ at: '2026-12-02T13:00:00Z', what: '动了 router.ts' }],
    }),
  )

  assert.equal(ledger.log.length, 1)
  assert.equal(ledger.log[0].what, '动了 router.ts')
})

test('迁移：1.x 文件里已经写好的 log 与迁移结果都在', () => {
  const ledger = parseLedger(
    JSON.stringify({
      version: 1,
      project: 'p',
      log: [{ at: '2026-12-02T10:00:00Z', kind: 'change', what: '新格式的一条' }],
      evidence: [{ at: '2026-12-02T13:00:00Z', what: '老格式的一条' }],
    }),
  )

  const whats = ledger.log.map(item => item.what)
  assert.ok(whats.includes('新格式的一条'))
  assert.ok(whats.includes('老格式的一条'))
})

test('迁移：current 的验收标准塞进 why，标成 decision 而不是变更', () => {
  const ledger = parseLedger(V1_TEXT)
  const entry = ledger.log.find(item => item.what.includes('改甲'))

  assert.equal(entry.kind, 'decision')
  assert.ok(entry.why.includes('甲能跑'))
})

test('迁移：只写了文件没写 what 的老证据，用文件兜一句', () => {
  const ledger = parseLedger(
    JSON.stringify({ version: 1, evidence: [{ at: '2026-12-02T13:00:00Z', changed: 'router.ts' }] }),
  )

  assert.equal(ledger.log.length, 1)
  assert.equal(ledger.log[0].what, '改了 router.ts')
})

// ── serializeLedger ───────────────────────────────────────────

test('serializeLedger：写出来是两空格缩进的 json，读回一模一样', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '做个东西'
  ledger.constraints = ['不许换依赖']
  ledger.log = [
    { at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了甲', files: ['a.md'] },
  ]

  const text = serializeLedger(ledger)
  assert.ok(text.startsWith('{'))
  assert.ok(text.includes('\n  "project"'))

  const round = parseLedger(text)
  assert.deepEqual(round.log, ledger.log)
  assert.equal(round.objective, '做个东西')
})

// ── appendLog ─────────────────────────────────────────────────

test('appendLog：追加到最后，返回新对象，不改原来那份', () => {
  const before = emptyLedger('p')
  const after = appendLog(before, { kind: 'change', what: '改了甲' })

  assert.equal(before.log.length, 0)
  assert.equal(after.log.length, 1)
  assert.equal(after.log[0].what, '改了甲')
  assert.notEqual(after, before)
})

test('appendLog：没写 what 的不收 —— 日志里每条都得说清发生了什么', () => {
  const ledger = emptyLedger('p')

  assert.equal(appendLog(ledger, { kind: 'change' }).log.length, 0)
  assert.equal(appendLog(ledger, { kind: 'change', what: '   ' }).log.length, 0)
  assert.equal(appendLog(ledger, null).log.length, 0)
  assert.equal(appendLog(ledger, '字符串').log.length, 0)
})

test('appendLog：不认识的 kind 归成 change，不丢这条', () => {
  const after = appendLog(emptyLedger('p'), { kind: '随便写的', what: '改了甲' })

  assert.equal(after.log[0].kind, 'change')
})

test('appendLog：没给时间就补上当前时间', () => {
  const after = appendLog(emptyLedger('p'), { kind: 'change', what: '改了甲' })

  assert.equal(typeof after.log[0].at, 'string')
  assert.ok(after.log[0].at.length > 0)
  // 能过 Date 解析才算真时间，不是随手糊的字符串。
  assert.equal(Number.isNaN(Date.parse(after.log[0].at)), false)
})

test('appendLog：只留认识的字段，脏字段进不去', () => {
  const after = appendLog(emptyLedger('p'), {
    kind: 'change',
    what: '改了甲',
    why: '主人要的',
    files: ['a.md', 42, 'b.md'],
    verification: 'PASS',
    turn: 12,
    __proto__: { hacked: true },
    乱塞: '别进来',
  })

  const entry = after.log[0]
  assert.equal(entry.why, '主人要的')
  assert.deepEqual(entry.files, ['a.md', 'b.md'])
  assert.equal(entry.verification, 'PASS')
  assert.equal(entry.turn, 12)
  assert.equal('乱塞' in entry, false)
})

test('appendLog：只留最近 LOG_KEEP 条，老的滚出去', () => {
  let ledger = emptyLedger('p')
  for (let i = 0; i < LOG_KEEP + 5; i++) {
    ledger = appendLog(ledger, { kind: 'change', what: `第${i}条` })
  }

  assert.equal(ledger.log.length, LOG_KEEP)
  assert.equal(ledger.log[0].what, '第5条')
  assert.equal(ledger.log[LOG_KEEP - 1].what, `第${LOG_KEEP + 4}条`)
})

// ── renderBrief ───────────────────────────────────────────────

test('renderBrief：空账本返回空串，别占系统提示', () => {
  assert.equal(renderBrief(emptyLedger('p')), '')
  assert.equal(renderBrief(null), '')
  assert.equal(renderBrief(undefined), '')
})

test('renderBrief：给目标、不能碰的东西和最近发生了什么', () => {
  const ledger = emptyLedger('deep_one')
  ledger.objective = '维护飞鱼港'
  ledger.constraints = ['只移动不删除', '不动 nodeLinker']
  ledger.log = [
    { at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了 ledger.js' },
    { at: '2026-12-02T11:00:00Z', kind: 'decision', what: '账本改成维护日志', why: '主人要流水不要任务卡' },
  ]

  const brief = renderBrief(ledger)
  assert.ok(brief.includes('维护飞鱼港'))
  assert.ok(brief.includes('只移动不删除'))
  assert.ok(brief.includes('改了 ledger.js'))
  assert.ok(brief.includes('账本改成维护日志'))
  assert.ok(brief.includes('主人要流水'))
  assert.ok(brief.includes('12-02'))
})

test('renderBrief：最近只列 BRIEF_RECENT 条，不是整本日志', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '做东西'
  ledger.log = Array.from({ length: BRIEF_RECENT + 4 }, (_, i) => ({
    at: '2026-12-02T10:00:00Z',
    kind: 'change',
    what: `第${i}条`,
  }))

  const brief = renderBrief(ledger)
  assert.equal(brief.includes('第0条'), false)
  assert.ok(brief.includes(`第${BRIEF_RECENT + 3}条`))
})

test('renderBrief：否决记录单列一份，不占「最近」的名额', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '做东西'
  ledger.log = [
    { at: '2026-12-02T09:00:00Z', kind: 'reject', what: '换更大的模型', why: '延迟翻倍' },
    { at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了甲' },
  ]

  const brief = renderBrief(ledger)
  assert.ok(brief.includes('换更大的模型'))
  assert.ok(brief.includes('改了甲'))
  // 同一句不该在「最近」里再出现一次。
  assert.equal(brief.split('换更大的模型').length - 1, 1)
})

test('renderBrief：否决记录也只列最近 BRIEF_MAX_REJECTED 条', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '做东西'
  ledger.log = Array.from({ length: BRIEF_MAX_REJECTED + 3 }, (_, i) => ({
    at: '2026-12-02T10:00:00Z',
    kind: 'reject',
    what: `坏主意${i}`,
  }))

  const brief = renderBrief(ledger)
  assert.equal(brief.includes('坏主意0'), false)
  assert.ok(brief.includes(`坏主意${BRIEF_MAX_REJECTED + 2}`))
})

test('renderBrief：理由太长就截断，别让一条挤爆一屏', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '做东西'
  ledger.log = [{
    at: '2026-12-02T10:00:00Z',
    kind: 'decision',
    what: '选了这个方案',
    why: '理'.repeat(200),
  }]

  const brief = renderBrief(ledger)
  assert.ok(brief.length < 400)
})

test('renderBrief：what 太长也截 —— 脏数据进门时就该挡住', () => {
  const ledger = parseLedger(
    JSON.stringify({
      project: 'p',
      log: [{ at: '2026-12-02T10:00:00Z', kind: 'change', what: '改'.repeat(500) }],
    }),
  )

  const brief = renderBrief(ledger)
  assert.ok(brief.length < 220, `简报 ${brief.length} 字符，太长了`)
})

test('renderBrief：目标太长截到一行，别每轮塞一屏', () => {
  const ledger = emptyLedger('p')
  ledger.objective = '目'.repeat(1000)

  const brief = renderBrief(ledger)
  assert.ok(brief.length < 200, `简报 ${brief.length} 字符，太长了`)
})

test('renderBrief：否决记录带上原因，同名的只留一条', () => {
  const ledger = emptyLedger('p')
  ledger.log = [
    { at: '2026-12-02T09:00:00Z', kind: 'reject', what: '换更大模型', why: '延迟翻倍' },
    { at: '2026-12-02T10:00:00Z', kind: 'reject', what: '换更大模型', why: '延迟翻倍' },
    { at: '2026-12-02T11:00:00Z', kind: 'reject', what: '改协议', why: '对方不支持' },
  ]

  const brief = renderBrief(ledger)
  assert.ok(brief.includes('换更大模型（延迟翻倍）'), '原因不能丢 —— 不然下一个人还会再试')
  assert.ok(brief.includes('改协议（对方不支持）'))
  assert.equal(brief.split('换更大模型').length - 1, 1, '同名否决只能出现一次')
})

// ── 路径 ──────────────────────────────────────────────────────

test('ledgerPathOf：目录拼上文件名，两个方向的分隔符都认', () => {
  assert.equal(ledgerPathOf('E:\\a\\b'), `E:\\a\\b\\${LEDGER_NAME}`)
  assert.equal(ledgerPathOf('E:/a/b/'), `E:/a/b/${LEDGER_NAME}`)
  assert.equal(ledgerPathOf('E:\\a\\b', '自己的.json'), 'E:\\a\\b\\自己的.json')
})

test('findLedgerPath：从深层目录往上找最近的一份', () => {
  const root = 'E:\\proj'
  const existing = new Set([ledgerPathOf(root)])
  const seen = []

  const found = findLedgerPath(`${root}\\src\\lib`, dir => {
    seen.push(dir)
    return existing.has(ledgerPathOf(dir)) ? '{"project":"p"}' : null
  })

  assert.equal(found, root)
  assert.deepEqual(seen, ['E:\\proj\\src\\lib', 'E:\\proj\\src', 'E:\\proj'])
})

test('findLedgerPath：子项目自己有就用子项目的', () => {
  const existing = new Set([ledgerPathOf('E:\\proj'), ledgerPathOf('E:\\proj\\src')])

  const found = findLedgerPath('E:\\proj\\src\\lib', dir =>
    existing.has(ledgerPathOf(dir)) ? '{}' : null,
  )

  assert.equal(found, 'E:\\proj\\src')
})

test('findLedgerPath：一路找不到返回 null，不抛', () => {
  assert.equal(findLedgerPath('E:\\什么都没有\\子目录', () => null), null)
  assert.equal(findLedgerPath('', () => null), null)
  assert.equal(findLedgerPath(null, () => null), null)
})

test('findLedgerPath：读函数抛错当作这一层没有，继续往上', () => {
  const found = findLedgerPath('E:\\proj\\src', dir => {
    if (dir === 'E:\\proj\\src') throw new Error('读不了')
    return dir === 'E:\\proj' ? '{}' : null
  })

  assert.equal(found, 'E:\\proj')
})

test('ledgerPathOf：盘符根要补反斜杠，别拼出个相对路径', () => {
  assert.equal(ledgerPathOf('E:'), `E:\\${LEDGER_NAME}`)
})

test('findLedgerPath：起点在盘符根时不会探出个 `E` 目录', () => {
  const seen = []
  const found = findLedgerPath('E:\\', dir => {
    seen.push(dir)
    return null
  })

  assert.equal(found, null)
  assert.deepEqual(seen, ['E:'])
})

test('findLedgerPath：正反斜杠混着写也一层层往上，不会逐字符削目录名', () => {
  const seen = []
  const found = findLedgerPath('E:/proj\\src', dir => {
    seen.push(dir)
    return null
  })

  assert.equal(found, null)
  assert.deepEqual(seen, ['E:\\proj\\src', 'E:\\proj', 'E:'])
})

// ─────────────────────────────────────────────────────────────
// index.js：维护日志从读到写整条链路（假宿主 + 临时项目目录）
// ─────────────────────────────────────────────────────────────

/** 建一个临时目录，跑完删掉。 */
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'turn-gate-ledger-'))
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败无所谓，临时目录系统会收。
    }
  })
  return dir
}

/**
 * 造一个能跑维护日志链路的假宿主。
 *
 * 比 `judge.test.mjs` 的 harness 多两样：`ctx.workingDirectory.get` 返回固定目录、
 * `agent.inject` 把消息收进 `injected`。`recordEvidence` 一律关掉，免得往主人真实的
 * `turn-gate.jsonl` 里灌假记录。
 * @param {object} config - 插件配置。
 * @param {string} cwd - 会话目录。
 * @returns {object} 测试夹具。
 */
function createLedgerHarness(config, cwd) {
  // 证据与 inflight 标记必须落在这个用例自己的临时目录里。
  // 用默认落点会写到真实 `~/.dsh`：测试不只污染真机，还会把真机留下的
  // 「上一轮没结算」标记读走删掉 —— 真机下次重启就不报警了，是静默失效的另一种形状。
  const evidenceDir = mkdtempSync(join(tmpdir(), 'turn-gate-ev-'))
  const evidencePath = join(evidenceDir, 'evidence.jsonl')
  // 落盘日志也落在这个临时目录：不传就会被算成真机 `~/.dsh/turn-gate-debug.log`。
  const debugPath = join(evidenceDir, 'debug.log')
  const handlers = new Map()
  const injected = []
  const steers = []
  const logs = []
  const session = { id: 'session-ledger' }
  const agent = {
    session,
    steer(message) {
      steers.push(message)
    },
    inject(message) {
      injected.push(message)
    },
  }
  const ctx = {
    // 2026-12-02 深：原来四个方法都是空函数，日志全扔。结果「读账本时读了个不存在的字段、
    // 每次都抛 TypeError」这种必现错误被测试完全盖住，127 条全绿也照样上线（第三方审查 P0）。
    logger: {
      debug: line => logs.push({ level: 'debug', line }),
      info: line => logs.push({ level: 'info', line }),
      warn: line => logs.push({ level: 'warn', line }),
    },
    on(type, handler) {
      handlers.set(type, handler)
    },
    workingDirectory: {
      get() {
        return cwd
      },
    },
  }

  // 2026-12-05：这里的用例测的是「提醒怎么进 pre-step」，不是干跑行为。
  // `dryRun: true` 现在一条提醒都不注入（见 lib/index.js），所以必须开真拦。
  apply(ctx, { recordEvidence: false, dryRun: false, evidencePath, debugPath, ...config })
  handlers.get('agent/created')?.({ agent, source: 'startup' })

  return {
    injected,
    steers,
    logs,
    session,
    agent,
    emit: event => handlers.get('session/event')?.(session, event),
    stop: turn =>
      handlers.get('agent/turn-stopping')?.({ agent, turn, signal: new AbortController().signal }),
    /**
     * 走一次 `agent/pre-step`，返回这一步入场的消息。
     *
     * 2026-12-03 凌晨起，账本简报 / 证据过期 / 上轮未结算这三类提醒都从这里并进
     * admitted messages，不再走 `agent.inject()` —— inject 会撞上宿主正在发布，
     * 延后一次又落在 claim 之后。
     * @param {number} turn - 轮次号。
     * @param {object[]} [messages] - 领到的消息批次，默认空。
     * @returns {Promise<{ kind: string, messages: object[] }>} 决策。
     */
    preStep: (turn, messages = []) =>
      handlers.get('agent/pre-step')?.(
        {
          agent,
          messages,
          turn,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: {},
        },
        () => Promise.resolve({ kind: 'enter', messages }),
      ),
  }
}

test('链路：账本简报在 pre-step 里进本步消息，不靠 inject（inject 会撞上宿主发布）', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({
    project: 'p',
    objective: '把甲改好',
    log: [{ at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了丙' }],
  }), 'utf8')

  const harness = createLedgerHarness({}, `${root}\\src`)
  // 真机上 inject 会被宿主拒（`session append cannot reenter while another append
  // is being published`）。改走 pre-step 之后，这个坑不该再被踩到 —— 让它一碰就炸，
  // 测试就能证明「简报的到达路径已经跟 inject 无关了」。
  harness.agent.inject = () => {
    throw new Error('session append cannot reenter while another append is being published')
  }

  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const claimed = [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '开工' }] }]
  const decision = await harness.preStep(1, claimed)

  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2, '简报要并进本步消息')
  assert.equal(decision.messages[0].source.kind, 'turn-gate-ledger')
  assert.equal(decision.messages[1], claimed[0], '原来领到的消息不能丢、顺序不变')
  assert.equal(harness.injected.length, 0, '一个字节都不该走 inject')
})

test('链路：同一轮的第二个 step 不重复注入简报', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '把甲改好' }), 'utf8')

  const harness = createLedgerHarness({}, `${root}\\src`)
  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const first = await harness.preStep(1, [])
  assert.equal(first.messages.length, 1)
  assert.equal(first.messages[0].source.kind, 'turn-gate-ledger')

  // 一轮里工具调用后会再走一次 pre-step，这次不该再塞一遍。
  const second = await harness.preStep(1, [{ id: 't1' }])
  assert.equal(second.messages.length, 1)
  assert.equal(second.messages[0].id, 't1')
})

test('链路：有日志时 turn/start 排队简报', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({
    project: 'p',
    objective: '把甲改好',
    constraints: ['不许碰乙'],
    log: [{ at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了丙' }],
  }), 'utf8')

  const harness = createLedgerHarness({}, `${root}\\src`)
  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const decision = await harness.preStep(1, [])
  assert.equal(decision.messages.length, 1)
  const text = decision.messages[0].content[0].text
  assert.ok(text.includes('把甲改好'))
  assert.ok(text.includes('不许碰乙'))
  assert.ok(text.includes('改了丙'))
  assert.equal(decision.messages[0].source.kind, 'turn-gate-ledger')
})

test('链路：ledger=false 时一个字节都不注入', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '把甲改好' }), 'utf8')

  const harness = createLedgerHarness({ ledger: false }, `${root}\\src`)
  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const decision = await harness.preStep(1, [])
  assert.equal(decision.messages.length, 0)
  assert.equal(harness.injected.length, 0)
})

test('链路：目录里没日志就安静地不注入', async () => {
  const root = tempDir()

  const harness = createLedgerHarness({}, `${root}\\empty`)
  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const decision = await harness.preStep(1, [])
  assert.equal(decision.messages.length, 0)
})

test('链路：日志坏了（不是合法 json）也不注入、不抛', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), '{ 这不是 json', 'utf8')

  const harness = createLedgerHarness({}, root)
  harness.emit({ type: 'turn/start', data: { turn: 1 } })

  const decision = await harness.preStep(1, [])
  assert.equal(decision.messages.length, 0)
})

test('链路：收尾时把改过的文件记进维护日志', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({
    project: 'p',
    objective: '把甲改好',
  }), 'utf8')

  // `recordEvidence` 在别处一律关掉（免得往主人真实的 turn-gate.jsonl 灌假记录），
  // 但写盘那两条必须开着 —— 维护日志与证据记录共用同一个收尾钩子。证据文件同样
  // 指到临时目录，一个字节都不许落到主人目录里。
  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )
  harness.emit({ type: 'turn/start', data: { turn: 1 } })
  harness.emit({
    type: 'tool/call',
    data: { name: 'edit', callId: 'call-1', arguments: { file_path: join(root, 'a.md') } },
  })
  harness.emit({ type: 'tool/result', data: { message: { toolCallId: 'call-1' } } })
  await harness.stop(1)

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 1)
  assert.equal(onDisk.log[0].kind, 'change')
  // 项目根下的文件缩成相对路径，读日志时不用对齐盘符。
  assert.deepEqual(onDisk.log[0].files, ['a.md'])
  assert.ok(onDisk.log[0].what.includes('a.md'))
  // 目标不能因为记了一条日志就被抹掉。
  assert.equal(onDisk.objective, '把甲改好')
})

test('链路：这一轮没改文件，就不往日志里写空条目', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '把甲改好' }), 'utf8')

  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )
  harness.emit({ type: 'turn/start', data: { turn: 1 } })
  await harness.stop(1)

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 0)
})

test('链路：接管会话时那条 info 真能打出来，不许被 catch 吞掉', () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({
    project: 'p',
    objective: '把甲改好',
    log: [{ at: '2026-12-02T10:00:00Z', kind: 'change', what: '改了丙' }],
  }), 'utf8')

  const harness = createLedgerHarness({}, root)
  const infos = harness.logs.filter(item => item.level === 'info').map(item => item.line)
  const brief = infos.filter(line => line.includes('读到项目维护日志'))

  assert.equal(brief.length, 1, `读日志这条 info 必须真打出来，实际 ${infos.length} 条 info`)
  assert.ok(brief[0].includes('已有 1 条记录'))
  assert.equal(
    harness.logs.some(item => item.line.includes('TypeError')),
    false,
    '接管会话时不该有异常被吞',
  )
})

test('链路：两个会话同时记同一份日志，谁也抹不掉谁', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '一起改' }), 'utf8')

  const a = createLedgerHarness({ recordEvidence: true, evidencePath: join(root, 'a.jsonl') }, root)
  const b = createLedgerHarness({ recordEvidence: true, evidencePath: join(root, 'b.jsonl') }, root)

  const change = (harness, file, turn) => {
    harness.emit({ type: 'turn/start', data: { turn } })
    harness.emit({
      type: 'tool/call',
      data: { name: 'edit', callId: `c-${turn}-${file}`, arguments: { file_path: file } },
    })
    harness.emit({ type: 'tool/result', data: { message: { toolCallId: `c-${turn}-${file}` } } })
    return harness.stop(turn)
  }

  await change(a, join(root, 'a.md'), 1)
  await change(b, join(root, 'b.md'), 1)

  const afterBoth = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(afterBoth.log.length, 2, 'B 写盘时不能把 A 那条覆盖掉')

  // A 的内存里还是「一条都没有」那一刻的快照，第二轮回写同样不能抹掉 B 的记录。
  await change(a, join(root, 'c.md'), 2)

  const afterAgain = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  const files = afterAgain.log.flatMap(entry => entry.files ?? [])
  assert.deepEqual(files, ['a.md', 'b.md', 'c.md'])
})

test('链路：临时脚本、依赖目录、系统临时文件都不进维护日志', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '别灌水' }), 'utf8')
  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )

  harness.emit({ type: 'turn/start', data: { turn: 1 } })
  // 噪声判据是「项目根外 + 四类目录」：临时脚本、依赖、.git 都在根内靠名单挡，
  // 系统临时目录里的文件靠「跑出项目根」挡。
  const files = [
    join(root, 'src', 'a.js'),
    join(root, '_archive_temp', 'probe.mjs'),
    join(root, 'node_modules', '@local', 'port-common', 'index.js'),
    'C:\\Users\\user\\AppData\\Local\\Temp\\handoff-x.md',
    join(root, '.git', 'config'),
  ]
  files.forEach((file, index) => {
    harness.emit({
      type: 'tool/call',
      data: { name: 'edit', callId: `c${index}`, arguments: { file_path: file } },
    })
    harness.emit({ type: 'tool/result', data: { message: { toolCallId: `c${index}` } } })
  })
  await harness.stop(1)

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 1)
  assert.deepEqual(onDisk.log[0].files, ['src\\a.js'])
})

test('链路：一轮只动了噪声文件，一条都不写', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '别灌水' }), 'utf8')
  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )

  harness.emit({ type: 'turn/start', data: { turn: 1 } })
  harness.emit({
    type: 'tool/call',
    data: { name: 'edit', callId: 'c1', arguments: { file_path: join(root, '_archive_temp', 'x.mjs') } },
  })
  harness.emit({ type: 'tool/result', data: { message: { toolCallId: 'c1' } } })
  await harness.stop(1)

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 0)
})

test('链路：连着几轮改文件并成一条，不是一个文件一条', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({ project: 'p', objective: '连着改' }), 'utf8')
  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )

  for (const turn of [1, 2, 3]) {
    harness.emit({ type: 'turn/start', data: { turn } })
    harness.emit({
      type: 'tool/call',
      data: { name: 'edit', callId: `t${turn}`, arguments: { file_path: join(root, `f${turn}.js`) } },
    })
    harness.emit({ type: 'tool/result', data: { message: { toolCallId: `t${turn}` } } })
    await harness.stop(turn)
  }

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 1, '三轮本来是一件事，排成三条就成流水账了')
  assert.deepEqual(onDisk.log[0].files, ['f1.js', 'f2.js', 'f3.js'])
  assert.equal(onDisk.log[0].turn, 3, '合并后的轮次记最后一轮，别停在第一轮')
})

test('链路：主人手写过原因的那条，不会被自动记录吞掉', async () => {
  const root = tempDir()
  writeFileSync(ledgerPathOf(root), JSON.stringify({
    project: 'p',
    objective: '别吞手写记录',
    log: [
      { at: '2026-12-03T00:00:00.000Z', kind: 'change', what: '手写的一条', why: '因为要改甲', turn: 1 },
    ],
  }), 'utf8')
  const harness = createLedgerHarness(
    { recordEvidence: true, evidencePath: join(root, 'evidence.jsonl') },
    root,
  )

  harness.emit({ type: 'turn/start', data: { turn: 2 } })
  harness.emit({
    type: 'tool/call',
    data: { name: 'edit', callId: 'c1', arguments: { file_path: join(root, 'a.js') } },
  })
  harness.emit({ type: 'tool/result', data: { message: { toolCallId: 'c1' } } })
  await harness.stop(2)

  const onDisk = parseLedger(readFileSync(ledgerPathOf(root), 'utf8'))
  assert.equal(onDisk.log.length, 2)
  assert.equal(onDisk.log[0].why, '因为要改甲', '手写那条必须原样留着')
  assert.deepEqual(onDisk.log[1].files, ['a.js'])
})

test('干跑时一条提醒都不注入：pre-step 返回的消息里没有 turn-gate 的东西', async () => {
  const root = tempDir()
  try {
    // 有账本、会排队简报 —— 但干跑时这条简报不该进上下文。
    writeFileSync(
      join(root, 'ledger.json'),
      JSON.stringify({ version: 1, project: 'demo', objective: '把甲改好', constraints: [], log: [] }),
      'utf8',
    )
    const harness = createLedgerHarness(
      { recordEvidence: false, ledger: true, dryRun: true },
      root,
    )

    harness.emit({ type: 'turn/start', data: { turn: 1 } })
    const decision = await harness.preStep(1, [{ id: 'u1' }])

    assert.equal(decision.kind, 'enter', '干跑不影响这一轮正常进入')
    assert.deepEqual(decision.messages, [{ id: 'u1' }], '干跑不该往这一步塞任何提醒')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
