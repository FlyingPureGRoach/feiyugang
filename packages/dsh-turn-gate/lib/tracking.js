/**
 * 会话状态跟踪：把宿主发来的会话事件攒成「本回合发生过什么」。
 *
 * 从 index.js 里拆出来（2026-12-03）。这里全是纯函数 —— 状态对象由调用方持有、
 * 当参数传进来，自己不存全局，也没有 IO。所以单独一个文件能一眼看完，改判定逻辑时
 * 不用在 1112 行里翻。
 */
import { SHELL_TOOL_NAMES, classifyVerification, isVerificationCall, looksLikeShellWrite, verificationKey } from './judge.js'
import { commandResultOf, describeCall, exitMarkerOf } from './statements.js'

/**
 * 取（或建）一个会话的本回合状态。
 * @param {WeakMap<object, object>} states - 会话状态表。
 * @param {unknown} session - Session 实例。
 * @returns {{ turn: number|null, tools: Set<string>, pending: Map<string,string>, verified: boolean, lastText: string, lastTextTurn: number|null, nudgedTurn: number|null, recordedTurn: number|null }} 状态。
 */
export function stateFor(states, session) {
  let state = states.get(session)
  if (state === undefined) {
    state = {
      /** 当前轮次号（来自 turn/start），仅作诊断。 */
      turn: null,
      /** 本回合成功执行过的工具名（日志用）。 */
      tools: new Set(),
      /** callId → 工具名，等 tool/result 配对。 */
      pending: new Map(),
      /** 本回合所有调用，含 arguments —— 证据记录要从中挑出改过哪些文件。 */
      calls: [],
      /**
       * 本回合跑过的命令调用（观测层，2026-12-07 加）。
       *
       * 每条含 `command` 原文（脱敏截断）、拆开的 `statements`、宿主给的
       * `hostResult`。**判定不用它** —— 只进证据记录，让事后重放能看见
       * 「跑了什么、宿主回了什么」，而不是只有一句「验证过没有」。
       */
      transcript: [],
      /** 本回合的验证类调用，含成功与否 —— 失败也要记，那是「没验成」的证据。 */
      verifications: [],
      /** 本回合是否发生过「成功执行的验证类调用」。 */
      verified: false,
      /**
       * 本回合是否发生过「成功的强验证」（测试 / 构建 / 语法检查）。
       *
       * 2026-12-03：`verified` 只说明「跑过 pwsh」，`Get-ChildItem` 也算。改了代码的
       * 回合要的是这一条 —— 否则门禁替没验实的回合背书。
       */
      strongVerified: false,
      /**
       * 本回合有没有在命令行里写过文件（`Set-Content`、`>` 重定向）。
       *
       * 走命令行写文件时 `changedFiles` 是空的，判定第一道闸会直接放过 —— 这是
       * 2026-12-03 诊断里的 P0-2，绕门禁最省事的路。
       */
      shellWrote: false,
      /** 本回合最后一条含文字块的 assistant 输出。 */
      lastText: '',
      /** 上面那条文本属于哪个 turn。 */
      lastTextTurn: null,
      /** 最近一次被打回的 turn 号 —— 同 turn 只打回一次的凭据。 */
      nudgedTurn: null,
      /** 最近一次写过证据行的 turn 号 —— 同 turn 只写一行的凭据。 */
      recordedTurn: null,
      /**
       * 最近一次**真验过**的指纹集（`{ turn, at, artifacts }`）。跨回合留着：
       * 判断「旧证据还能不能代表现在这一版」就靠它。
       */
      artifactPool: null,
      /** 本轮攒下的「旧证据失效」提醒，下一轮开头注入一次就清掉。 */
      staleNotice: null,
      /** 是不是「从重启里恢复、且上一轮没结算」的那一轮。 */
      resumedFromRestart: null,
      /**
       * 排队等着进下一步的消息。
       *
       * 2026-12-03 凌晨：原来靠 `agent.inject()` 塞收件箱，但 `session/event` 是宿主
       * 发布 session append 时同步回调进来的 —— 此时再 append 会被宿主拒
       * （`session append cannot reenter while another append is being published`），
       * 延后一个宏任务又落在本轮 claim 之后，提醒要么进不来、要么晚一步。
       * 改成在 `agent/pre-step` 里把这批消息并进 admitted messages：宿主一定在 claim
       * 之前调它，也不需要二次 append。
       */
      notices: [],
      /** 这批提醒已经进过哪一轮的 pre-step —— 同轮只进一次，多走几步不重复。 */
      noticesTurn: null,
    }
    states.set(session, state)
  }
  return state
}

/**
 * 一条持久会话事件 → 更新本回合状态。
 *
 * 只认四个 type，其余一律忽略（`assistant/attempt`、`request/header`、`step/*` 等
 * 与本插件无关）。
 * @param {object} state - 本回合状态。
 * @param {{type?: string, data?: object}} event - SessionEvent。
 * @param {object} settings - 规范化后的配置。
 * @returns {void}
 */
