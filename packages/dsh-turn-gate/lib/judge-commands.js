/**
 * dsh-turn-gate —— 工具调用与命令行文本的判定。
 *
 * 从 `judge.js` 拆出来（2026-12-05，878 行拆成 5 个子模块 + 门面）。
 * 拆的规矩没变：**只放纯函数与常量**，不 import cordis、不 import 裸包名、
 * 不 import node: 内置模块 —— 因此 `node --test` 能直接跑。
 * 外部要用的东西请从 `judge.js` 进，那里 re-export 了全部公开 API。
 */

import { DEFAULT_CONFIG } from './judge-config.js'

/**
 * 一次工具调用是否算「真验证」。
 * @param {unknown} toolName - `tool/call` 事件里的工具名。
 * @param {readonly string[]} [verificationTools] - 算验证的工具名清单。
 * @returns {boolean} 是否算验证动作。
 */
export function isVerificationCall(toolName, verificationTools = DEFAULT_CONFIG.verificationTools) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false
  const tools = Array.isArray(verificationTools) ? verificationTools : DEFAULT_CONFIG.verificationTools
  return tools.includes(toolName)
}

/**
 * 算「真检查」的命令特征：跑测试、构建、类型检查、语法检查。
 *
 * 为什么要多这一层：`pwsh` 只要退出码是 0 就算一条「验证动作」，可它可能是
 * `Get-ChildItem` —— 看一眼目录。改了代码又只跑了这个，门禁就说「验过了」，
 * 那是 2026-12-03 诊断里的 P0-1：**门禁在替一个没验实的回合背书**。
 *
 * 这一层不判断「这条命令验的是不是那个文件」（机器做不到，装作做到才是更大的谎），
 * 只分强弱：强验证 = 这类命令至少**可能**在检查那份代码；弱验证 = 只是跑了点什么。
 */
export const STRONG_COMMAND_TOKENS = Object.freeze([
  '--test', 'test-all', '.test.', 'test.mjs',
  // 只认「跑测试 / 跑构建」这两类，不认光秃秃的 `npm run` —— `npm run dev` 是起开发
  // 服务器，不是检查（2026-12-03 加这条时先写成了 `npm run`，测试当场抓出来）。
  'npm test', 'pnpm test', 'yarn test',
  'npm run test', 'npm run build', 'npm run lint', 'npm run check', 'npm run typecheck',
  'pnpm run test', 'pnpm run build', 'pnpm run lint',
  'yarn run test', 'yarn run build',
  'jest', 'vitest', 'mocha', 'pytest', 'unittest',
  'tsc', 'typecheck', 'type-check', 'eslint', 'lint', 'biome',
  'cargo check', 'cargo test', 'cargo build',
  'go build', 'go test', 'go vet',
  'dotnet build', 'dotnet test', 'msbuild', 'cmake --build', 'ninja',
  'node --check', '--check', 'make ',
])

/** 一看就知道没在检查代码的命令（只读）。整条命令全是这类，就不算验证。 */
export const READONLY_COMMAND_PATTERNS = Object.freeze([
  /^(?:ls|dir|cat|type|head|tail|more|less|echo|pwd|cd|where|which|whoami|hostname)\b/i,
  /^get-childitem\b/i,
  /^git\s+(?:status|log|diff|show|branch|remote|config|stash list)\b/i,
  /^(?:grep|rg|findstr|select-string|find)\b/i,
  /^(?:node|python|python3)\s+(?:-v|--version)\b/i,
  /^(?:test-path|get-content|select-object|format-table|out-string)\b/i,
])

/**
 * 命令行里出现这些，说明它在写文件 —— 即使调用的工具名不是 `write` / `edit`。
 *
 * 2026-12-03 诊断的 P0-2：`Set-Content` 写文件时 `changedFiles` 是空的，于是
 * 判定第一道闸 `files.length === 0` 直接放过。绕过门禁最省事的办法就是走这条路。
 */
export const SHELL_WRITE_TOKENS = Object.freeze([
  'set-content', 'add-content', 'out-file', 'new-item', 'remove-item', 'move-item',
  'copy-item', 'rename-item', 'clear-content', 'tee-object',
  'writealltext', 'writeallbytes', 'writealllines', 'appendfile', 'writefilesync',
  'rmdir ', 'del ', 'mv ', 'cp ', 'touch ', 'mkdir ', 'sed -i', 'rm -',
])

