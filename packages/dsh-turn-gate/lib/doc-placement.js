/**
 * 文档归属核验器 —— 判断一份 Markdown 里有没有「写错位置」的内容。
 *
 * 它是核验器，不是审查器：只回答三件事 ——
 *   1. 这里是不是历史流水（R1）；
 *   2. 这里是不是不该放在规矩文件里的操作细节（R2）；
 *   3. 这些内容该挪去哪。
 * 不评价知识够不够、排查全不全。
 *
 * 纯函数：不读文件系统、不读配置、不碰 ctx。规则由调用方传进来，
 * 默认用 {@link DEFAULT_RULES}；外置配置走 `checkPlacement(file, content, loadConfig(路径))`，
 * 这里只认 `config.rules`，读文件的活留给 `doc-placement-config.js`。
 */

/**
 * R1 认的「行首日期」：`- **2026-12-04**`、`2026-12-04`、`2026/12/4`、`2026年12月4日` 都算。
 * **必须锚在行首** —— 行内引用（「见 2026-12-03 那条」）不算流水。
 */
const LINE_START_DATE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:20\d{2})[-/年]\d{1,2}[-/月]\d{1,2}/

/**
 * 表格形态的流水：`| 2026-11-21 | 选题确认 | … |`，日期是**第一格**。
 *
 * 1.5.2 补的。旧判据只认行首 `- 日期` 与裸日期，表格行首是竖线，一律漏判 ——
 * 毕业项目的 `交接.md` 里那张 24 行的「## 已完成」表就是这么躲过去的。
 * 这种行**不要求**出现完成态动词：第一格是日期，基本只有历史记录表会这么写。
 */
const TABLE_ROW_START_DATE = /^\s*\|\s*(?:\*\*)?(?:20\d{2})[-/年]\d{1,2}[-/月]\d{1,2}/

/** R1 认的完成态动词。收得窄一点：宁可漏认，不要误伤。 */
const R1_VERBS = Object.freeze([
  '改成', '修好', '修了', '上线', '装了', '装好', '删掉', '删了',
  '提交', '重建', '重写', '补齐', '回滚', '换成', '跑通',
])

/**
 * R1 排除词：出现任一个就放行。
 *
 * 光看「日期 + 完成态动词」会把未来的、否定的、带条件的句子全当成流水 ——
 * `下次提交代码时检查`、`不要改成旧版本`、`修好之前先不要上线` 三条都含动词，
 * 但一条都不是历史。排除词先判、命中即放行，比事后收窄动词表可靠。
 */
const R1_EXCLUDES = Object.freeze([
  '不要', '别', '未', '还没', '先不', '下次', '待', '计划', '准备', '之前', '是否', '要不要',
])

