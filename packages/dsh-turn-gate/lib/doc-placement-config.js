/**
 * 文档归属规则的配置读取。
 *
 * 规则一改就得动代码、升版本、重启 DSH —— 那等于把调参权锁进了发布流程。
 * 所以规则外置成 `~/.dsh/doc-placement.json`，改完下一轮就生效。
 *
 * 铁律是**坏输入不瘫**：配置写坏、路径读不到、规则写残，一律退回默认并留一条
 * 告警，绝不抛、也绝不悄悄变成「什么都不查」。
 */
import { readFileSync } from 'node:fs'

import { DEFAULT_RULES } from './doc-placement.js'

/** 配置文件名，落在 DSH 家目录下（`~/.dsh/`）。 */
export const CONFIG_FILE_NAME = 'doc-placement.json'

/** 三种模式：关掉 / 只记录 / 打回。 */
export const MODES = Object.freeze(['off', 'warn', 'block'])

/** 规则能救回来的最低要求：有 id、type 认得、files 是数组。其余字段缺了有兜底。 */
const RULE_TYPES = Object.freeze(['line', 'detail'])

/** 什么都没配时的样子。 */
export const DEFAULT_CONFIG = Object.freeze({
  mode: 'block',
  rules: DEFAULT_RULES,
  warnings: Object.freeze([]),
})

/**
 * 一条规则是否够用。
 * @param {unknown} rule - 待判的规则对象。
 * @returns {boolean} 是否可用。
 */
function isValidRule(rule) {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) return false
  if (typeof rule.id !== 'string' || rule.id.length === 0) return false
  if (!RULE_TYPES.includes(rule.type)) return false
  return Array.isArray(rule.files)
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
        if (isValidRule(rule)) {
          good.push(rule)
          return
        }
        warnings.push(`doc-placement: rules[${index}] 缺 id / type / files，已跳过`)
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