/**
 * 哪些工具的参数值得当「命令行」看。
 *
 * **这是 2026-12-03 turn=55 的教训**：1.4.10 为了抓 `dlt_run` 跑 cmd，把
 * `looksLikeShellWrite` 放开到「所有工具」。可 `commandTextOf` 兼容 JSON **字符串**
 * 参数（宿主有时就是这么传的），于是 `compress` 的 `content` 里只要写了一句
 * 「`Set-Content`、`>` 这类」，整段摘要就被当成命令扫，判成「这轮在命令行里写了文件」。
 * 结果：一个没跑任何命令、只是聊天的回合被门禁打回（turn=55，日志里 `命令行写=true`）。
 *
 * 收紧到「真正能起进程的工具」：只有这些的 `command` / `program` 才是命令。
 * `write` 的 `content` 是文件内容不是命令，永远不该进这个判定。
 */
export const SHELL_TOOL_NAMES = Object.freeze([
  'pwsh', 'powershell', 'dlt_run', 'cmd', 'bash', 'sh', 'shell', 'run_command',
])

/**
 * 从工具参数里取命令原文，并说明「到底取到没有」。
 *
 * **2026-12-07 的教训**：宿主真实传给 `tool/call` 的 `arguments` 是 JSON **字符串**
 * （`{"command":"..."}`），不是对象。1.12.1 之前 `commandTextOf` 对字符串原样返回，
 * 于是证据里 `command` 存成了整个入参 JSON，语句也就拆成了一条「整段 JSON」。
 * 判定层同样拿着这团 JSON 做子串匹配 —— strong 是碰巧命中的，只读判断会失真。
 *
 * 规则（只认顶层字段，不递归搜嵌套的 `command`）：
 * - 普通命令字符串（不以 `{` / `[` 开头）：原样返回 `ok`；
 * - JSON 字符串：解析成功再按对象处理；解析失败 / 解析结果不是对象：`unknown`，
 *   **绝不把这段 JSON 当命令去匹配**；
 * - 对象：顶层 `command` 是非空字符串就是 `ok`；`command` 存在但不是非空字符串
 *   （数字、空串、对象）：`unknown`；没有 `command` 时退到 `dlt_run` 那套顶层
 *   `program` + `args` 拼接，拼不出东西才是 `missing`。
 * @param {unknown} args - 调用参数，对象或 JSON 字符串都可能。
 * @returns {{ command: string, state: 'ok' | 'unknown' | 'missing' }} 命令原文与提取状态。
 */
export function extractCommand(args) {
  if (typeof args === 'string') {
    const trimmed = args.trim()
    if (trimmed.length === 0) return { command: '', state: 'missing' }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = parseArguments(trimmed)
      if (parsed === undefined || parsed === null || typeof parsed !== 'object') {
        return { command: '', state: 'unknown' }
      }
      return extractCommand(parsed)
    }
    return { command: args, state: 'ok' }
  }
  if (args === null || typeof args !== 'object') return { command: '', state: 'missing' }
  const direct = args.command
  if (typeof direct === 'string' && direct.trim().length > 0) return { command: direct, state: 'ok' }
  if (direct !== undefined) return { command: '', state: 'unknown' }
  // 没有顶层 command：认 dlt_run 那套顶层 program + args / arguments。
  const parts = []
  for (const key of ['cmd', 'script', 'program', 'target']) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0) parts.push(value)
  }
  const list = Array.isArray(args.args)
    ? args.args
    : (Array.isArray(args.arguments) ? args.arguments : null)
  // 2026-12-08 1.12.3：先拼成一段再 push —— 原先 `parts.push(list.join(' '))` 在 args
  // 为空数组时 push 了空串，最后 `join(' ')` 就多出一个尾空格（turn=16 的
  // `C:\__no_such_program__.exe ` 就是它）。空参数不占位。
  const argText = list === null ? '' : list.filter(item => typeof item === 'string').join(' ')
  if (argText.length > 0) parts.push(argText)
  const joined = parts.join(' ')
  return joined.trim().length > 0
    ? { command: joined, state: 'ok' }
    : { command: '', state: 'missing' }
}

