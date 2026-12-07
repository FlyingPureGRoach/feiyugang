/**
 * 观测层：命令原文、语句拆分、宿主结果标记。
 *
 * 2026-12-07：加了这一层。原因不是判定逻辑不对，而是判定拿不到输入 ——
 * 旧证据记录里只有「哪个工具、成功没有、强弱」，没有命令原文、没有拆开的语句、
 * 没有宿主给的退出码标记。重放时只能猜「这条验证覆盖了什么」，猜不准就只能判
 * 人工复核（P1 缺口报告：282 条记录里 PASS 全部退回人工或 UNKNOWN）。
 *
 * **这一层只记账，不改变任何判定**：`deriveStatus`、`decide`、打回逻辑一个字节没动。
 * 记进来的字段（计划、规范 v2 §8.3）：
 * - `command`：命令原文（脱敏 + 截断 500 字）。
 * - `statements`：拆出来的每条语句，`executionState` 一律 `unknown` —— 宿主不提供
 *   逐语句执行结果，插件不能替它编一个「成功」。
 * - `hostResult`：宿主给的整条命令结果（`isError` + 从渲染文本里抠出的退出码标记）。
 *
 * 宿主的契约查实过（`@deepseek-ai/dsh-tool-pwsh/lib/index.js` 与
 * `@deepseek-ai/dsh-tools/lib/pipeline.js`）：
 * - `tool/result` 的 payload 是 `{ turn, step, message: {toolCallId, content, isError}, error?, meta? }`；
 * - 命令非零退出**不会**置 `isError`（只有 spawn 失败 / abort 才置），退出码只以
 *   `[exit code: N]` 文本标记的形式出现在 `content` 里；
 * - 一条命令只有一个总退出码，逐语句结果宿主根本不产生。
 */

import { extractCommand } from './judge-commands.js'

/** 命令原文的截断长度 —— 再长就存不下完整证据，也不该把整段脚本塞进 jsonl。 */
export const COMMAND_MAX_CHARS = 500

