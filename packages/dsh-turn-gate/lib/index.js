/**
 * dsh-turn-gate —— 宿主半（胶水层）。
 *
 * 干什么：在 `agent/turn-stopping`（轮次要关、模型不再欠回应）时回头看这个回合
 * 的最后一条可见输出。如果它嘴上说「完成 / 搞定 / 修好了」，而这个回合压根没跑
 * 过任何命令类工具，就 `agent.steer()` 一个短提示把它打回去 —— 轮次因此不关，
 * 模型得再走一步，要么补上验证，要么改口。
 *
 * 两个刻意的取舍：
 *
 * 1. **默认 `dryRun: true`。** 判定是启发式的，误杀代价是模型白跑一步、上下文
 *    多一段噪声。先干跑几轮，看清它想拦哪些回合，再开 `dryRun: false`。
 *
 * 2. **零裸包名依赖。** 本插件以 `link:` 挂在 profile 下，Node 按真实路径解析模块，
 *    从 `dsh_plugins/dsh-turn-gate/lib` 往上碰不到 profile 的 `node_modules`，所以
 *    `@deepseek-ai/dsh-llm` 那类 import 会在加载期就 ERR_MODULE_NOT_FOUND。
 *    这里只用 `node:crypto` 与同目录 `./judge.js`；`createUserMessage` 的等价物
 *    自己拼（结构见 {@link createSteerMessage}，字段依据 dsh-llm/src/message.ts
 *    的 message.ts:246-250 / brand.ts 里 `brandString` 为恒等函数）。
 *
 * 状态怎么来：订阅 `session/event`（每次 append 都会同步 emit）增量记账，不重扫
 * session 日志 —— `Session.eventAt` / `snapshotEvents` / `ownEvents` 均已
 * @deprecated「new calls are prohibited」。官方 dsh-workspace-changes/src/index.ts
 * 用的是同一套写法（session/event 记账 + agent/turn-stopping 消费，键取 Session 对象）。
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { performance } from 'node:perf_hooks'

import {
  boundContextSummary,
  buildEvidenceRecord,
  collectChangedFiles,
  collectCheckedTargets,
  verifiedSameTarget,
  decide,
  isCodeFile,
  isVerificationCall,
  looksLikeClaim,
  normalizeConfig,
  renderNudge,
  summarizeVerifications,
  verificationKey,
} from './judge.js'

import { CONFIG_FILE_NAME, loadConfig } from './doc-placement-config.js'
import { checkTurnDocs } from './doc-placement-hook.js'
import { measureDocs, renderDocLengthNotice } from './doc-length.js'
import { checkVersionDuty, renderDutyNotice, touchedPackages } from './duty-check.js'
import { carryFrom, fingerprintFiles } from './fingerprint.js'
import { appendWorkspaceBriefRecord, renderWorkspaceBrief, workspaceBriefDigest } from './workspace-brief.js'

import {
  appendLog,
  findLedgerPath,
  ledgerPathOf,
  parseLedger,
  renderBrief,
  serializeLedger,
} from './ledger.js'

import { observe, resolveSessionId, stateFor } from './tracking.js'
import {
  appendEvidence,
  clearInflight,
  markInflight,
  peekInflight,
  rememberEvidence,
  rememberLedger,
} from './records.js'
import {
  createNoticeMessage,
  createSteerMessage,
  makeLogger,
  preview,
  queueLedgerBrief,
  queueStaleNotice,
  safeJson,
} from './diagnostics.js'

/** 插件名，同时是 cordis.patch.yml 里 `id` 的依据。 */
export const name = 'turn-gate'

/**
 * 声明式依赖：`workingDirectory`。
 *
 * 只用来在 `agent/created` 时把会话目录算出来，好从这里一路向上找项目账本。
 * 找不到账本时它退化成只做打回，不影响任何别的功能。
 */
export const inject = ['workingDirectory']

/**
 * 配置校验器（standard-schema 形状）。
 *
 * cordis 的 `resolveConfig`（cordis/src/fiber.ts:50-62）这样做：
 * 有 `Config` 就调 `Config['~standard'].validate(raw)`，再看返回的是 `{ value }`
 * 还是 `{ issues }`。所以这里必须给 standard-schema 形状 —— 给一个普通对象会
 * 在 `['~standard']` 上取到 undefined 并当场抛 TypeError。
 * `normalizeConfig` 负责补默认值、滤掉类型不对的项，`dryRun: true` 是它的默认。
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-turn-gate',
    /**
     * @param {unknown} value - 原始配置块。
     * @returns {{ value: ReturnType<typeof normalizeConfig> }} 规范化后的配置。
     */
    validate(value) {
      return { value: normalizeConfig(value) }
    },
  },
}

