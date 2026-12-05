/**
 * dsh-turn-gate —— 本回合动了哪些文件、读过哪些文件。
 *
 * 从 `judge.js` 拆出来（2026-12-05，878 行拆成 5 个子模块 + 门面）。
 * 拆的规矩没变：**只放纯函数与常量**，不 import cordis、不 import 裸包名、
 * 不 import node: 内置模块 —— 因此 `node --test` 能直接跑。
 * 外部要用的东西请从 `judge.js` 进，那里 re-export 了全部公开 API。
 */

/** 算「代码」的扩展名。改过这些文件的回合，光跑一次命令不足以判 PASS。 */
/** 不看扩展名、按文件名认的配置：改一行就可能换掉整个运行行为。 */
const CONFIG_FILE_NAMES = Object.freeze(['package.json', 'tsconfig.json'])

export const CODE_FILE_EXTENSIONS = Object.freeze([
  '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx',
  '.py', '.ps1', '.psm1', '.bat', '.cmd', '.sh',
  '.cs', '.cpp', '.c', '.h', '.hpp', '.java', '.kt',
  '.go', '.rs', '.rb', '.php', '.lua', '.swift', '.dart', '.scala',
  '.vue', '.svelte', '.yml', '.yaml', '.gradle', '.sql',
])

/** 宣称句子在记录里保留多少字。够看出说了什么，又不至于把整段回复抄进日志。 */
export const CLAIM_MAX_CHARS = 200

/**
 * 认得「改文件」的工具名。
 *
 * 只认 write / edit 是不够的：`office_edit_docx`、`dlt_run` 跑脚本都能改盘上的东西。
 * 漏认的代价不是「少记一条」，而是 `collectChangedFiles` 返回空数组，而空数组在
 * `carryFrom` 里会被当成「这轮没改任何池内文件」→ 凭空沿用上一轮的 PASS。
 * 所以宁可多认几个名字。
 *
 * 2026-12-03 又补了 `office_fill_docx_template`（按模板生成 docx）和
 * `office_convert`（格式转换）—— 两个都会落新文件，原先不在名单里。
 * **加工具时的规矩：先问它会不会落文件，会就加。多列只是让判定更严，漏了就是假绿。**
 */
const FILE_WRITING_TOOLS = Object.freeze([
  'write',
  'edit',
  'office_edit_docx',
  'office_edit_xlsx',
  'office_edit_pptx',
  'office_write_docx',
  'office_write_xlsx',
  'office_write_pptx',
  'office_fill_docx_template',
  'office_convert',
])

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

/**
 * 从本回合的工具调用里挑出被改过的文件。
 *
 * 只看 `write` / `edit` 的 `arguments.file_path` —— `read` / `grep` / `glob`
 * 同样带 `file_path`，但那是读，不是改。
 *
 * `arguments` 两种形态都收：宿主事件里多半是已经解析好的对象，但测试和
 * 转发链路上也见过 JSON 字符串。字符串解不出来就当没改过，不抛。
 * @param {unknown} toolCalls - 本回合的调用，每项至少可能是 `{ name, arguments }`。
 * @returns {string[]} 去重后的文件路径，按出现顺序。
 */
export function collectChangedFiles(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  const seen = []
  for (const call of toolCalls) {
    if (call === null || typeof call !== 'object') continue
    const name = typeof call.name === 'string' ? call.name : ''
    if (!FILE_WRITING_TOOLS.includes(name)) continue
    const args = typeof call.arguments === 'string' ? parseArguments(call.arguments) : call.arguments
    if (args === null || typeof args !== 'object') continue
    // 参数名跟着工具走：write / edit 是 `file_path`，office 系是 `path`，
    // 转换 / 套模板这类是 `output` / `output_path` / `dest`。认窄了等于没认 ——
    // 2026-12-03 补 `office_convert` 时才发现只认前两个，后三个全漏。
    const candidates = ['file_path', 'path', 'output', 'output_path', 'dest']
    let rawPath = ''
    for (const key of candidates) {
      if (typeof args[key] === 'string' && args[key].trim() !== '') {
        rawPath = args[key]
        break
      }
    }
    const filePath = rawPath.trim()
    if (filePath.length === 0) continue
    if (!seen.includes(filePath)) seen.push(filePath)
  }
  return seen
}

/**
 * 判断一条路径算不算「代码」。
 * @param {string} filePath - 文件路径。
 * @returns {boolean} 是否代码文件。
 */
export function isCodeFile(filePath) {
  const lower = filePath.toLowerCase()
  // 光看扩展名会漏掉「改一行就变行为」的配置：`package.json` 换个依赖版本、
  // `tsconfig.json` 改个 target，跑起来完全是另一回事，可它们都不是代码扩展名。
  // 2026-12-03 补：这两类文件名单独认。
  const configTail = CONFIG_FILE_NAMES.find(name => lower === name || lower.endsWith(`/${name}`) || lower.endsWith(`\\${name}`))
  if (configTail !== undefined) return true
  return CODE_FILE_EXTENSIONS.some(ext => lower.endsWith(ext))
}

/** 认得「读过」的工具名。`grep` 用的是 `path`，`read` 用的是 `file_path`。 */
export const FILE_READING_TOOLS = Object.freeze(['read', 'grep'])

/**
 * 从本回合的调用里挑出被 `read` / `grep` 摸过的路径。
 *
 * 这是「验证对象对不对」的一半：改完文件得回头看一眼，确认那段真在里面。
 * 2026-12-02 那次「我说写了、其实没写」就是这么漏的——那回合跑的是查 BOM，
 * 压根没碰被我宣称改动的那份文件。
 * @param {unknown} toolCalls - 本回合的调用。
 * @returns {string[]} 去重后的路径，按出现顺序。
 */
export function collectCheckedTargets(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  const seen = []
  for (const call of toolCalls) {
    if (call === null || typeof call !== 'object') continue
    const name = typeof call.name === 'string' ? call.name : ''
    if (!FILE_READING_TOOLS.includes(name)) continue
    const args = typeof call.arguments === 'string' ? parseArguments(call.arguments) : call.arguments
    if (args === null || typeof args !== 'object') continue
    const raw = name === 'grep' ? args.path : args.file_path
    const target = typeof raw === 'string' ? raw.trim() : ''
    if (target.length === 0) continue
    if (!seen.includes(target)) seen.push(target)
  }
  return seen
}

/** Windows 路径归一：斜杠方向与大小写都不该让同一个文件变成两个。 */
function normalizePath(value) {
  return value.replace(/\\/g, '/').toLowerCase()
}

/**
 * 看过的路径里有没有命中改过的文件。
 *
 * 不做「目录包含」推断：`grep` 的 `path` 常常是个目录，那时无法确知命中的是哪个文件，
 * 宁可判成没命中（更严），也不假放行。
 * @param {string[]} checkedTargets - `collectCheckedTargets` 的结果。
 * @param {string[]} changedFiles - `collectChangedFiles` 的结果。
 * @returns {boolean} 是否有交集。
 */
export function verifiedSameTarget(checkedTargets, changedFiles) {
  const changed = Array.isArray(changedFiles) ? changedFiles : []
  const checked = Array.isArray(checkedTargets) ? checkedTargets : []
  if (changed.length === 0 || checked.length === 0) return false
  const pool = new Set(changed.map(item => (typeof item === 'string' ? normalizePath(item) : '')))
  return checked.some(item => typeof item === 'string' && pool.has(normalizePath(item)))
}
