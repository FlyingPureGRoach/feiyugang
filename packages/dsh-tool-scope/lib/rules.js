/**
 * dsh-tool-scope 的纯逻辑层。
 *
 * 这里只做三件事：归一化路径、编译用户规则、算出要交给
 * `ctx.tools.restrict()` 的过滤器。**刻意不 import 任何 cordis /
 * schemastery 包** —— 这样 `node --test` 能直接跑，也不受宿主版本变化影响。
 * 副作用（监听事件、调 restrict）全部在 ./index.js 里。
 */

/**
 * 把任意路径写成可比较的形式。
 *
 * 规则：
 *   - 反斜杠统一成斜杠，连续分隔符折叠成一个（开头的 UNC 双斜杠会还原）
 *   - 去掉尾部分隔符（根目录 `/` 保留）
 *   - 统一小写（Windows 路径大小写不敏感）
 * @param {unknown} value 原始路径
 * @returns {string} 归一化后的路径；非字符串或空串返回空串
 */
export function normalizePath(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '') return ''

  const isUnc = /^[\\/]{2}/.test(text)
  let path = text.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (isUnc) path = `/${path}`
  path = path.replace(/\/+$/, '')
  if (path === '') return '/'
  return path.toLowerCase()
}

/**
 * 两条路径是否指向同一处。空串永远不算相等。
 * @param {unknown} left 路径一
 * @param {unknown} right 路径二
 * @returns {boolean}
 */
export function isSamePath(left, right) {
  const a = normalizePath(left)
  const b = normalizePath(right)
  return a !== '' && a === b
}

/**
 * 子路径是否落在父路径之内（含相等）。
 *
 * 这是本插件的核心判定：会话目录必须**等于**规则 cwd，或位于其下。
 * 于是「规则的 cwd 写父目录」= 覆盖该目录下所有会话；
 * 反过来「规则的 cwd 写子目录、会话在更上层」不算命中。
 *
 * 边界靠分隔符判断，`E:\proj2` 不会误命中 `E:\proj`。
 * @param {unknown} child 更具体的路径（会话工作目录）
 * @param {unknown} parent 更宽泛的路径（规则 cwd）
 * @returns {boolean}
 */
export function isUnderOrEqual(child, parent) {
  const inner = normalizePath(child)
  const outer = normalizePath(parent)
  if (inner === '' || outer === '') return false
  if (inner === outer) return true
  // 根目录（`/`）以分隔符结尾，直接按前缀比。
  if (outer.endsWith('/')) return inner.startsWith(outer)
  return inner.startsWith(`${outer}/`)
}

/**
 * 归一化一组工具名：trim、丢掉空串与非字符串、按首次出现去重，保留用户顺序。
 *
 * 工具名本身大小写敏感（`read` 与 `Read` 是两个名字），这里不做大小写变换。
 * @param {unknown} value 原始数组
 * @returns {string[]} 干净的名字数组
 */
export function normalizeNames(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const names = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const name = entry.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

/**
 * 编译一条规则。失败不抛错，返回原因交给调用方静默丢弃 ——
 * 一条坏规则不该拖垮整个插件。
 *
 * `allow` 与 `deny` 必须二选一：两个都给、或两个都没给非空值，都判为无效。
 * 空数组按「没给」处理，因为 empty filter 会被 `ctx.tools.restrict()` 拒绝。
 * @param {unknown} raw 配置里的一条规则
 * @returns {{ ok: true, rule: Readonly<object> } | { ok: false, reason: string }}
 */
export function compileRule(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: '规则必须是对象' }
  }

  const cwd = normalizePath(raw.cwd)
  if (cwd === '') {
    return { ok: false, reason: 'cwd 必须是非空字符串' }
  }

  const allow = normalizeNames(raw.allow)
  const deny = normalizeNames(raw.deny)

  if (allow.length > 0 && deny.length > 0) {
    return { ok: false, reason: 'allow 与 deny 只能二选一' }
  }
  if (allow.length === 0 && deny.length === 0) {
    return { ok: false, reason: 'allow 与 deny 至少要给一个非空数组' }
  }

  const names = allow.length > 0 ? allow : deny
  return {
    ok: true,
    rule: Object.freeze({
      cwd,
      mode: allow.length > 0 ? 'allow' : 'deny',
      names: Object.freeze(names),
    }),
  }
}

/**
 * 批量编译规则，把有效/无效分开返回。
 * @param {unknown} raw 配置里的 rules
 * @returns {{ accepted: Readonly<object>[], rejected: { index: number, reason: string }[] }}
 */
export function compileRules(raw) {
  const accepted = []
  const rejected = []
  if (raw === undefined || raw === null) return { accepted, rejected }
  if (!Array.isArray(raw)) {
    rejected.push({ index: -1, reason: 'rules 必须是数组' })
    return { accepted, rejected }
  }

  raw.forEach((entry, index) => {
    const result = compileRule(entry)
    if (result.ok) accepted.push(result.rule)
    else rejected.push({ index, reason: result.reason })
  })
  return { accepted, rejected }
}

/**
 * 找出第一条覆盖该工作目录的规则（配置顺序优先）。
 *
 * 只取第一条是刻意的：多条 allow 规则若是叠加取交集，会让「可见工具」
 * 越来越窄且难以预期；「先命中先算」更好推理。见 README 的「未确认」。
 * @param {Readonly<object>[]} rules 已编译的规则
 * @param {unknown} cwd 会话工作目录
 * @returns {Readonly<object> | null} 命中的规则，或 null
 */
export function findMatch(rules, cwd) {
  const target = normalizePath(cwd)
  if (target === '' || !Array.isArray(rules)) return null
  for (const rule of rules) {
    if (rule !== null && typeof rule === 'object' && isUnderOrEqual(target, rule.cwd)) {
      return rule
    }
  }
  return null
}

/**
 * 把一条已编译的规则翻成 `ctx.tools.restrict()` 接受的过滤器。
 *
 * 返回 null 表示「没有可下的过滤器，什么都别做」——不允许产出空过滤器，
 * 因为 `restrict({})` 会抛错。
 * @param {Readonly<object> | null} rule 已编译的规则
 * @returns {{ allow: readonly string[] } | { deny: readonly string[] } | null}
 */
export function buildRestriction(rule) {
  if (rule === null || typeof rule !== 'object') return null
  if (!Array.isArray(rule.names) || rule.names.length === 0) return null
  if (rule.mode === 'allow') return { allow: rule.names }
  if (rule.mode === 'deny') return { deny: rule.names }
  return null
}