/**
 * 装监听器。`ctx.on` 注册的监听器随插件作用域一起释放，无需手工摘。
 * @param {object} ctx - cordis 插件上下文。
 * @param {unknown} config - 配置块（已由 {@link Config} 校验，这里再兜一层）。
 * @returns {void}
 */
/**
 * 当前用户的 DSH 家目录。
 *
 * 优先 `$DSH_HOME`，否则 `%USERPROFILE%\.dsh`。**不许写死任何用户名** ——
 * 写死的代价不是「换机器报错」，而是「换机器以后证据一直写在一个不存在的路径上，
 * 而所有失败都被 try/catch 吞掉」，静默断链比崩掉难查得多。
 * @returns {string} 家目录绝对路径。
 */
function dshHomeDir() {
  const raw = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return raw.length > 0 ? raw : join(homedir(), '.dsh')
}

/**
 * 新会话开张时，把两份必备文件现在多长排进提醒队列。
 *
 * 只数不说话：读不到就不提。真正的判断「东西放错位置没有」归 `doc-placement.js`，
 * 这里只负责让模型每天看见那几个数字在涨。
 * @param {object} agent - 刚建好的 agent。
 * @param {object} ctx - 插件上下文（要 `workingDirectory`）。
 * @param {ReturnType<typeof normalizeConfig>} settings - 规范化后的配置。
 * @param {WeakMap} states - 会话状态表。
 * @param {(level: string, message: string, extra?: object) => void} log - 日志。
 * @returns {void}
 */
function queueDocLengthNotice(agent, ctx, settings, states, log) {
  const state = stateFor(states, agent.session)
  // 同一个会话可能被 created 多次（重连、热更新），只报一次，免得开头堆三句一样的。
  if (state.docLengthNoticed === true) return
  const cwd = ctx?.workingDirectory?.get?.(agent?.session)
  if (typeof cwd !== 'string' || cwd.length === 0) {
    log('debug', '拿不到会话目录，本会话不做文档长度提醒')
    return
  }
  const measured = measureDocs(cwd, path => readFileSync(path, 'utf8'))
  const text = renderDocLengthNotice(measured, settings.docLengthLimit)
  if (text === null) {
    log('debug', `会话目录 ${cwd} 下没有 AGENT.md / 交接.md，不提醒`)
    return
  }
  state.docLengthNoticed = true
  state.notices.push(createNoticeMessage(text, '文档长度体检', 'turn-gate-doclen'))
  log('info', '文档长度提醒已排队', { at: cwd, measured })
}

/**
 * 门禁的说明书。改这里 = 改模型看到的规则。
 *
 * 为什么要有这一段：门禁只在回合末出声，事前一路沉默。模型换个工作区、
 * 换个会话，就不知道「说完成之前得有一条真验证」这回事，于是先被拦一次
 * 才学会。规则由插件自己带给模型，不能靠人抄进某个工作区的 AGENT.md ——
 * 那样只有那一个目录看得见。
 */
function gatePromptText(settings) {
  const lines = [
    '# 完成门禁（turn-gate）',
    '',
    '改了文件又说「做完了 / 完成了 / 修好了」的回合会被验：要有一条真会失败的验证（测试、构建、`node --check`），而且真的通过。',
    '`Get-ChildItem`、`git status`、`Get-Content` 这种看一眼的命令不算验证。',
  ]
  if (settings.dryRun) lines.push('现在是 dryRun（只记账、不拦截），但规则照此执行。')
  else lines.push('被打回时，`[缺什么]` 会说差什么；补跑验证再报完成。')
  return lines.join('\n')
}

/**
 * 往系统提示注册门禁说明。
 *
 * 宿主缺 `systemPrompt` 服务时安静跳过（门禁照常工作，只是少了说明书）；
 * 重复装配抛 "already registered" 也只记一行日志，不让插件整个失效。
 * 测试里的最小假 ctx 既没有 `effect` 也没有 `get`，两条路径都得能走。
 */
function registerGatePrompt(ctx, log, settings) {
  try {
    const prompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
    if (!prompt || typeof prompt.section !== 'function') return () => {}
    return prompt.section({
      name: 'tool:turn-gate',
      order: 206,
      text: gatePromptText(settings),
    })
  } catch (error) {
    if (error instanceof Error && error.message.includes('already registered')) {
      log('warn', 'tool:turn-gate 已注册，跳过重复注册')
      return () => {}
    }
    log('warn', '系统提示段注册失败，门禁照常工作', { error: String(error) })
    return () => {}
  }
}

/**
 * 飞鱼港工作区简报（DSH 第三步）。
 *
 * - dry-run：生成并写 JSONL，但 provider 返回空串，一个字都不进上下文；
 * - on：才把文字交给 systemPrompt.context；
 * - off：连注册都不做。
 *
 * 任何失败都吞掉并返回空串：简报不能把会话弄崩；日志写不进去也不报错到宿主。
 */