/** 完整 .NET 静态调用：`[System.IO.File]::`、`[IO.File]::`、`[Text.Encoding]::`、`[Math]::`。 */
const DOTNET_CALL = /\[(?:System|IO|Text|Math|Diagnostics|Collections)\.[A-Za-z]/

/** `Add-Type` 也算「在文档里写可执行代码」。 */
const ADD_TYPE = /\bAdd-Type\b/

/** Windows 绝对路径：任意盘符，或 UNC 共享。 */
const ABSOLUTE_PATH = /[A-Za-z]:[\\/]|\\\\[A-Za-z0-9._-]+[\\/]/

/** Markdown 围栏（``` 或 ~~~，带不带语言标注都算）。 */
const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/

/**
 * 社区约定文件：README / LICENSE / CHANGELOG 这类本来就该写「怎么跑」，
 * 拿 R2 去管它们只会逼人删掉安装说明。小写比较。
 */
const NON_DOC_BASENAMES = Object.freeze([
  'readme.md',
  'license.md',
  'changelog.md',
  'contributing.md',
  'security.md',
  'code_of_conduct.md',
  'authors.md',
  'notice.md',
])

/**
 * 内置规则。缺省用这份；外置 `~/.dsh/doc-placement.json` 配了 rules 就整组替换
 * （规则结构见 `doc-placement-config.js`）。
 */
export const DEFAULT_RULES = Object.freeze([
  Object.freeze({
    id: 'R1',
    type: 'line',
    // R1 只管两份「跟着每次改动走」的文件：规矩与进度。知识树里的日期是
    // `### [2026/8/27] 标题` 那种 leaf 格式，本来就是正规写法；扫描真实文件时
    // `knowledge-trees/index.md` 就因此误报过两条，所以不把树纳进来。
    files: Object.freeze(['交接.md', 'AGENT.md']),
    verbs: R1_VERBS,
    excludes: R1_EXCLUDES,
    // R1 查块外：树里举例子写流水，是教学示例，不是流水。
    codeBlock: 'skip',
    suggestedPath: 'logs/',
    level: 'block',
  }),
  Object.freeze({
    id: 'R2',
    type: 'detail',
    // 同样只管规矩与进度两份。操作手册（`TOOLS.md`）、版本快照（`V1.1.0.md`）
    // 本来就该写命令块 —— 扫真实文件时这两份各被误报 4 处和 1 处。
    // `#root-md`（根目录任意 md）留给规则外置时按需启用。
    files: Object.freeze(['AGENT.md', '交接.md']),
    minLines: 4,
    suggestedPath: 'knowledge-trees/',
    level: 'block',
  }),
])

/**
 * 路径是否落在规则的管辖范围。
 * @param {readonly string[]} patterns - 文件名（`交接.md`）、目录（`knowledge-trees/`）或特殊标记（`#root-md`）。
 * @param {string} filePath - 待判路径，正反斜杠都收。
 * @returns {boolean} 是否管辖。
 */
function pathMatches(patterns, filePath) {
  const normalized = filePath.replace(/\\/g, '/')
  const base = normalized.split('/').pop()
  return patterns.some(pattern => {
    // 外置 JSON 里写了数字、null 之类不是字符串的项：当没写，别让 endsWith 抛。
    if (typeof pattern !== 'string' || pattern.length === 0) return false
    if (pattern === '#root-md') {
      if (normalized.includes('/') || !normalized.toLowerCase().endsWith('.md')) return false
      return !NON_DOC_BASENAMES.includes(normalized.toLowerCase())
    }
    if (pattern.endsWith('/')) {
      return normalized === pattern.slice(0, -1) || normalized.includes(`/${pattern}`) || normalized.startsWith(pattern)
    }
    return base === pattern || normalized === pattern || normalized.endsWith(`/${pattern}`)
  })
}

/**
 * 标出所有围栏代码块占的行号区间（含围栏行本身）。
 * 未闭合的围栏按「一直到文件末尾」算 —— 宁可少查几行，也别把示例当流水。
 * @param {readonly string[]} lines - 按行切好的全文。
 * @returns {[number, number][]} `[起, 止]` 行下标区间（0 基，闭区间）。
 */
function fencedBlockRanges(lines) {
  const ranges = []
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (!FENCE.test(lines[index])) continue
    if (start < 0) {
      start = index
    } else {
      ranges.push([start, index])
      start = -1
    }
  }
  if (start >= 0) ranges.push([start, lines.length - 1])
  return ranges
}

/**
 * 某个位置是否落在行内反引号里（引述，不是让人跟着敲）。
 * @param {string} text - 整行。
 * @param {number} index - 字符下标。
 * @returns {boolean} 是否在反引号内。
 */
function insideBackticks(text, index) {
  return (text.slice(0, index).split('`').length - 1) % 2 === 1
}

/**
 * 跑 `type: 'line'` 的规则：逐行看。
 * @param {object} rule - 规则。
 * @param {string} content - 全文。
 * @returns {object[]} 命中项。
 */
function checkLineRule(rule, content) {
  const lines = content.split(/\r?\n/)
  const skip = rule.codeBlock === 'skip' ? fencedBlockRanges(lines) : []
  const verbs = Array.isArray(rule.verbs) ? rule.verbs : []
  const excludes = Array.isArray(rule.excludes) ? rule.excludes : []
  const found = []
  lines.forEach((text, index) => {
    if (skip.some(([from, to]) => index >= from && index <= to)) return
    const tableRow = TABLE_ROW_START_DATE.test(text)
    if (!tableRow && !LINE_START_DATE.test(text)) return
    if (excludes.some(word => text.includes(word))) return
    // 表格第一格是日期，本身就是「历史记录表」的强信号，不再要求完成态动词。
    if (!tableRow && !verbs.some(verb => text.includes(verb))) return
    found.push({
      rule: rule.id,
      line: index + 1,
      text: text.trim(),
      suggestedPath: rule.suggestedPath,
      level: rule.level,
    })
  })
  return found
}

/**
 * 跑 `type: 'detail'` 的规则：找「不该写在文档里的操作细节」。
 *
 * 两条路：
 *   1. **块外裸写**的完整 .NET 调用 / `Add-Type` —— 包在反引号里算引述，放行；
 *   2. **围栏块内**正文 ≥ `minLines` 行，且出现绝对路径或 .NET 调用。
 * 四空格缩进块不查：`AGENT.md` 的「开新项目」就是那种，上线不该先打回自己。
 * @param {object} rule - 规则。
 * @param {string} content - 全文。
 * @returns {object[]} 命中项。
 */
