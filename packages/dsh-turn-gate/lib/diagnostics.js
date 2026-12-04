/**
 * 诊断与提醒：调试日志（带轮转）、排队的提醒消息、以及拼消息的工具函数。
 *
 * 从 index.js 里拆出来（2026-12-03）。2026-12-03 凌晨的教训是「日志写满就永久闭嘴」，
 * 所以轮转逻辑与它的测试守卫都收在这里，谁动谁看得见。
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { renderBrief } from './ledger.js'
import { boundContextSummary } from './judge.js'
import { stateFor } from './tracking.js'

/**
 * 往自诊断日志追加一行。
 *
 * 超过上限就轮转，不许闭嘴。2026-12-03 之前这里是「超过 256KB 就 `return`」：
 * 真机日志涨到 262281 字节之后一行都写不进去，而且不报错、不提示 ——
 * 「日志里没有 warn 就是没事」这句判断当场失效，不是没事，是根本不记。
 *
 * 现在的规则：旧文件改名成 `<path>.1`（只留一份，已存在就覆盖），当前这一行照样
 * 写进新文件；改名失败（文件被占用等）就退回继续追加原文件，宁可文件超一点也不丢日志。
 * @param {string} path - 日志路径。
 * @param {string} line - 已带时间戳的一行。
 * @returns {void}
 */
export function appendDebug(path, line) {
  const LIMIT = 256 * 1024 // 改这个值时，下面轮转说明里的「256KB」要一起改
  try {
    mkdirSync(dirname(path), { recursive: true })
    const existing = statSync(path, { throwIfNoEntry: false })
    if (existing !== undefined && existing.size > LIMIT && rotateDebugLog(path)) {
      // 轮转说明也进新文件：下次看日志的人得知道前面那段被挪到哪去了。
      appendFileSync(path, `${new Date().toISOString()} [info] [turn-gate] 日志超过 256KB，已轮转到 ${basename(path)}.1\n`, 'utf8')
    }
    appendFileSync(path, `${line}\n`, 'utf8')
  } catch {
    // 诊断日志写不出去，不影响判定。
  }
}

/**
 * 把写满的日志改名成 `<path>.1`，只留一份旧日志。
 * @param {string} path - 日志路径。
 * @returns {boolean} true 表示改名成功（调用方该在新文件里补一句轮转说明）。
 */
export function rotateDebugLog(path) {
  try {
    renameSync(path, `${path}.1`)
    return true
  } catch {
    // 被占用、权限不够之类：退回继续追加原文件 —— 宁可文件超一点，也不许丢日志。
    return false
  }
}

/**
 * 拼一条可交给 `agent.steer()` 的 UserMessage。
 *
 * 字段依据：`createUserMessage` 内部就是 `{ ...input, role: 'user', id: randomUUID() }`
 * 再 deepFreeze（dsh-llm/src/message.ts:221-250），而 `id` 的 MessageId 只是编译期
 * brand（dsh-brand/src/index.ts，`brandString` 直接 `return value`），运行时不校验
 * 格式。`source.kind` 用本包裸名，配 `form: 'notice'` + 单行 `summary` —— 这是内置
 * 插件注入合成的既定写法（dsh-plan-mode / dsh-tool-jobs / dsh-subagent /
 * dsh-repeat-tool-reminder / dsh-workspace-changes 六处一致）。
 * @param {string} text - 注入正文。
 * @param {string} summary - 一行摘要（会截到 120 字符）。
 * @returns {{ id: string, role: 'user', content: Array<{ type: 'text', text: string }>, source: { kind: string, form: 'notice', summary: string } }} UserMessage。
 */
export function createSteerMessage(text, summary) {
  return createNoticeMessage(text, summary, 'turn-gate')
}

/**
 * 造一条合成消息。`agent.steer()` 与 `agent.inject()` 共用这个形状。
 *
 * 字段依据 `dsh-llm/src/message.ts` 的 `createMessage`：只认 `id` / `role` /
 * `content` / `source`，`source.kind` 是自由字符串、`summary` 会截到 120 字符。
 * @param {string} text - 正文。
 * @param {string} summary - 一行摘要。
 * @param {string} [kind] - 来源标记，默认 `turn-gate`。
 * @returns {{ id: string, role: 'user', content: Array<{ type: 'text', text: string }>, source: { kind: string, form: 'notice', summary: string } }} UserMessage。
 */
export function createNoticeMessage(text, summary, kind = 'turn-gate') {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind, form: 'notice', summary: boundContextSummary(summary) },
  }
}