function registerWorkspaceBrief(ctx, settings, log) {
  const wb = settings.workspaceBrief
  if (!wb || wb.mode === 'off') return
  let prompt
  try {
    prompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  } catch (error) {
    log('debug', '取 systemPrompt 服务失败，跳过工作区简报', { error: String(error) })
    return
  }
  if (!prompt || typeof prompt.context !== 'function') {
    log('debug', 'systemPrompt.context 不可用，跳过工作区简报（不注入、不影响会话）')
    return
  }
  const logPath = wb.logPath.length > 0 ? wb.logPath : join(dshHomeDir(), 'workspace-brief.jsonl')
  const record = (entry) => appendWorkspaceBriefRecord(logPath, entry)
  const provider = (context) => {
    const startedAt = performance.now()
    try {
      const root = ctx?.workingDirectory?.get?.(context?.session)
      if (typeof root !== 'string' || root.length === 0) return ''
      if (!existsSync(join(root, 'workspace.json'))) return ''
      const text = renderWorkspaceBrief(root, { maxChars: wb.maxChars })
      if (text.length === 0) return ''
      const durationMs = Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100)
      record({
        kind: 'brief',
        mode: wb.mode,
        injected: wb.mode === 'on',
        root,
        chars: text.length,
        sha256: workspaceBriefDigest(text),
        durationMs,
        text,
      })
      return wb.mode === 'on' ? text : ''
    } catch (error) {
      record({ kind: 'error', mode: wb.mode, error: String(error) })
      return ''
    }
  }
  try {
    const attach = () => {
      try {
        const dispose = prompt.context({
          name: 'workspace-brief',
          order: wb.order,
          text: provider,
        })
        return typeof dispose === 'function' ? dispose : () => {}
      } catch (error) {
        log('warn', '工作区简报注册失败（不注入，不影响会话）', { error: String(error) })
        return () => {}
      }
    }
    if (typeof ctx.effect === 'function') ctx.effect(attach, 'dsh-turn-gate: workspace brief')
    else attach()
  } catch (error) {
    log('warn', '工作区简报挂载失败（不注入，不影响会话）', { error: String(error) })
  }
  // 顺手把真实 usage 写在同一份 JSONL：干跑基线 / 开启后比较缓存命中与 token 都靠它。
  try {
    ctx.on('session/event', (session, event) => {
      try {
        if (event?.type !== 'assistant/message') return
        const usage = event?.data?.usage
        if (!usage || typeof usage !== 'object') return
        const root = ctx?.workingDirectory?.get?.(session)
        if (typeof root !== 'string' || root.length === 0) return
        if (!existsSync(join(root, 'workspace.json'))) return
        const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
        const inputTokens = num(usage.inputTokens)
        const cacheReadTokens = num(usage.cacheReadTokens)
        const denominator = inputTokens + cacheReadTokens
        const cacheHitRate = denominator > 0
          ? Math.round((cacheReadTokens / denominator) * 10000) / 10000
          : 0
        record({
          kind: 'usage',
          mode: wb.mode,
          root,
          turn: event?.data?.turn,
          inputTokens,
          cacheReadTokens,
          cacheWriteTokens: num(usage.cacheWriteTokens),
          outputTokens: num(usage.outputTokens),
          cacheHitRate,
        })
      } catch {
        // usage 记录失败绝不能打扰会话
      }
    })
  } catch (error) {
    log('debug', '工作区简报 usage 监听注册失败（不影响简报与门禁）', { error: String(error) })
  }
}