/**
 * 从工具参数里抠出「命令长什么样」。
 *
 * 两种来源：`pwsh` 的 `command`、`dlt_run` 的 `program` + `args`。抠不出来返回空串，
 * 调用方按「看不清」处理 —— 判定层不许拿整段 JSON 当命令匹配。
 * @param {unknown} args - 调用参数，对象或 JSON 字符串都可能。
 * @returns {string} 归一化后的命令文本。
 */
export function commandTextOf(args) {
  return extractCommand(args).command
}

/**
 * 整条命令是不是「只读看看」。
 *
 * 按 `;` `&&` `||` 换行切成语句，**每一句**都落在只读模式里才算 —— 有一句看不出来，
 * 就当它不是纯只读（宁可承认看不清，也不要把 `cd x; node --test` 说成只读）。
 * @param {string} text - 命令文本。
 * @returns {boolean} 是否纯只读。
 */
function isReadonlyCommand(text) {
  const statements = text.split(/[;\n]|&&|\|\|/)
    .map(item => item.trim())
    .filter(item => item.length > 0)
  if (statements.length === 0) return false
  return statements.every(statement => READONLY_COMMAND_PATTERNS.some(pattern => pattern.test(statement)))
}

/**
 * 给一次验证调用分强弱。
 *
 * - `strong`：跑测试 / 构建 / 类型检查 / 语法检查。改了代码，只有它算真验过。
 * - `weak`：跑了命令，但看不出在检查这份改动（`node -e` 算这里）。
 * - `readonly`：纯粹看一眼（`Get-ChildItem`、`git status`、`cat`）。
 * @param {unknown} toolName - 工具名。
 * @param {unknown} args - 调用参数。
 * @param {readonly string[]} [verificationTools] - 算验证的工具名清单。
 * @returns {'strong' | 'weak' | 'readonly'} 强弱。
 */
export function classifyVerification(toolName, args, verificationTools = DEFAULT_CONFIG.verificationTools) {
  if (!isVerificationCall(toolName, verificationTools)) return 'readonly'
  // 构建工具本身就是一次编译，不需要再猜命令行。
  if (toolName === 'dlt_build') return 'strong'
  const text = commandTextOf(args)
  if (text.trim().length === 0) return 'weak'
  const lower = text.toLowerCase()
  if (STRONG_COMMAND_TOKENS.some(token => lower.includes(token))) return 'strong'
  return isReadonlyCommand(text) ? 'readonly' : 'weak'
}

/**
 * 这次调用有没有在写文件。
 *
 * 两条路：命令行里出现写文件动词，或者有重定向。`2>&1` 与 `>=` 不算重定向，
 * 否则几乎每条 PowerShell 命令都会被当成写文件。
 * @param {unknown} args - 调用参数。
 * @returns {boolean} 是否可能在写文件。
 */
export function looksLikeShellWrite(args) {
  const text = commandTextOf(args)
  if (text.length === 0) return false
  const lower = text.toLowerCase()
  if (SHELL_WRITE_TOKENS.some(token => lower.includes(token))) return true
  return /(?<![=<>])>{1,2}(?![&=>])/.test(text)
}

/**
 * 给一次工具调用算个「同不同一条命令」的凭据。
 *
 * 为什么需要：2026-12-02 那轮卡了 62 步，同一条 `node --test` 跑了十来遍，证据行里
 * 就攒出 27 条一模一样的 `pwsh 3 轮`。翻日志时看不出「这条命令跑了几遍、最后成没成」。
 * 按 工具名 + 参数 归并，跑多少遍都只占一条，次数记在 `count` 上。
 *
 * 参数按 JSON 原样比较：键序不同会被当成两条，这是刻意的保守 —— 宁可多记一条，
 * 也不要把两条真不一样的命令并成一条。
 * @param {string} toolName - 工具名。
 * @param {unknown} args - 调用参数（对象或 JSON 字符串都可能）。
 * @returns {string} 归并键。
 */
export function verificationKey(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  let body = ''
  if (typeof args === 'string') {
    body = args.trim()
  } else if (args !== null && typeof args === 'object') {
    try {
      body = JSON.stringify(args)
    } catch {
      body = ''
    }
  }
  return `${name}\u0000${body}`
}

/**
 * 把可能是 JSON 字符串的调用参数解开。解不出来返回 `undefined`，由调用方跳过。
 * @param {string} text - 原始参数文本。
 * @returns {unknown} 解析结果或 `undefined`。
 */
function parseArguments(text) {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}
