/**
 * 记忆文件 —— 哪个目录被定成了哪一档。
 *
 * 存在的理由：插件不该把「主人的选择」藏在自己的 yml 里。那是安装配置，主人
 * 不会去翻。这份 json 放在 .dsh 下面，一个文件管所有目录，主人随时能打开看、
 * 能拿记事本改。坏了也不怕：解析失败就当空文件，全部目录回到「没配过 → 全开」。
 *
 * 纯逻辑，零宿主依赖 —— fs 由调用方注入，方便在测试里喂假数据。
 */

/** 默认位置。宿主按 profile 走，这个路径对所有工作区通用。 */
export const DEFAULT_STORE_PATH = 'C:\\Users\\user\\.dsh\\tool-scope.json'

/** 频次默认来源：turn-gate 的证据日志，本机唯一一份逐回合工具调用记录。 */
export const DEFAULT_USAGE_PATH = 'C:\\Users\\user\\.dsh\\turn-gate.jsonl'

/** 当前文件格式版本。将来改结构时靠它迁移。 */
export const STORE_VERSION = 1

/**
 * 把一个路径压成可比较的键。
 *
 * Windows 路径大小写不敏感、正反斜杠混用、尾斜杠可有可无 —— 三种写法指向同一
 * 个目录时，必须是同一个键，否则主人换个写法进来就会被再问一遍。
 *
 * @param {unknown} value 原始路径
 * @returns {string} 规范化后的键；非字符串返回空串
 */
export function pathKey(value) {
  if (typeof value !== 'string') return ''
  return value
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()
}

/** 全局禁用名单最多收这么多条 —— 防手改文件塞进海量名字拖慢每次工具调用。 */
export const MAX_DISABLED = 512

/**
 * 造一个空记忆。解析失败、文件不存在都退到这里。
 * @returns {{
 *   version: number,
 *   dirs: Record<string, { preset: string, decidedAt: string }>,
 *   disabled: string[],
 * }}
 */
export function emptyStore() {
  return { version: STORE_VERSION, dirs: {}, disabled: [] }
}

/**
 * 清洗禁用名单：只留非空字符串、trim、去重，最多 MAX_DISABLED 条，按名字排序。
 * @param {unknown} value 原始字段
 * @returns {string[]} 清洗后的名单
 */
export function cleanDisabled(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  for (const item of value) {
    if (seen.size >= MAX_DISABLED) break
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name.length === 0 || name.length > 200) continue
    seen.add(name)
  }
  return [...seen].sort((a, b) => a.localeCompare(b))
}

/**
 * 解析文件内容。**永不抛错**：文件被手改坏了，最坏结果是回到「什么都没配过」，
 * 那意味着全开 —— 一个安全的方向。
 *
 * 返回空记忆是安全的，但**不等于没事**：档位记忆整份丢了，主人下一次进来会发现
 * 「我明明选过」。所以解析失败的原因交给 `onProblem` 递出去，由调用方喊一声。
 * 这个模块零宿主依赖，自己不碰 logger。
 *
 * @param {string} text 文件原文
 * @param {(what: string, error: unknown) => void} [onProblem] 解析失败时的回调
 * @returns {{ version: number, dirs: Record<string, { preset: string, decidedAt: string }> }} 解析结果
 */
export function parseStore(text, onProblem) {
  const store = emptyStore()
  if (typeof text !== 'string' || text.trim().length === 0) return store

  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    // 回到空记忆是个安全方向，但「档位记忆整份丢了」不能静默 —— 原因交给调用方出声，
    // 这里只负责不抛错、不让会话变坏。
    if (typeof onProblem === 'function') onProblem('不是合法的 JSON', error)
    return store
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return store

  // 全局禁用名单：可选字段，旧文件没有它 —— 当空名单，不影响原有档位记忆。
  store.disabled = cleanDisabled(raw.disabled)

  const dirs = raw.dirs
  if (dirs === null || typeof dirs !== 'object' || Array.isArray(dirs)) return store

  for (const [dir, entry] of Object.entries(dirs)) {
    const preset = typeof entry === 'string'
      ? entry
      : (entry !== null && typeof entry === 'object' ? entry.preset : undefined)
    if (typeof preset !== 'string' || preset.length === 0) continue

    const decidedAt = (entry !== null && typeof entry === 'object' && typeof entry.decidedAt === 'string')
      ? entry.decidedAt
      : ''
    store.dirs[dir] = { preset, decidedAt }
  }

  return store
}

/**
 * 序列化成好读的 json。给人改的文件，缩进两格、按目录名排序 —— 主人打开能扫。
 * @param {{ dirs: Record<string, { preset: string, decidedAt: string }> }} store 记忆
 * @returns {string} 文件内容
 */