export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  // 默认落点按当前用户算 —— 原来写死了 `C:\Users\user\...`，换台机器就写不动，
  // 而且测试会跟真机共用同一个目录（测试读走真机的未结算标记，真机重启就不报警了）。
  const home = dshHomeDir()
  if (settings.evidencePath.length === 0) settings.evidencePath = join(home, 'turn-gate.jsonl')
  if (settings.debugPath.length === 0) settings.debugPath = join(home, 'turn-gate-debug.log')
  if (settings.workspaceBrief.logPath.length === 0) settings.workspaceBrief.logPath = join(home, 'workspace-brief.jsonl')
  const log = makeLogger(ctx, settings.debugPath)
  log('info', `已启用：dryRun=${settings.dryRun} 证据记录=${settings.recordEvidence}`, {
    debugPath: settings.debugPath,
    evidencePath: settings.evidencePath,
  })

  if (!settings.enabled) {
    log('debug', '已禁用（enabled: false），不装任何监听器')
    return
  }
  if (settings.dryRun) {
    log('info', 'dryRun 模式：命中时只记日志，不会 steer 模型')
  }

  // ---- 系统提示：规则自己带 ----
  // 只在回合末打回的话，模型在别的工区里要先被拦一次才学会；
  // 把规则提前写进提示，换哪个工作区都不用重新学。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => registerGatePrompt(ctx, log, settings), 'dsh-turn-gate: prompt section')
  } else {
    registerGatePrompt(ctx, log, settings)
  }
  registerWorkspaceBrief(ctx, settings, log)

  /** 每个 Session 一份本回合状态。WeakMap：会话对象回收后状态自动消失。 */
  const states = new WeakMap()
  /** session → { path, data }。跟着会话活，会话没了就释放。 */
  const ledgers = new WeakMap()
  /**
   * 已经报过「不认识这个事件名」的名字。
   *
   * 宿主哪天改事件名（`tool/call` → `tool/call.v2`），门禁会永久不判定却一声不吭。
   * 每个名字只报一次，免得每步都刷一行。
   */
  const unknownEvents = new Set()
  /**
   * 以 `tool/` `turn/` `assistant/` 开头、但我们确实不该管的事件。
   *
   * 2026-12-03：`assistant/attempt` 在日志里冒过一次。它不携带 turn / tool 数据，
   * 收到与否都不影响判定 —— 但按 1.4.7 的白名单会被当成「宿主改名了」报 warn。
   * 这类已知无害的名字记在这，不报；换成没见过的名字仍然要报。
   *
   * 2026-12-03 19:19 又补了 `turn/end`：它是宿主的正常事件（每轮收尾都会发），
   * 门禁用的是 `agent/turn-stopping`，压根不需要它。不补的话每轮都要报一次 warn ——
   * 天天喊狼来了，真出事那次就没人看了。
   */
  const IGNORED_EVENTS = new Set(['assistant/attempt', 'turn/end', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch'])

  ctx.on('agent/created', (payload) => {
    try {
      const agent = payload?.agent
      if (agent === undefined || agent === null) return
      if (settings.ledger) rememberLedger(agent.session, settings, ledgers, ctx, log)

      // 新会话开张：报一句这两份文件现在多长。提醒不是闸门 —— 不拦写入、不打回回合。
      if (settings.docLengthNotice) queueDocLengthNotice(agent, ctx, settings, states, log)

      // 上一轮开了头却没正常收尾（多半是重启把它砸断了）：说出来，别静默。
      // 标记先读不删 —— 等提醒真进了 pre-step 再删，否则注入失败就永久丢了。
      const sessionId = resolveSessionId(agent, agent.session)
      const stale = peekInflight(settings, sessionId)
      if (stale !== null) {
        log('info', `上一轮没结算：会话 ${sessionId.length > 0 ? sessionId : '?'} 在第 ${stale.turn} 轮开了头却没正常收尾（${stale.at.length > 0 ? stale.at : '时间不明'}），本会话的门禁要等下一次正常收尾才会判`)
        const state = stateFor(states, agent.session)
        state.notices.push(createNoticeMessage(
          `[上轮未结算] 这个会话的第 ${stale.turn} 轮开了头却没正常收尾（多半是 DSH 重启砸断了）。那一轮改了什么、验没验，都没有证据记录；别把上一轮说过的「好了」当成已证实。`,
          '上轮未结算，证据不可靠',
          'turn-gate-resume',
        ))
        state.resumedFromRestart = { turn: stale.turn, at: stale.at }
      }
    } catch (error) {
      // serial 事件里抛错会掀掉会话创建，必须吞 —— 但账本、未结算提醒会一起没掉，
      // 这属于「功能悄悄少一块」，留 warn。
      log('warn', '接管新建会话时出错（账本与未结算提醒都没挂上）', { error: String(error) })
    }
  })

  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type === 'turn/start') {
        // 一轮开头就落标记：正常收尾会删掉，没删掉就是「这一轮被掐断了」。
        markInflight(settings, resolveSessionId(null, session), event.data?.turn, log)
        if (settings.ledger) queueLedgerBrief(session, ledgers, states, log)
        // 上一轮改了东西却没验成：这一轮开头就把「你的证据过期了」说清楚。
        queueStaleNotice(session, states, log)
        stateFor(states, session).noticesTurn = null
      }
      const unknown = observe(stateFor(states, session), event, settings)
      // 只报「本该记账却突然换了名字」的那三类：`tool/*`、`turn/*`、`assistant/*`。
      // 宿主的 `step/start`、`user/message`、`job/registered` 这些本来就不归门禁管，
      // 一律报警等于把日志刷成噪声 —— 1.4.6 第一次跑就把开机十条正常事件全报了 warn。
      if (typeof unknown === 'string' && /^(tool|turn|assistant)\b/i.test(unknown) && !unknownEvents.has(unknown) && !IGNORED_EVENTS.has(unknown)) {
        unknownEvents.add(unknown)
        log('warn', `收到不认识的事件名「${unknown}」，这一条不会记账（宿主改事件名了？）`)
      }
    } catch (error) {
      // 观察失败绝不能影响会话 —— 但这一条事件被整条丢掉，可能正好丢的是收尾或验证记录，
      // 让门禁「没证据可判」。结论是放过，痕迹必须留 warn。
      log('warn', '记录会话事件时出错，这条事件已丢掉（可能影响本轮判定）', { error: String(error) })
    }
  })

  // 2026-12-03 凌晨：排队好的提醒在这里并进本步的 admitted messages。
  // waterfall 的规矩：`next()` 必须调、只调一次，所以在 try 之外调。
  ctx.on('agent/pre-step', async (payload, next) => {
    let state
    let sessionId = ''
    try {
      const session = payload?.agent?.session
      if (session === undefined || session === null) {
        // 热更新之后 agent 还没挂上时就是这条：拿不到会话，什么提醒都投不出去。
        log('warn', '本轮 pre-step 拿不到会话，账本简报与证据过期提醒都投不出去')
      } else {
        state = stateFor(states, session)
        if (state.notices.length > 0) sessionId = resolveSessionId(payload.agent, session)
      }
    } catch (error) {
      log('warn', '准备本轮提醒时出错，这一轮就不注入了', { error: String(error) })
    }

    const decision = await next()

    if (decision.kind !== 'enter') return decision
    if (state === undefined || state.notices.length === 0) return decision

    // 2026-12-05：干跑期间一条提醒都不注入。主人原话「干跑不要往里塞话，你就直接告诉我」——
    // 干跑本来就是看它会拦什么，旁边还挂三条提醒等于噪声 + 白花上下文。
    // 提醒内容仍记 debug 日志，想看「本来会说什么」去翻 turn-gate-debug.log。
    if (settings.dryRun) {
      const dropped = state.notices.slice()
      state.notices.length = 0
      try {
        log('debug', `dryRun：${dropped.length} 条提醒不注入`, { notices: dropped.map(item => item.summary) })
      } catch {
        // 日志器坏了不该影响这一轮。
      }
      return decision
    }

    // 队列是「取走之后才丢」的：先把内容拷出来，注入真成了再清。
    const queued = state.notices.slice()
    state.notices.length = 0
    state.noticesTurn = typeof payload.turn === 'number' ? payload.turn : null

    // 提醒真进了这一轮，才敢把「上轮没结算」的标记删掉。
    if (sessionId.length > 0) clearInflight(settings, sessionId)
    try {
      log('debug', `本轮注入 ${queued.length} 条提醒（先于领用，不会被晚一步吞掉）`)
    } catch {
      // 日志器坏了不该影响这一轮。
    }
    return { ...decision, messages: [...queued, ...decision.messages] }
  })

  ctx.on('agent/turn-stopping', async (payload) => {
    try {
      await gate(payload, settings, states, ledgers, log, ctx)
    } catch (error) {
      // serial 事件里抛错会掀掉整个轮次的收尾，必须吞。
      log('warn', '打回流程出错，已吞掉', { error: String(error) })
    }
  })
}

