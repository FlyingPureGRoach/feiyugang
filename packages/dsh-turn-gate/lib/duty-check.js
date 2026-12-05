/**
 * dsh-turn-gate —— 收工时对版本号「六处」做一遍对账。
 *
 * **为什么是提醒不是闸门。** 2026-12-02 的审计就是从「文档说 1.0.1、实际 1.3.0、
 * 没人知道哪个是真的」长出来的。可它不该拦回合：漏改一处交接不会让代码变坏，
 * 拦下来只会逼人删内容。所以这里只回答「哪几处没跟上」，说一句就收。
 *
 * **只查改过 dsh_plugins 的回合。** 别的回合没有版本号可对，天天提醒等于噪音。
 *
 * 查三处（不是六处）：测试数要跑测试才知道，代价太大；`V1.1.0.md` 是「按批改」
 * 的快照，本来就不跟着每次改动走。剩下三处一读就有确定答案，不会猜错。
 *
 * 纯函数 + 只读，不写任何东西。
 */

/** 版本号在 `package.json` 里长什么样。 */
const VERSION_RE = /"version"\s*:\s*"([^"]+)"/i

/**
 * 从包的 `package.json` 文本里抠版本号。
 * @param {string} text - `package.json` 的文本。读失败时传空串。
 * @returns {string} 版本号，抠不出来就是空串。
 */
export function packageVersion(text) {
  if (typeof text !== 'string') return ''
  const matched = VERSION_RE.exec(text)
  return matched === null ? '' : matched[1].trim()
}

/**
 * `CHANGELOG.md` 顶部有没有这个版本的那一段。
 *
 * 认 `## 1.5.2` 与 `## 1.5.2 — 2026-12-05` 两种写法。**不认 `###`**：那是段内小节，
 * 不是版本。
 * @param {string} text - `CHANGELOG.md` 的文本。
 * @param {string} version - 版本号。
 * @returns {boolean} 是否有这一段。
 */
export function changelogHasVersion(text, version) {
  if (typeof text !== 'string' || typeof version !== 'string' || version.length === 0) return false
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^##\\s*v?${escaped}(?![\\d.])`, 'm').test(text)
}

/**
 * 某个文本里提没提到这个版本号。
 *
 * 用词边界而不是 `includes`：「1.5.2」会命中「11.5.2」与「1.5.20」，
 * 那两种都是别的版本。
 * @param {string} text - 待查文本。
 * @param {string} version - 版本号。
 * @returns {boolean} 是否提到。
 */