/** 敏感值：`password=xxx`、`token: xxx` 这类。只打码值，保留键名，复盘还能看出是哪种凭据。 */
const SECRET_PATTERN = /((?:password|passwd|pwd|token|secret|api[_-]?key)\s*[:=]\s*)([^\s;&|"']+)/gi

/** `Authorization: Bearer <token>` —— 上面那条只吃 `Bearer` 这个词，真正的令牌会被漏下。 */
const BEARER_PATTERN = /(bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi

/**
 * 敏感值打码。
 *
 * 不是安全审计级的脱敏（那是一整套东西），只挡住最容易被随手写进命令的凭据 ——
 * 证据文件在 `.dsh` 目录里，谁都能翻，别让它变成密码本。
 * @param {string} text - 命令原文。
 * @returns {string} 打码后的文本。
 */
export function redactCommand(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  return text
    .replace(SECRET_PATTERN, (_match, prefix) => `${prefix}<redacted>`)
    .replace(BEARER_PATTERN, (_match, prefix) => `${prefix}<redacted>`)
}

/**
 * 按 `&&` `||` `;` `|` 换行切成片段，引号里的连接符不切。
 *
 * 与 `judge-commands.js` 的 `isReadonlyCommand` 用同一组连接符，免得「判定时拆了、
 * 记账时没拆」两套口径。这里有引号感知：`pwsh -Command "a && b"` 是一句，不是两句。
 *
 * **片段分两种（2026-12-07 1.12.2）**：`|` 切出来的是「管道阶段（pipeline-stage）」，
 * 不是独立可执行的语句 —— 它单独跑没意义（`$out` 只有前半段里才有值）。以后接
 * 逐语句证据时，绝不能给管道阶段编一个独立执行结果。`&&`/`||`/`;`/换行切出来的
 * 才是真正的语句（`statement`）。
 * @param {string} text - 命令原文。
 * @returns {{ text: string, kind: 'statement' | 'pipeline-stage' }[]} 片段列表（已去空、去首尾空白）。
 */
export function splitSegments(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  const out = []
  let buffer = ''
  let quote = null
  /** 当前片段是管道阶段还是独立语句：只有 `|` 会把下一个片段标成阶段。 */
  let nextKind = 'statement'
  const flush = () => {
    const trimmed = buffer.trim()
    if (trimmed.length > 0) out.push({ text: trimmed, kind: nextKind })
    buffer = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== null) {
      buffer += char
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"' && index + 1 < text.length) {
        index += 1
        buffer += text[index]
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      buffer += char
      continue
    }
    const pair = text.slice(index, index + 2)
    if (pair === '&&' || pair === '||') {
      flush()
      nextKind = 'statement'
      index += 1
      continue
    }
    if (char === ';' || char === '\n' || char === '\r') {
      flush()
      nextKind = 'statement'
      continue
    }
    if (char === '|') {
      flush()
      // 管道后的片段是「阶段」，不是语句；下一个 `&&`/`;` 再把它重置回语句。
      nextKind = 'pipeline-stage'
      continue
    }
    buffer += char
  }
  flush()
  return out
}

/**
 * 按 `&&` `||` `;` `|` 换行切成语句文本（兼容旧调用方，丢掉了 kind）。
 * @param {string} text - 命令原文。
 * @returns {string[]} 语句列表（已去空、去首尾空白）。
 */
export function splitStatements(text) {
  return splitSegments(text).map(segment => segment.text)
}

/**
 * 把一条命令摊成可供重放的片段记录。
 *
 * `executionState` 固定 `unknown`、`exitCode` 固定 `null` —— 宿主没有逐语句结果，
 * 所以这里不推断。`kind` 区分「独立语句」与「管道阶段」：管道阶段单独执行没有
 * 意义，将来接逐语句证据时也不能给它编独立结果。
 * @param {string} text - 命令原文。
 * @returns {{ text: string, key: string, kind: 'statement' | 'pipeline-stage', executionState: 'unknown', exitCode: null }[]} 片段记录。
 */
export function describeStatements(text) {
  return splitSegments(text).map(segment => ({
    text: segment.text,
    // 去重键：同一句（空白归一）在同回合只算一次。
    key: segment.text.replace(/\s+/g, ' '),
    kind: segment.kind,
    executionState: 'unknown',
    exitCode: null,
  }))
}

/**
 * 命令进程层的结果（与工具调用层分开）。
 *
 * **语义（2026-12-07 1.12.2）**：
 * - `verifications[].ok` 只表示「宿主工具调用没报错」（`isError === false`），
 *   **不是**「命令执行成功」。`pwsh` 里 `Get-Content` 读到一半退出码 1，工具照样
 *   成功返回，`ok` 仍是 true —— 所以它不能当验证成功的凭据。
 * - `commandResult` 才是命令进程层：`[exit code: N]` 且 N≠0 → `failed`；
 *   工具报错（spawn 失败 / abort）→ `failed`；没有可读标记 → `unknown`（不猜）。
 * 判定层目前不读 `commandResult`（按「先把语义定义清楚、不动判定」的约定）；
 * 下一阶段接判定时，强验证必须再加一条 `commandResult !== 'failed'`。
 * @param {number | null} exitCode - 从宿主渲染文本抠出的退出码；看不出时 null。
 * @param {boolean} failed - 宿主报的工具级失败（`isError` 或带 `error`）。
 * @returns {'ok' | 'failed' | 'unknown'} 命令层结果。
 */
export function commandResultOf(exitCode, failed) {
  if (failed) return 'failed'
  if (exitCode === null) return 'unknown'
  return exitCode === 0 ? 'ok' : 'failed'
}

/**
 * 从工具结果的渲染文本里抠出退出码。
 *
 * 宿主契约（`dsh-tool-pwsh` 的 `renderPwshResult`）：干净退出 0 不加标记，非零才
 * 追加 `[exit code: N]`；被信号杀掉是 `[killed by signal: X]`；超时是
 * `[timed out after Nms]`。这里只认数字退出码，其余返回 `null`（看不清就是看不清）。
 * @param {unknown} content - `tool/result` 的 `message.content`（Content 块数组）。
 * @returns {{ exitCode: number | null, marker: string | null }} 退出码与命中的标记文本。
 */
export function exitMarkerOf(content) {
  if (!Array.isArray(content)) return { exitCode: null, marker: null }
  const text = content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
  const match = /\[exit code: (-?\d+)\]/.exec(text)
  if (match === null) {
    const killed = /\[killed by signal: ([^\]]+)\]/.exec(text)
    const timedOut = /\[timed out after \d+ms\]/.exec(text)
    const marker = killed !== null ? killed[0] : (timedOut !== null ? timedOut[0] : null)
    return { exitCode: null, marker }
  }
  return { exitCode: Number(match[1]), marker: match[0] }
}

/**
 * 拼一条可供重放的调用记录。
 *
 * `command` 只记**取出后的命令原文**（脱敏 + 截断），不是工具入参 JSON —— 入参
 * 由 `extractCommand` 统一拆解，取不到就显式写 `commandState: 'unknown'`，
 * 不塞整段 JSON 冒充命令。
 * @param {object} input - 输入。
 * @param {string} input.callId - 调用 id。
 * @param {string} input.tool - 工具名。
 * @param {number | null} input.startedAt - `tool/call` 到达的毫秒时间戳。
 * @param {unknown} input.args - 原始调用参数（对象或 JSON 字符串）。
 * @param {unknown} [input.content] - `tool/result` 的 `message.content`。
 * @param {boolean} input.isError - 宿主报的失败（spawn 失败 / abort，不含命令非零退出）。
 * @returns {object} 调用记录；命令取不到时也返回（带 `commandState: 'unknown'`）。
 */
export function describeCall(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const extracted = extractCommand(source.args)
  const { exitCode, marker } = exitMarkerOf(source.content)
  const hostResult = {
    isError: source.isError === true,
    exitCode,
    marker,
  }
  if (extracted.state !== 'ok') {
    // 显式 unknown：记录留着，命令一律不填 —— 宁可是空的，也不要把入参 JSON 当命令。
    return {
      callId: source.callId,
      tool: source.tool,
      startedAt: source.startedAt,
      commandState: extracted.state,
      command: null,
      truncated: false,
      statements: [],
      hostResult,
    }
  }
  const command = redactCommand(extracted.command)
  const truncated = command.length > COMMAND_MAX_CHARS
  const clipped = truncated ? `${command.slice(0, COMMAND_MAX_CHARS - 1)}…` : command
  return {
    callId: source.callId,
    tool: source.tool,
    startedAt: source.startedAt,
    commandState: 'ok',
    command: clipped,
    truncated,
    statements: describeStatements(clipped),
    hostResult,
  }
}