export function serializeStore(store) {
  const dirs = {}
  const keys = Object.keys(store?.dirs ?? {}).sort((a, b) => a.localeCompare(b))
  for (const key of keys) dirs[key] = store.dirs[key]

  return JSON.stringify({ version: STORE_VERSION, dirs, disabled: cleanDisabled(store?.disabled) }, null, 2) + '\n'
}

/**
 * 查这个目录被定成了哪一档。
 * @param {{ dirs: Record<string, { preset: string }> }} store 记忆
 * @param {unknown} cwd 会话工作目录
 * @returns {string | undefined} 档位 id；没配过就是 undefined
 */
export function lookupPreset(store, cwd) {
  const key = pathKey(cwd)
  if (key.length === 0) return undefined

  for (const [dir, entry] of Object.entries(store?.dirs ?? {})) {
    if (pathKey(dir) !== key) continue
    if (typeof entry?.preset === 'string' && entry.preset.length > 0) return entry.preset
  }

  return undefined
}

/**
 * 记下这个目录的选择，返回**新的**记忆对象（不改原对象，方便调用方替换）。
 *
 * 同目录已有记录时覆盖 —— 主人随时可以改主意，后来者说了算。
 *
 * @param {{ dirs: Record<string, { preset: string, decidedAt: string }> }} store 原记忆
 * @param {unknown} cwd 会话工作目录
 * @param {unknown} presetId 档位 id
 * @param {string} decidedAt ISO 时间戳
 * @returns {{ dirs: Record<string, { preset: string, decidedAt: string }> }} 新记忆
 */
export function rememberPreset(store, cwd, presetId, decidedAt) {
  const dirs = { ...(store?.dirs ?? {}) }
  const raw = typeof cwd === 'string' ? cwd.trim() : ''
  if (raw.length === 0) return { dirs }

  const key = pathKey(raw)

  // 已有的同一目录（换了写法）先摘掉，避免一条目录两条记录。
  for (const existing of Object.keys(dirs)) {
    if (pathKey(existing) === key) delete dirs[existing]
  }

  dirs[raw.replace(/[/\\]+$/, '')] = {
    preset: String(presetId),
    decidedAt: typeof decidedAt === 'string' ? decidedAt : '',
  }

  return { ...(store ?? {}), version: STORE_VERSION, dirs, disabled: cleanDisabled(store?.disabled) }
}

/**
 * 读全局禁用名单。
 * @param {{ disabled?: string[] } | undefined} store 记忆
 * @returns {string[]} 禁用名单（已清洗）
 */
export function lookupDisabled(store) {
  return cleanDisabled(store?.disabled)
}

/**
 * 设置全局禁用名单，返回**新的**记忆对象（不改原对象）。
 * @param {object} store 原记忆
 * @param {unknown} names 工具名数组
 * @returns {object} 新记忆
 */
export function rememberDisabled(store, names) {
  return {
    ...(store ?? {}),
    version: STORE_VERSION,
    dirs: { ...(store?.dirs ?? {}) },
    disabled: cleanDisabled(names),
  }
}

/**
 * 读文件。不存在、没权限、读一半坏了 —— 一律回到空记忆，不抛错。
 *
 * 「文件不存在」是预期内的（第一次用、主人删了记忆想重来）→ 静默。
 * 「读不出来」不是预期内的：权限、IO、文件被占用都算，结果是每个目录都回到
 * 「没配过 → 全开」，功能会悄悄不工作 —— 交给 `onProblem` 出声。
 *
 * @param {{ readFileSync: Function, existsSync?: Function }} fs node:fs
 * @param {string} path 文件路径
 * @param {(what: string, error: unknown) => void} [onProblem] 读失败时的回调
 * @returns {{ version: number, dirs: object }} 记忆
 */
export function loadStore(fs, path, onProblem) {
  try {
    if (typeof fs?.existsSync === 'function' && !fs.existsSync(path)) return emptyStore()
    const text = fs.readFileSync(path, 'utf8')
    return parseStore(text, onProblem)
  } catch (error) {
    // 文件不存在上面已经先挡掉了，能走到这里是权限 / IO 这类故障：读不出来 = 档位全丢。
    if (typeof onProblem === 'function') onProblem('读不出来', error)
    return emptyStore()
  }
}

/**
 * 写文件。失败只返回 false —— 写不进去最多是下次再问一遍，不该让会话变坏。
 * @param {{ writeFileSync: Function, mkdirSync?: Function }} fs node:fs
 * @param {string} path 文件路径
 * @param {object} store 记忆
 * @returns {boolean} 是否写成功
 */
export function saveStore(fs, path, store) {
  try {
    if (typeof fs?.mkdirSync === 'function') {
      const dir = path.replace(/[/\\][^/\\]+$/, '')
      if (dir.length > 0) fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(path, serializeStore(store), 'utf8')
    return true
  } catch {
    // 写不进去最多是下次再问一遍，不该让会话变坏 —— 返回 false，调用方会喊一声。
    return false
  }
}