export function mentionsVersion(text, version) {
  if (typeof text !== 'string' || typeof version !== 'string' || version.length === 0) return false
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\d.])v?${escaped}(?![\\d.])`).test(text)
}

/**
 * `ledger.json` 里有没有这个版本的记录。
 *
 * 账本是一行一条的 JSON 数组，记的是「什么时候把哪个包改到了哪一版」。
 * 解析失败当没有 —— 宁可多提醒一句，不要因为一个坏文件整条功能哑掉。
 * @param {string} text - `ledger.json` 的文本。
 * @param {string} version - 版本号。
 * @returns {boolean} 是否已有记录。
 */
export function ledgerHasVersion(text, version) {
  if (typeof text !== 'string' || typeof version !== 'string' || version.length === 0) return false
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  // 三种形状都认：裸数组、{ records: [] }、本项目 ledger.json 的 { log: [] }。
  const rows = Array.isArray(parsed)
    ? parsed
    : ([parsed?.records, parsed?.log].find(candidate => Array.isArray(candidate)) ?? [])
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bumpPattern = new RegExp(`升到\\s*v?${escaped}(?![\\d.])`)
  return rows.some(row => {
    if (row === null || typeof row !== 'object') return false
    if (String(row.version ?? '') === version || String(row.to ?? '') === version) return true
    // tools\bump.cjs 追进账本的是 { kind: 'change', what: '<包名> 升到 <版本>' } ——
    // 既没有 version 也没有 to。不认它，账本这一项永远判缺（12-05 真机第一次跑就撞上了）。
    return bumpPattern.test(String(row.what ?? ''))
  })
}

/**
 * 对一遍账，返回还差哪几处。
 *
 * 输入全是「已经读出来的文本」，这个函数不碰文件系统 —— 读盘留在调用方，
 * 这样它能在测试里直接跑，也能在别的插件里复用。
 * @param {object} input - 输入。
 * @param {string} input.packageJson - 包的 `package.json` 文本。
 * @param {string} [input.changelog] - 包的 `CHANGELOG.md` 文本。
 * @param {string} [input.handoff] - 工作区 `交接.md` 文本。
 * @param {string} [input.ledger] - `ledger.json` 文本。
 * @returns {{ version: string, missing: string[], checked: string[] }} 对账结果。
 *   `version` 为空串表示这个包没有版本号（不是 npm 包），`missing` 为空表示齐了。
 */
export function checkVersionDuty(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const version = packageVersion(source.packageJson)
  if (version.length === 0) return { version: '', missing: [], checked: [] }

  const missing = []
  const checked = []

  // 包的 CHANGELOG 是「这一版改了什么」的第一现场，缺了等于没记。
  checked.push('CHANGELOG.md')
  if (!changelogHasVersion(source.changelog, version)) missing.push('CHANGELOG.md')

  // 交接.md 是冷启动第二份文档，版本号没跟上就是「文档说旧的、实际是新的」。
  checked.push('交接.md')
  if (!mentionsVersion(source.handoff, version)) missing.push('交接.md')

  // 账本是机器读的，缺了这条以后复盘就断了。
  checked.push('ledger.json')
  if (!ledgerHasVersion(source.ledger, version)) missing.push('ledger.json')

  return { version, missing, checked }
}

/**
 * 把对账结果说成一句人话。齐了返回 `null`。
 * @param {{ version: string, missing: string[] }} result - `checkVersionDuty` 的结果。
 * @param {string} label - 包名或目录名，用来点名。
 * @returns {string | null} 提醒文本。
 */
export function renderDutyNotice(result, label) {
  if (result === null || typeof result !== 'object') return null
  const version = typeof result.version === 'string' ? result.version : ''
  const missing = Array.isArray(result.missing) ? result.missing : []
  if (version.length === 0 || missing.length === 0) return null
  const name = typeof label === 'string' && label.length > 0 ? label : '这个包'
  return `[版本对账] ${name} 已经是 ${version}，但${missing.join('、')}还没跟上。`
    + '\n五步只走了前四步 —— 补完这几处再算收工。'
}

/**
 * 从本回合改过的文件里挑出「改过哪些自维护包」。
 *
 * 只看 `dsh_plugins\<包名>\` 这一层的出现，包内改了几个文件都算同一个包。
 * @param {unknown} changedFiles - 本回合改过的路径。
 * @param {string} [pluginsDirName] - 放自维护包的目录名，默认 `dsh_plugins`。
 * @returns {string[]} 去重后的包目录名，按出现顺序。
 */
export function touchedPackages(changedFiles, pluginsDirName = 'dsh_plugins') {
  const files = Array.isArray(changedFiles) ? changedFiles : []
  const dir = typeof pluginsDirName === 'string' && pluginsDirName.length > 0 ? pluginsDirName : 'dsh_plugins'
  // 正斜杠化再比：宿主给的路径是反斜杠，测试里常写正斜杠。
  const marker = `/${dir}/`
  const seen = []
  for (const file of files) {
    if (typeof file !== 'string') continue
    const normalized = file.replace(/\\/g, '/')
    const at = normalized.toLowerCase().indexOf(marker.toLowerCase())
    if (at === -1) continue
    // 包名取 marker 之后的第一段，再往下的都算包内文件。
    const rest = normalized.slice(at + marker.length)
    const name = rest.split('/')[0]
    if (name.length === 0) continue
    if (!seen.includes(name)) seen.push(name)
  }
  return seen
}