/**
 * 把账本简报排进本轮待注入的消息。
 *
 * 2026-12-03 凌晨改法：原来用 `agent.inject()` 直接塞收件箱，但 turn/start 是宿主
 * 发布 session append 时同步 emit 的，此刻再 append 会被拒；延后一个宏任务又落在
 * 本轮 claim 之后，模型已经读到「什么都没说」的那一步了。改成排队，等
 * `agent/pre-step` 并进 admitted messages —— 一定在 claim 之前。
 * @param {object} session - Session 实例。
 * @param {WeakMap<object, object>} ledgers - 会话 → 账本表。
 * @param {WeakMap<object, object>} states - 会话状态表。
 * @param {Function} log - 日志器。
 */
export function queueLedgerBrief(session, ledgers, states, log) {
  const entry = ledgers.get(session)
  if (entry === undefined) return

  const brief = renderBrief(entry.data)
  if (brief.length === 0) return

  stateFor(states, session).notices.push(
    createNoticeMessage(brief, `账本 ${entry.path}`, 'turn-gate-ledger'),
  )
  log('debug', `账本简报已排队（${brief.length} 字符）`)
}

/**
 * 把「证据过期」提醒排进本轮待注入的消息。
 *
 * 触发条件是上一轮改了文件、却没通过验证（`gate` 里记下 `staleNotice`）。不提醒的话，
 * 模型只会看到自己上一轮说过的「改好了」，于是下一轮继续复用一份过期的证据 ——
 * 方向.md:97 要求的「证据绑产物版本」在这里才真正闭合：产物变了，嘴上说的成绩也跟着失效。
 *
 * 排进队列就清掉 `staleNotice`：队列一定会被 pre-step 取走，留在状态里只会重复排。
 * @param {object} session - Session 实例。
 * @param {WeakMap<object, object>} states - 会话状态表。
 * @param {Function} log - 日志器。
 * @returns {void}
 */
export function queueStaleNotice(session, states, log) {
  const state = states.get(session)
  if (state === undefined || state.staleNotice === null) return

  const { turn, files } = state.staleNotice
  const shown = files.slice(0, 5).join('、')
  const more = files.length > 5 ? ` 等 ${files.length} 个文件` : ''
  const text = `[证据过期] 第 ${turn} 轮动过 ${shown}${more}，但那一轮没有通过验证。更早那次跑通的结果不再代表现在这一版 —— 要声明完成，先对当前内容重跑验证。`
  state.notices.push(createNoticeMessage(text, '证据过期，请重验', 'turn-gate-stale'))
  state.staleNotice = null
  log('debug', `证据过期提醒已排队（第 ${turn} 轮，${files.length} 个文件）`)
}

/**
 * 造一个永不外溢的日志器。
 *
 * 优先走 `ctx.logger`（cordis 内置服务，级别过滤由宿主决定）；拿不到就退到
 * console。`debug` 级别在无 logger 时静默丢弃，免得刷屏。
 *
 * 同时往 `debugPath` 追加一行纯文本 —— 宿主日志在 GUI 里翻不到，出问题时
 * 只剩这条路能看。落盘失败不影响任何功能。
 * @param {unknown} ctx - 插件上下文。
 * @param {string} [debugPath] - 自诊断日志路径，空则只走 logger。
 * @returns {(level: string, message: string, detail?: object) => void} 日志函数。
 */
export function makeLogger(ctx, debugPath) {
  return (level, message, detail) => {
    try {
      const suffix = detail === undefined ? '' : ` ${safeJson(detail)}`
      const line = `[turn-gate] ${message}${suffix}`
      const logger = ctx?.logger
      const write = logger !== null && typeof logger === 'object' ? logger[level] : undefined
      if (typeof write === 'function') {
        write.call(logger, line)
      } else if (level !== 'debug') {
        // eslint-disable-next-line no-console
        console.warn(line)
      }
      if (typeof debugPath === 'string' && debugPath.length > 0) {
        // 12-03 凌晨：落盘行原来不带级别，`findstr warn` 一条都捞不到 ——
        // 「留痕了」和「查得出来」是两件事。级别写在时间戳后面，按 `[warn]` 直接筛。
        appendDebug(debugPath, `${new Date().toISOString()} [${level}] ${line}`)
      }
    } catch {
      // 日志是诊断，不是功能。写不出去就算了。
    }
  }
}

/**
 * JSON 化诊断细节，坏值不抛。
 * @param {unknown} value - 任意值。
 * @returns {string} 序列化结果。
 */
export function safeJson(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return '[unserializable]'
  }
}

/**
 * 截一段文本进日志，够认出是哪句话即可。
 * @param {string} text - 原始文本。
 * @returns {string} 至多 80 字符的预览。
 */
export function preview(text) {
  if (typeof text !== 'string') return ''
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= 80 ? flat : `${flat.slice(0, 79)}…`
}