/**
 * 轮次收尾时的裁决点。
 *
 * `agent/turn-stopping` 是 serial 事件：监听器里 `agent.steer()` 会让调度器重读
 * inbox 并再跑一步，不 steer 就照常关回合（dsh-agent-loop/src/agent.ts:31225 的循环
 * 就是 `await dispatch.serial('agent/turn-stopping', ...)` 之后再看
 * `inbox.nextStep.length`）。注意 steer 之后轮次号**不变**，所以「同 turn 只打回一次」
 * 用 `payload.turn` 比对就够了。
 * @param {object} payload - `{ agent, turn, signal }`。
 * @param {object} settings - 规范化后的配置。
 * @param {WeakMap<object, object>} states - 会话状态表。
 * @param {(level: string, message: string, detail?: object) => void} log - 日志。
 * @param {object} [ctx] - 插件上下文。要用 `workingDirectory` 服务记下「这是哪个项目」。
 * @returns {Promise<void>}
 */
/**
 * 从宿主取「这一轮在哪个项目目录里跑」。
 *
 * 证据文件是全局一份（`C:\Users\user\.dsh\turn-gate.jsonl`），2026-12-03 之前每行都不带
 * 项目，想复盘别的工地只能按时间瞎猜。`workingDirectory.get(session)` 是宿主现成的服务；
 * 取不到就留空串 —— 记不上项目不该把这一轮弄崩。
 * @param {object} [ctx] - 插件上下文。
 * @param {object} [agent] - 本轮 agent。
 * @returns {string} 项目目录；取不到返回空串。
 */
