/**
 * 插件配置的形状与默认值。
 *
 * 这里用 standard-schema 的标准形状手写，而**不** import
 * `@deepseek-ai/schemastery`，理由有三条：
 *
 *   1. 宿主只认 `Config['~standard'].validate(raw)`（`cordis/src/fiber.ts:50-62`），
 *      它拿到 `{ value }` 就走，不关心是不是 schemastery 造的；
 *   2. 裸 node 跑测试时解析不到 `@deepseek-ai/schemastery`（那个包只装在 profile 的
 *      node_modules 里，靠链接路径才找得到），少一个依赖就少一类测试环境问题；
 *   3. 同项目的 `dsh-turn-gate` 也是这么写的，两个插件一致，好维护。
 *
 * 校验策略很宽松：任何字段写歪都**只回默认值**，绝不让配置错误演变成插件加载失败、
 * 连累整个 profile。真正的语义校验在 `./rules.js` 的 `compileRules()` 里 ——
 * 那边是逐条丢弃坏规则，保留好的。
 */

import { DEFAULT_STORE_PATH, DEFAULT_USAGE_PATH } from './store.js'

/**
 * 一条静态规则的规范形状。
 * @typedef {{ cwd: string, allow: string[], deny: string[] }} RuleConfig
 */

/**
 * 把一条规则抹平成规范形状（不校验 allow/deny 二选一，那是 compileRule 的活）。
 * @param {unknown} raw 原始条目
 * @returns {RuleConfig} 规范形状
 */
function normalizeRule(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const cwd = typeof source.cwd === 'string' ? source.cwd : ''
  const allow = Array.isArray(source.allow) ? source.allow.filter((item) => typeof item === 'string') : []
  const deny = Array.isArray(source.deny) ? source.deny.filter((item) => typeof item === 'string') : []
  return { cwd, allow, deny }
}

/**
 * 把宿主交来的原始配置抹平成可用形状。
 * @param {unknown} raw 补丁层里写的 `config`
 * @returns {{ rules: RuleConfig[], storePath: string, usagePath: string, askOnNewDirectory: boolean, askEverySession: boolean }} 规范配置
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const rules = Array.isArray(source.rules) ? source.rules.map(normalizeRule) : []
  const pickPath = (value, fallback) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback)
  const storePath = pickPath(source.storePath, DEFAULT_STORE_PATH)
  // 频次来源：turn-gate 的证据日志。设置页只拿它排序，读不到就全 0。
  const usagePath = pickPath(source.usagePath, DEFAULT_USAGE_PATH)
  const askOnNewDirectory = source.askOnNewDirectory !== false
  const askEverySession = source.askEverySession !== false
  return { rules, storePath, usagePath, askOnNewDirectory, askEverySession }
}

/**
 * 暴露给宿主的配置声明。`resolveConfig` 只要求：同步、无 `issues`、有 `value`。
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-tool-scope',
    /**
     * @param {unknown} value 原始配置
     * @returns {{ value: ReturnType<typeof normalizeConfig> }} 规范配置
     */
    validate(value) {
      return { value: normalizeConfig(value) }
    },
  },
}