function checkDetailRule(rule, content) {
  const lines = content.split(/\r?\n/)
  const ranges = fencedBlockRanges(lines)
  const minLines = Number.isInteger(rule.minLines) ? rule.minLines : 4
  const found = []

  const push = (lineIndex, text) => {
    found.push({
      rule: rule.id,
      line: lineIndex + 1,
      text: text.trim(),
      suggestedPath: rule.suggestedPath,
      level: rule.level,
    })
  }

  // 1) 块外裸写的可执行调用。
  lines.forEach((text, index) => {
    if (ranges.some(([from, to]) => index >= from && index <= to)) return
    const match = DOTNET_CALL.exec(text) ?? ADD_TYPE.exec(text)
    if (match === null) return
    if (insideBackticks(text, match.index)) return
    push(index, text)
  })

  // 2) 围栏块：正文够长且带绝对路径 / 可执行调用。
  for (const [from, to] of ranges) {
    const body = lines.slice(from + 1, to)
    if (body.length < minLines) continue
    const hit = body.some(line => ABSOLUTE_PATH.test(line) || DOTNET_CALL.test(line) || ADD_TYPE.test(line))
    if (!hit) continue
    push(from, lines[from])
  }

  return found
}

/**
 * 豁免路径：这些地方本来就该写流水 / 操作细节，核验器一眼都不看。
 *
 * 缺了「工作区变动记录.md」，那条规定「只往里加、别删、别整理」的纪律就自相矛盾 ——
 * 它必然是流水。`specs/` 是一次性方案，`_archive_*` 是归档，`feiyugang/` 是镜像。
 */
const EXEMPT_PATHS = Object.freeze([
  // 旧结构留下的指路页：标准已改用 logs/，这份不再当流水容器，但老工作区还留着它。
  /^工作区变动记录\.md$/,
  // 新结构：一天一个文件、只往后加 —— 它整份都该是流水。
  /(?:^|\/)logs\//,
  /(?:^|\/)specs\//,
  /(?:^|\/)_archive_/,
  /(?:^|\/)feiyugang\//,
])

/**
 * 路径是否整份豁免。
 * @param {string} normalized - 已把反斜杠换成斜杠的路径。
 * @returns {boolean} 是否豁免。
 */
function isExempt(normalized) {
  return EXEMPT_PATHS.some(pattern => pattern.test(normalized))
}

/**
 * 把第三个参数收成规则数组。
 *
 * 收三种写法：
 *   1. 规则数组（老写法，`checkTurnDocs` 用的就是它）；
 *   2. `loadConfig()` 的返回值 —— 这样「外置 JSON → 判定」只有一条路，
 *      调用方不用自己从 `config` 里掏 `rules`；
 *   3. 其它（显式 null、数字、没有 `rules` 的对象）一律当「没有规则」返回空数组。
 *      别退回内置 —— 调用方明说了不用规则，替他做主反而会把空数组当成「全查」。
 *      参数**不传**时才用内置，那由默认参数管。
 * @param {unknown} rules - 调用方给的东西。
 * @returns {readonly object[]} 规则数组。
 */
function resolveRules(rules) {
  if (Array.isArray(rules)) return rules
  if (rules !== null && typeof rules === 'object' && Array.isArray(rules.rules)) return rules.rules
  return []
}

/**
 * 核验一份 Markdown。
 * @param {string} filePath - 文件路径（相对工作区，用来匹配 `files` 和豁免表）。
 * @param {string} content - 文件全文。
 * @param {readonly object[] | { rules: readonly object[] }} [rules] - 规则列表，也可以是
 *   `loadConfig()` 的返回值（只读它的 `rules`）；缺省用 {@link DEFAULT_RULES}。
 * @returns {{ rule: string, line: number, text: string, suggestedPath: string, level: 'block' | 'warn' }[]} 违规项。
 */
export function checkPlacement(filePath, content, rules = DEFAULT_RULES) {
  if (typeof filePath !== 'string' || filePath.length === 0) return []
  if (typeof content !== 'string') return []

  const list = resolveRules(rules)
  const normalized = filePath.replace(/\\/g, '/')
  if (!normalized.toLowerCase().endsWith('.md')) return []
  if (isExempt(normalized)) return []

  const findings = []
  for (const rule of list) {
    if (rule === null || typeof rule !== 'object') continue
    if (!Array.isArray(rule.files) || !pathMatches(rule.files, filePath)) continue
    if (rule.type === 'line') findings.push(...checkLineRule(rule, content))
    if (rule.type === 'detail') findings.push(...checkDetailRule(rule, content))
  }
  return findings
}