function projectPathOf(ctx, agent) {
  try {
    const cwd = ctx?.workingDirectory?.get?.(agent?.session)
    return typeof cwd === 'string' ? cwd : ''
  } catch {
    return ''
  }
}

async function gate(payload, settings, states, ledgers, log, ctx) {
  const agent = payload?.agent
  const turn = payload?.turn
  if (agent === null || typeof agent !== 'object') {
    // 静默 return 是 2026-12-03 诊断的 P0-3：宿主哪天把 payload 形状改一改，
    // 门禁会从此永不判定，而且一行日志都没有 —— 「没生效」和「一直判成没事」分不出来。
    // 这三处现在都出声。
    log('warn', '收尾事件的 payload 里没有 agent，本轮不判定（宿主接口变了？）')
    return
  }
  if (typeof turn !== 'number') {
    log('warn', `收尾事件的 turn 不是数字（收到 ${typeof turn}），本轮不判定`)
    return
  }

  const session = agent.session
  if (session === null || typeof session !== 'object') {
    log('warn', 'agent 上没有 session，本轮不判定')
    return
  }
  const earlySessionId = resolveSessionId(agent, session)

  if (payload.signal?.aborted === true) {
    // 用户按 Esc 打断是高频动作，不是「DSH 被砸断」。标记必须清掉，
    // 否则下次启动会假报「上一轮没结算」，还给下一轮证据盖上 resumedFromRestart。
    clearInflight(settings, earlySessionId)
    log('debug', `turn=${turn} 回合被取消（aborted），结算标记已清`)
    return
  }

  const state = states.get(session)
  if (state === undefined) {
    log('debug', `turn=${turn} 收尾时没有会话状态（没收到过 session/event），不判定`)
    clearInflight(settings, earlySessionId)
    return
  }

  const text = state.lastTextTurn === turn ? state.lastText : ''
  const claim = looksLikeClaim(text)
  // 有失败项就不算验过：先跑通 A、再让 B 失败，不能因为 A 成功就放行。
  const hasFailure = state.verifications.some(item => item !== null && typeof item === 'object' && item.ok === false)
  const verified = state.verified === true && !hasFailure
  // 「验过」得分开看：`verified` 只说明跑过 pwsh —— `Get-ChildItem` 也算。
  // 改过代码的回合必须真有测试/构建/语法检查（强验证）才认（2026-12-03 诊断 P0-1）。
  const strongVerified = state.strongVerified === true && !hasFailure
  // 命令行里写过文件（`Set-Content`、重定向）：`changedFiles` 是空的，但不能当没动过东西（P0-2）。
  const shellWrote = state.shellWrote === true
  const alreadyNudged = state.nudgedTurn === turn
  const changedFiles = collectChangedFiles(state.calls)
  // 2026-12-02 retro P0：那回合我改了 AGENT.md、结尾说「写进去了」，其实一个字没落地。
  // 当时被放过是因为跑过 pwsh 查 BOM —— 跑了 A 去验 A，而要声明的是 B。这里单独算
  // 「有没有回头读过被改的那个文件」，`decide` 与 `deriveStatus` 都吃这个结论。
  const checkedTargets = collectCheckedTargets(state.calls)
  const sameTargetChecked = verifiedSameTarget(checkedTargets, changedFiles)

  const sessionId = resolveSessionId(agent, session)

  // 这一轮是不是「跨了重启」：`agent/created` 读到未结算标记时打的记号。
  // 只用一次 —— 下一轮跟重启就没关系了。
  const resumedFromRestart = state.resumedFromRestart !== null && state.resumedFromRestart !== undefined
  if (resumedFromRestart) {
    log('info', `第 ${turn} 轮跨了重启（上一轮 ${state.resumedFromRestart.turn} 没结算），本轮证据单独标注`)
    state.resumedFromRestart = null
  }

  // 产物指纹 + 沿用判断：**证据跟着产物走**，不跟着「这一轮说了什么」走。
  // `carryFrom` 只在「上一轮真验过、且池里那些文件现在一个字没变、这一轮动过的
  // 文件也都在池里」时给出来源轮次，那时这一轮不验也能沿用 PASS。
  const artifacts = fingerprintFiles(changedFiles, readFileSync)
  const carriedFrom = carryFrom(state.artifactPool, changedFiles, readFileSync)

  log('debug', `turn=${turn} session=${sessionId || '?'} lastTextTurn=${state.lastTextTurn} 字数=${text.length} 宣称=${claim} 已验证=${verified} 强验证=${strongVerified} 命令行写=${shellWrote} 改文件=${changedFiles.length} 读过=${checkedTargets.length} 对上=${sameTargetChecked} 调用=${state.calls.length} 指纹=${artifacts.length} 沿用=${carriedFrom === null ? '无' : carriedFrom}`)

  // 证据记录：**每一轮收尾都留一行**，不管嘴上有没有说「完成」、不管有没有改文件。
  // 2026-12-01 那次审计发现只记「说了完成」的回合，等于把「该拦没拦」的轮次（turn 53、
  // 56）从账本上抹掉了 —— 没留下的那一行恰恰是最该看的。现在每轮一行；没宣称的回合
  // `claim` 里放本回合最后一条可见文本（仍按 200 字截断），因为要判断「漏拦」就得看原文。
  //
  // 同一 turn 只写一次：`agent.steer()` 之后轮次号不变，收尾会再来一次，判定与记录都
  // 发生在第一次收尾。重复写只会把审计数据灌成两倍，所以用 `state.recordedTurn` 挡一道。
  const record = buildEvidenceRecord({
    at: new Date().toISOString(),
    turn,
    session: sessionId,
    project: projectPathOf(ctx, agent),
    claim: text,
    changedFiles,
    sameTargetChecked,
    shellWrote,
    artifacts,
    carriedFrom: carriedFrom === null ? undefined : carriedFrom,
    resumedFromRestart: resumedFromRestart ? true : undefined,
    // 验证调用落盘白名单收进 `summarizeVerifications`：1.12.2 加了
    // exitCode/exitMarker/commandResult，却因为这里手写 map 漏了字段，
    // 真实 jsonl 里一直看不到（测试只测到 settleCall，没测到这里）。
    verifications: summarizeVerifications(state.verifications, turn),
    // 观测层（2026-12-07）：命令原文 / 语句 / 宿主结果，供重放用。
    // `eventComplete` 只在「每条 tool/call 都等到 tool/result」时为真 ——
    // 收尾时 `pending` 里还剩谁，就是谁的结果没到（超时、丢失、宿主崩溃）。
    transcript: state.transcript,
    eventComplete: state.pending.size === 0,
    missingEvents: state.pending.size,
  })
  if (settings.recordEvidence && state.recordedTurn !== turn) {
    state.recordedTurn = turn
    appendEvidence(settings.evidencePath, record, log)
    rememberEvidence(ledgers, record, session, log)
  }
  // 这一轮确实走到了收尾，标记就该消失 —— 下次启动不该再报它。
  clearInflight(settings, sessionId)

  // 池只由「这一轮真验过」的 PASS 刷新；沿用来的 PASS 不改池，否则一次沿用会把
  // 来源轮次一路往后推，以后就说不清这份证据最初是哪一轮攒下的。
  if (record.status === 'PASS') {
    if (carriedFrom === null) state.artifactPool = { turn, artifacts }
    state.staleNotice = null
  } else if (changedFiles.length > 0 && state.artifactPool !== null) {
    // 改了东西却没验成：旧证据从这一刻起不再代表这一版，下一轮开头提醒重验。
    state.staleNotice = { turn, files: changedFiles }
  }

  /**
   * 核验这一轮改过的 Markdown 有没有写错位置。
   *
   * 挂在「验证过了」之后：验证是硬骨头，文档归属是顺手一查。验证都没过的回合
   * 先补验证，别让两件事抢同一次打回机会 —— 一次只打回一个问题，原因只有一个。
   * @returns {string | null} 打回文案；没事返回 null。
   */
  const inspectDocPlacement = () => {
    if (!settings.enabled) return null
    if (state.docBlockedTurn === turn) return null
    const config = loadConfig(join(dshHomeDir(), CONFIG_FILE_NAME))
    if (config.warnings.length > 0) {
      log('warn', '文档归属配置有问题，已按默认处理', { warnings: config.warnings })
    }
    const projectRoot = projectPathOf(ctx, agent)
    if (projectRoot.length === 0) return null
    const result = checkTurnDocs({
      mode: config.mode,
      rules: config.rules,
      projectRoot,
      changedFiles,
      turn,
      docBlockedTurn: state.docBlockedTurn,
      readFile: path => readFileSync(path, 'utf8'),
    })
    if (result === null) return null
    if (result.level === 'warn' || settings.dryRun) {
      log('info', '文档写错位置（只记录，不打回）', { turn, findings: result.findings })
      return null
    }
    return result.nudge
  }

  /**
   * 收工对账：这一轮改了自维护包，就核对版本号三处跟没跟上。
   *
   * **只提醒、不打回。** 漏改一处交接不会让代码变坏，拦下来只会逼人删内容。
   * 同一个「包@版本」在同一会话里只提醒一次 —— 提醒第二次就成了噪音。
   */
  function queueVersionDuty() {
    const packages = touchedPackages(changedFiles)
    if (packages.length === 0) return
    const projectRoot = projectPathOf(ctx, agent)
    if (projectRoot.length === 0) return

    // 两份工作区级文件读一次就够，不必每个包读一遍。
    let handoff = ''
    let ledgerText = ''
    try {
      handoff = readFileSync(join(projectRoot, '交接.md'), 'utf8')
    } catch {
      // 没有交接.md 就是空串，对账时会被点名 —— 那正是该提醒的事。
    }
    try {
      ledgerText = readFileSync(join(projectRoot, 'ledger.json'), 'utf8')
    } catch {
      // 同上。
    }

    if (!(state.dutyNoticed instanceof Set)) state.dutyNoticed = new Set()
    const texts = []
    for (const name of packages) {
      const dir = join(projectRoot, 'dsh_plugins', name)
      let packageJson = ''
      try {
        packageJson = readFileSync(join(dir, 'package.json'), 'utf8')
      } catch {
        continue
      }
      let changelog = ''
      try {
        changelog = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')
      } catch {
        // 缺 CHANGELOG 会被点名，不要因为读不到就跳过整个包。
      }
      const result = checkVersionDuty({ packageJson, changelog, handoff, ledger: ledgerText })
      // 没有版本号的目录（比如只有测试）不参与对账。
      if (result.version.length === 0) continue
      const key = `${name}@${result.version}`
      if (state.dutyNoticed.has(key)) continue
      const text = renderDutyNotice(result, name)
      if (text === null) continue
      state.dutyNoticed.add(key)
      texts.push(text)
    }
    if (texts.length === 0) return
    for (const text of texts) {
      state.notices.push(createNoticeMessage(text, '版本对账', 'turn-gate-duty'))
    }
    log('info', '版本对账提醒已排队', { turn, packages })
  }

  const verdict = decide({
    claim,
    verified,
    strongVerified,
    shellWrote,
    sameTargetChecked,
    alreadyNudged,
    enabled: settings.enabled,
    dryRun: settings.dryRun,
    changedFiles,
    // 与 deriveStatus 共用一个判据：沿用来的 PASS 不该被门禁再打回一次。
    carriedFrom,
  })
  if (verdict === 'pass') {
    log('debug', `turn=${turn} verdict=pass`)
    const docProblem = inspectDocPlacement()
    if (docProblem !== null) {
      // 与验证打回共用 `nudgedTurn` 之外的另一个标记：一边一次，互不顶掉。
      state.docBlockedTurn = turn
      agent.steer(createSteerMessage(docProblem, `turn ${turn} 文档写错位置`))
      log('info', '文档写错位置，已打回', { turn, files: changedFiles })
      return
    }
    // 版本号对账：只往下一步塞一句提醒，不改 verdict、不打回。
    // 整个闭包包在 try 里 —— 对账是锦上添花，绝不能因为它把判定搞崩。
    try {
      queueVersionDuty()
    } catch (error) {
      log('warn', '版本对账出错，跳过', { turn, error: String(error?.message ?? error) })
    }
    return
  }

  const tools = [...state.tools]
  const detail = { turn, claim, verified, alreadyNudged, tools, tail: preview(text) }

  if (verdict === 'log-only') {
    log('info', 'dryRun：这个回合本该被拦下', detail)
    return
  }

  state.nudgedTurn = turn
  // 改过代码却只跑了个「看一眼」的命令：把缺什么直接点出来，别让它再跑一条
  // `Get-ChildItem` 交差（2026-12-03 P0-1 的另一半 —— 光打回不给方向，它还会糊弄）。
  const modifiedCode = changedFiles.some(file => isCodeFile(file))
  let nudgeText = renderNudge(settings, { turn, tools })
  if (modifiedCode && strongVerified !== true) {
    nudgeText += '\n\n[缺什么] 这轮改了代码文件，但你跑的命令看不出在检查什么（看目录、看状态这类只读操作不算验证）。跑一条真正可能失败的——测试、构建、`node --check` 都行——再把输出贴出来。'
  } else if (shellWrote === true && changedFiles.length === 0) {
    // 12-03 18:42 的验收 C：命令行写了文件，门禁数不到是哪个文件。这种回合得说清
    // 「我看不见你改了什么」，而不是拿一条写文件的命令当验证证据。
    nudgeText += '\n\n[缺什么] 这轮你在命令行里写了文件（`Set-Content`、`>` 这类），门禁数不到具体是哪个文件，所以那条命令没法替它作证。要么改用 write / edit 改文件，要么把一条真会失败的验证命令和输出贴出来。'
  }
  agent.steer(createSteerMessage(nudgeText, `turn ${turn} 缺验证`))
  log('info', '已打回一次，等模型补验证', detail)
}
