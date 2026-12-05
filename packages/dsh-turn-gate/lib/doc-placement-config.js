/**
 * 文档归属规则的配置读取。
 *
 * 规则一改就得动代码、升版本、重启 DSH —— 那等于把调参权锁进了发布流程。
 * 所以规则外置成 `~/.dsh/doc-placement.json`，改完下一轮就生效。
 *
 * 铁律是**坏输入不瘫**：配置写坏、路径读不到、规则写残，一律退回默认并留一条
 * 告警，绝不抛、也绝不悄悄变成「什么都不查」。
 *
 * 配置长这样（`~/.dsh/doc-placement.json`）：
 *
 * ```json
 * {
 *   "mode": "block",
 *   "rules": [
 *     { "id": "R1", "type": "line", "files": ["交接.md", "AGENT.md"] },
 *     { "id": "R3", "type": "detail", "files": ["#root-md"], "minLines": 6, "level": "warn" }
 *   ]
 * }
 * ```
 *
 * `rules` 是**整组替换**：写了就只用你写的，不跟内置合并（合并会让默认规则删不掉）。
 * 每条规则必填 `id` / `type` / `files`，其余字段缺了按 `type` 从内置规则抄。
 * `files` 认三种写法：文件名（`交接.md`）、目录（`knowledge-trees/`）、
 * `#root-md`（项目根目录下任意 md；README / CHANGELOG 这类约定文件除外）。
 */
import { readFileSync } from 'node:fs'

import { DEFAULT_RULES } from './doc-placement.js'

/** 配置文件名，落在 DSH 家目录下（`~/.dsh/`）。 */
export const CONFIG_FILE_NAME = 'doc-placement.json'

/** 三种模式：关掉 / 只记录 / 打回。 */
export const MODES = Object.freeze(['off', 'warn', 'block'])

/** 规则能救回来的最低要求：有 id、type 认得、files 是数组。其余字段缺了有兜底。 */
const RULE_TYPES = Object.freeze(['line', 'detail'])

/** 规则级别只认这两个；写别的按默认。 */
const LEVELS = Object.freeze(['block', 'warn'])

/**
 * 按类型取一份内置规则当模板。
 *
 * 外置 JSON 只写 `{ id, type, files }` 时，`verbs` / `minLines` 是空的 ——
 * 规则会静默地永不命中，比配错还难查。所以缺的字段从这里抄。
 */
const RULE_TEMPLATES = Object.freeze(
  Object.fromEntries(DEFAULT_RULES.map(rule => [rule.type, rule])),
)

/** 什么都没配时的样子。 */
export const DEFAULT_CONFIG = Object.freeze({
  mode: 'block',
  rules: DEFAULT_RULES,
  warnings: Object.freeze([]),
})

/**
 * 是不是「全是字符串」的数组（`verbs` / `excludes` 用）。
 * @param {unknown} value - 待判值。
 * @returns {boolean} 是否合格。
 */
function isStringArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * 把一条规则收拾到能用：清掉不合格的 `files` 项，缺的字段按 `type` 从内置规则抄。
 *
 * 判不合格的几条是 JSON 里真会写错的：`files` 写成字符串、写进数字、
 * `#root-md` 前后多打空格（这里不 trim —— 文件名带空格是合法的）、`level` 写 `error`。
 * @param {unknown} rule - JSON 里的一条规则。
 * @returns {{ rule: object | null, warnings: string[] }} 收拾好的规则（null = 跳过）与告警。
 */