export function observe(state, event, settings) {
  if (event === null || typeof event !== 'object') return
  const data = event.data
  if (data === null || typeof data !== 'object') return

  switch (event.type) {
    case 'turn/start':
      beginTurn(state, data.turn)
      return
    case 'assistant/message':
      rememberText(state, data)
      return
    case 'tool/call':
      rememberCall(state, data)
      return
    case 'tool/result':
      settleCall(state, data, settings)
      return
    default:
      // 不认识的事件名：宿主哪天把 `tool/call` 改成 `tool/call.v2`，门禁就永久不判定，
      // 而且一点痕迹都不留（2026-12-03 诊断的 P1）。把名字返回出去，由调用方记一条日志。
      return typeof event.type === 'string' ? event.type : ''
  }
}

/**
 * 新一轮开始：把「本回合发生过什么」彻底清空。
 *
 * `nudgedTurn` 故意不清 —— 它按 turn 号比较，清与不清等价，留着还能在日志里看出
 * 上次打回是哪一轮。
 * @param {object} state - 本回合状态。
 * @param {unknown} turn - turn/start 的轮次号。
 * @returns {void}
 */
export function beginTurn(state, turn) {
  state.turn = typeof turn === 'number' ? turn : null
  state.tools = new Set()
  state.pending = new Map()
  state.calls = []
  state.transcript = []
  state.verifications = []
  state.verified = false
  state.strongVerified = false
  state.shellWrote = false
  state.lastText = ''
  state.lastTextTurn = null
}

/**
 * 记下本步最后一条可见文本。
 *
 * 只取 `type === 'text'` 的块（TextBlock，dsh-llm/src/types.ts:69-72），忽略
 * reasoning / tool-call 块 —— 打回要针对「说出口的话」。这一步没有文字（例如只发了
 * 一个工具调用）时保留上一步的文本，因为「本回合最后一条 assistant 文本」指的是
 * 最后一条有字的。
 * @param {object} state - 本回合状态。
 * @param {object} data - `assistant/message` 的 payload。
 * @returns {void}
 */
export function rememberText(state, data) {
  const text = extractText(data.message)
  if (text.length === 0) return
  state.lastText = text
  state.lastTextTurn = typeof data.turn === 'number' ? data.turn : state.turn
}

/**
 * 记一次工具调用，等它的结果来配对。
 * @param {object} state - 本回合状态。
 * @param {object} data - `tool/call` 的 payload。
 * @returns {void}
 */
export function rememberCall(state, data) {
  const toolName = typeof data.name === 'string' ? data.name : ''
  if (toolName.length === 0) return
  // 命令行里写文件也算「动过东西」：`Set-Content` 不走 write 工具，`changedFiles` 是空的，
  // 判定第一道闸会把这种回合整个放过（2026-12-03 诊断 P0-2）。
  // 2026-12-03 晚再补一刀：原先这里死盯着 `toolName === 'pwsh'`，可 `dlt_run` 一样能带着
  // `cmd.exe /c echo x > y` 跑 —— 那样写文件既不进 changedFiles、又不置 shellWrote。
  // 但「放开到所有工具」当天晚上就吃了教训：`commandTextOf` 兼容 JSON 字符串参数，
  // `compress` 的 content 里写一句「`Set-Content`、`>` 这类」就被当成命令扫，一个纯聊天
  // 的回合被判成「在命令行里写了文件」（turn=55 被误打回）。所以用 `SHELL_TOOL_NAMES`
  // 卡住范围：只有真能起进程的工具，它的参数才是命令。
  if (SHELL_TOOL_NAMES.includes(toolName) && looksLikeShellWrite(data.arguments)) state.shellWrote = true
  const callId = String(data.callId ?? '')
  if (callId.length > 0) {
    // 顺手把「这是不是同一条命令」的凭据算好 —— 收尾时要靠它去重（见 settleCall）。
    // `args` 也留着：收尾时要靠它判断这条命令是强验证还是只读看看。
    state.pending.set(callId, {
      name: toolName,
      key: verificationKey(toolName, data.arguments),
      args: data.arguments,
      /** 调用到达的毫秒时间戳 —— v2 时间序要用它算「先验后改」。 */
      startedAt: Date.now(),
    })
  }
  state.calls.push({ name: toolName, arguments: data.arguments })
}

/**
 * 工具结果落地：成功才记账。
 *
 * 失败的调用（`isError` 或带 `error` 描述）不算验证 —— 跑了但报错，恰恰是「没验证
 * 成功」的证据，不能拿它当免死金牌。
 * @param {object} state - 本回合状态。
 * @param {object} data - `tool/result` 的 payload。
 * @param {object} settings - 规范化后的配置。
 * @returns {void}
 */
export function settleCall(state, data, settings) {
  const message = data.message
  const callId = String(message?.toolCallId ?? '')
  const pending = state.pending.get(callId)
  const toolName = typeof pending === 'string'
    ? pending
    : (pending !== null && typeof pending === 'object' && typeof pending.name === 'string' ? pending.name : '')
  const key = pending !== null && typeof pending === 'object' && typeof pending.key === 'string'
    ? pending.key
    : verificationKey(toolName, undefined)
  if (callId.length > 0) state.pending.delete(callId)
  const failed = message?.isError === true || data.error !== undefined
  const recorded = toolName.length > 0 ? toolName : '(未配对)'
  // 命令进程层的结果单独算：`ok` 只代表「工具调用没报错」，不是「命令跑成功」。
  // 2026-12-07 1.12.2：turn=16 的记录里 `ok:true + exitCode:1` 并存，读记录的人
  // 很容易把「工具成功」当成「验证成功」——这里把退出码与命令层结论显式落进证据。
  const hostExit = exitMarkerOf(message?.content)
  const commandResult = commandResultOf(hostExit.exitCode, failed)
  // 失败也记 —— 「跑过但报错」正是没验成功的证据，抹掉它等于放过。
  if (isVerificationCall(recorded, settings.verificationTools)) {
    // 这条命令是「真检查」还是「只是看看」，收尾时算状态要用。
    const args = pending !== null && typeof pending === 'object' ? pending.args : undefined
    const strength = classifyVerification(recorded, args, settings.verificationTools)
    // 同一条命令（工具名 + 参数都一样）在本回合只占一条，次数累加、结果取最后一次。
    // 2026-12-02 那轮 62 步里 `node --test` 跑了十来遍，旧写法把证据行撑到 27 条。
    const existing = state.verifications.findIndex(item => item.key === key)
    if (existing >= 0) {
      state.verifications[existing] = {
        tool: recorded,
        ok: !failed,
        key,
        strength,
        exitCode: hostExit.exitCode,
        exitMarker: hostExit.marker,
        commandResult,
        count: (state.verifications[existing].count ?? 1) + 1,
      }
    } else {
      state.verifications.push({
        tool: recorded,
        ok: !failed,
        key,
        strength,
        exitCode: hostExit.exitCode,
        exitMarker: hostExit.marker,
        commandResult,
        count: 1,
      })
    }
    // 「这一轮验过没有」跟着最后一次结果走：先成后败就必须把 verified 撤掉，
    // 否则一条已经挂掉的命令还能替这一轮背书。
    state.verified = state.verifications.some(item => item.ok === true)
    // 强验证单独算一份：改过代码的回合只有它能让状态变成 PASS。
    state.strongVerified = state.verifications.some(item => item.ok === true && item.strength === 'strong')
  }
  // 观测层：记下这条命令的原文、拆开的语句、宿主给的整条结果。失败也记 ——
  // 「跑了但报错」同样是证据，正是「没验成」的那一半。判定层不读这里。
  // 参数原样交给 describeCall：它内部用 extractCommand 统一拆 JSON 字符串，
  // 取不到命令就记 commandState=unknown，不把入参 JSON 冒充命令。
  const callArgs = pending !== null && typeof pending === 'object' ? pending.args : undefined
  if (toolName.length > 0 && callId.length > 0
    && (SHELL_TOOL_NAMES.includes(toolName) || toolName === 'dlt_build')) {
    state.transcript.push(describeCall({
      callId,
      tool: toolName,
      startedAt: pending !== null && typeof pending === 'object' && typeof pending.startedAt === 'number'
        ? pending.startedAt
        : null,
      args: callArgs,
      content: message?.content,
      isError: failed,
    }))
  }
  if (failed) return
  state.tools.add(recorded)
}

/**
 * 从消息里拼出可见文本。
 * @param {unknown} message - AssistantMessage。
 * @returns {string} 拼接后的文本，无文字块时为空串。
 */
export function extractText(message) {
  const content = message?.content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

/**
 * 取会话 id —— 证据行要靠它把不同会话分开。
 *
 * 源头查实过（`cordis_inspect_query` 读的宿主 Event 契约）：`@deepseek-ai/dsh-session`
 * 的 `Session` 类导出了 `get id(): SessionId`，运行期就是个字符串，`session.id` 直接取；
 * `Agent` 接口也有 `readonly id: SessionId`，`agent.id` 与 `session.id` 是同一个值，所以
 * 拿它当第二道。两道都空才返回空串 —— 空串在 jsonl 里一眼能认出来「这条没会话标识」，
 * 比拼一个假的强。
 *
 * **为什么没退到「workingDirectory + 创建时间」拼。** 那条退路只在 `session.id` 拿不到时
 * 才有意义，而现在拿得到；更关键的是它不唯一：同一目录同时开两个会话就会撞，
 * `SessionHeader.createdAt` 只是毫秒时间戳，两个会话挨着建也能撞 —— 拼出来的假 id 会让
 * 审计把两个会话的记录算成一个，比空串更坏。所以这里宁可留空串。
 * @param {unknown} agent - `agent/turn-stopping` 的 `payload.agent`。
 * @param {unknown} session - `agent.session`（Session 实例）。
 * @returns {string} 会话 id；拿不到时为空串。
 */
export function resolveSessionId(agent, session) {
  const fromSession = session !== null && typeof session === 'object' ? session.id : undefined
  if (typeof fromSession === 'string' && fromSession.length > 0) return fromSession
  const fromAgent = agent !== null && typeof agent === 'object' ? agent.id : undefined
  if (typeof fromAgent === 'string' && fromAgent.length > 0) return fromAgent
  return ''
}