function normalizeRule(rule) {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
    return { rule: null, warnings: ['不是对象，已跳过'] }
  }
  if (typeof rule.id !== 'string' || rule.id.length === 0) {
    return { rule: null, warnings: ['缺 id，已跳过'] }
  }
  if (!RULE_TYPES.includes(rule.type)) {
    return {
      rule: null,
      warnings: [`type 只能是 ${RULE_TYPES.join(' / ')}，写的是 ${JSON.stringify(rule.type)}，已跳过`],
    }
  }
  if (!Array.isArray(rule.files)) {
    return { rule: null, warnings: ['files 必须是数组，已跳过'] }
  }

  const warnings = []
  const files = rule.files.filter(file => typeof file === 'string' && file.length > 0)
  if (files.length !== rule.files.length) {
    warnings.push(`files 里有 ${rule.files.length - files.length} 项不是非空字符串，已丢掉`)
  }
  if (files.length === 0) {
    warnings.push('files 里一项能用的都没有，已跳过')
    return { rule: null, warnings }
  }

  const template = RULE_TEMPLATES[rule.type]
  const levelOk = LEVELS.includes(rule.level)
  if (rule.level !== undefined && !levelOk) {
    warnings.push(`level 只能是 ${LEVELS.join(' / ')}，按 ${template.level} 处理`)
  }
  const normalized = {
    ...rule,
    files,
    suggestedPath: typeof rule.suggestedPath === 'string' && rule.suggestedPath.length > 0
      ? rule.suggestedPath
      : template.suggestedPath,
    level: levelOk ? rule.level : template.level,
  }

  if (rule.type === 'line') {
    normalized.verbs = isStringArray(rule.verbs) ? rule.verbs : template.verbs
    normalized.excludes = isStringArray(rule.excludes) ? rule.excludes : template.excludes
    normalized.codeBlock = rule.codeBlock === 'check' ? 'check' : 'skip'
  } else {
    normalized.minLines = Number.isInteger(rule.minLines) && rule.minLines > 0
      ? rule.minLines
      : template.minLines
  }

  return { rule: normalized, warnings }
}

/**
 * 把配置对象收拾成「一定能用」的样子。
 * @param {unknown} raw - 从 JSON 解析出来的东西，可能完全不讲理。
 * @returns {{ mode: 'off' | 'warn' | 'block', rules: readonly object[], warnings: string[] }} 收拾后的配置。
 */
export function normalizeConfig(raw) {
  const warnings = []
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    warnings.push('doc-placement: 配置顶层不是对象，整份忽略')
  }

  let mode = DEFAULT_CONFIG.mode
  if (source.mode !== undefined) {
    if (MODES.includes(source.mode)) {
      mode = source.mode
    } else {
      warnings.push(`doc-placement: mode 只能是 ${MODES.join(' / ')}，写的是 ${JSON.stringify(source.mode)}，按 ${DEFAULT_CONFIG.mode} 处理`)
    }
  }

  let rules = DEFAULT_RULES
  if (source.rules !== undefined) {
    if (!Array.isArray(source.rules)) {
      warnings.push('doc-placement: rules 必须是数组，按内置规则处理')
    } else {
      const good = []
      source.rules.forEach((rule, index) => {
        const { rule: normalized, warnings: ruleWarnings } = normalizeRule(rule)
        for (const warning of ruleWarnings) warnings.push(`doc-placement: rules[${index}] ${warning}`)
        if (normalized !== null) good.push(normalized)
      })
      if (good.length === 0) {
        warnings.push('doc-placement: 过滤后一条规则都不剩，按内置规则处理')
      } else {
        rules = good
      }
    }
  }

  return { mode, rules, warnings }
}

/**
 * 读配置文件。
 * @param {string} filePath - 配置的绝对路径。
 * @param {(path: string) => string} [readFile] - 读文件的方式，注入进来是为了好测。
 * @returns {{ mode: 'off' | 'warn' | 'block', rules: readonly object[], warnings: string[] }} 配置。
 */
export function loadConfig(filePath, readFile = path => readFileSync(path, 'utf8')) {
  let text
  try {
    text = readFile(filePath)
  } catch (error) {
    // 第一次用还没建配置文件是正常的，不算问题；别的读失败要留痕。
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      return { ...DEFAULT_CONFIG }
    }
    const reason = error instanceof Error ? (error.code ?? error.message) : String(error)
    return { ...DEFAULT_CONFIG, warnings: [`doc-placement: 读不到配置（${reason}），用默认配置`] }
  }

  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ...DEFAULT_CONFIG, warnings: [`doc-placement: JSON 解析失败（${reason}），用默认配置`] }
  }

  return normalizeConfig(raw)
}
