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

/** 合法版本号：三段数字，两段都不许省。 */
const VERSION_FORMAT_RE = /^\d+\.\d+\.\d+$/

/**
 * 收工对账的错误码表。
 *
 * 一个码只回答两件事：哪里错了（`what`）、该怎么修（`fix`）。
 * 文案全放这里，`renderDutyNotice` 只管取，不再散落字符串。
 *
 * **顺序由 `CODE_ORDER` 固定**，不依赖对象键的遍历顺序 —— 同一组问题
 * 每次必须报成同一个顺序，否则测试与人的阅读都不可靠。
 */
export const CODES = {
  E1001: {
    what: '包的 CHANGELOG.md 缺这一版的段落',
    fix: '在 CHANGELOG.md 顶部加一段「## <版本> — <日期>」',
  },
  E1002: {
    what: '工作区交接.md 没提这个版本号',
    fix: '在交接.md 的状态表或最近改动里写上这一版',
  },
  E1003: {
    what: 'ledger.json 里没有这一版的记录',
    fix: '跑 tools\\bump.cjs 升版本，或手工追一条 { kind: \'change\', what: \'<包名> 升到 <版本>\' }',
  },
  E1004: {
    what: 'package.json 的 version 不是 x.y.z 格式',
    fix: '把 version 改成三段数字，例如 1.6.0（不要带 v、不要少段）',
  },
  E1005: {
    what: 'ledger.json 读不出来或不是合法 JSON',
    fix: '检查 ledger.json 是否被截断或有尾逗号，修成合法 JSON 再收工',
  },
  E1006: {
    what: '工作区的交接.md 读不到或不存在',
    fix: '确认交接.md 在项目根目录、文件名没写错',
  },
  E1007: {
    what: '包目录下没有 CHANGELOG.md 文件',
    fix: '在包目录建 CHANGELOG.md，并把当前版本写成第一段',
  },
}

/** 报码顺序：与编号一致，写死成数组，避免对象遍历顺序的变数。 */
export const CODE_ORDER = ['E1001', 'E1002', 'E1003', 'E1004', 'E1005', 'E1006', 'E1007']

/**
 * 从表里取一个码的完整文案。
 * @param {string} code - 码，如 `E1001`。
 * @returns {{ code: string, what: string, fix: string }} 带码的文案。
 */
function describe(code) {
  const entry = CODES[code]
  return { code, what: entry?.what ?? '', fix: entry?.fix ?? '' }
}

/**
 * 按固定顺序排列一组码。
 * @param {string[]} codes - 命中的码，顺序随意。
 * @returns {{ code: string, what: string, fix: string }[]} 排好序的文案。
 */
function orderedCodes(codes) {
  return CODE_ORDER.filter(code => codes.includes(code)).map(describe)
}

/**
 * 这个字段算不算「读不到」。
 *
 * 调用方读文件失败时传空串（`lib\index.js` 就是这么做的），所以空串与
 * 全是空白都当成「文件不在 / 读不出来」。
 * @param {unknown} text - 待判文本。
 * @returns {boolean} 是否为空。
 */
function isBlank(text) {
  return typeof text !== 'string' || text.trim().length === 0
}

/**
 * 这段文本是不是合法 JSON。
 * @param {string} text - 待判文本。
 * @returns {boolean} 是否合法。
 */
function isJson(text) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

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
 * @returns {{ version: string, missing: string[], checked: string[], codes: object[] }} 对账结果。
 *   `version` 为空串表示这个包没有版本号（不是 npm 包），`missing` 为空表示齐了；
 *   `codes` 是命中的错误码（含 what / fix），顺序见 `CODE_ORDER`。
 */
export function checkVersionDuty(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const version = packageVersion(source.packageJson)
  if (version.length === 0) return { version: '', missing: [], checked: [], codes: [] }

  // 版本号本身不是 x.y.z，拿它去比另外三处毫无意义 —— 只报这一条。
  if (!VERSION_FORMAT_RE.test(version)) {
    return { version, missing: [], checked: [], codes: [describe('E1004')] }
  }

  const missing = []
  const checked = []
  const hits = []

  // 包的 CHANGELOG 是「这一版改了什么」的第一现场，缺了等于没记。
  // 文件根本不在（调用方读失败传空串）与「在但没这一版」要分开报。
  checked.push('CHANGELOG.md')
  if (isBlank(source.changelog)) {
    hits.push('E1007')
    missing.push('CHANGELOG.md')
  } else if (!changelogHasVersion(source.changelog, version)) {
    hits.push('E1001')
    missing.push('CHANGELOG.md')
  }

  // 交接.md 是冷启动第二份文档，版本号没跟上就是「文档说旧的、实际是新的」。
  checked.push('交接.md')
  if (isBlank(source.handoff)) {
    hits.push('E1006')
    missing.push('交接.md')
  } else if (!mentionsVersion(source.handoff, version)) {
    hits.push('E1002')
    missing.push('交接.md')
  }

  // 账本是机器读的，缺了这条以后复盘就断了。坏 JSON 与「没这条记录」分开报。
  checked.push('ledger.json')
  if (isBlank(source.ledger) || !isJson(source.ledger)) {
    hits.push('E1005')
    missing.push('ledger.json')
  } else if (!ledgerHasVersion(source.ledger, version)) {
    hits.push('E1003')
    missing.push('ledger.json')
  }

  return { version, missing, checked, codes: orderedCodes(hits) }
}

/**
 * 老调用只给 `missing` 文件名时，反查成码。
 *
 * 新调用都带 `codes`，这张表只为「手工构造 result」的旧路径兜底。
 * 缺文件（E1007 / E1006 / E1005）在旧路径里分不出来，只能按「没跟上」算。
 */
const MISSING_TO_CODE = {
  'CHANGELOG.md': 'E1001',
  '交接.md': 'E1002',
  'ledger.json': 'E1003',
}

/**
 * 把对账结果说成一句人话。齐了返回 `null`。
 *
 * 文案全从 `CODES` 表里取；这里只负责把「整体结论、逐码明细、收尾叮嘱」
 * 排成三段，不再自带任何码的含义。
 * @param {{ version: string, missing: string[], codes?: object[] }} result - `checkVersionDuty` 的结果。
 * @param {string} label - 包名或目录名，用来点名。
 * @returns {string | null} 提醒文本。
 */
export function renderDutyNotice(result, label) {
  if (result === null || typeof result !== 'object') return null
  const version = typeof result.version === 'string' ? result.version : ''
  if (version.length === 0) return null
  const missing = Array.isArray(result.missing) ? result.missing : []
  const codes = Array.isArray(result.codes) && result.codes.length > 0
    ? result.codes
    : missing.map(name => MISSING_TO_CODE[name]).filter(Boolean).map(describe)
  if (missing.length === 0 && codes.length === 0) return null
  const name = typeof label === 'string' && label.length > 0 ? label : '这个包'

  const headline = missing.length > 0
    ? `[版本对账] ${name} 已经是 ${version}，但${missing.join('、')}还没跟上。`
    : `[版本对账] ${name} 的版本号「${version}」不能直接用。`
  const lines = codes.map(item => ` - [${item.code}] ${item.what} —— ${item.fix}`)
  const tail = missing.length > 0
    ? '五步只走了前四步 —— 补完这几处再算收工。'
    : '先把这个版本号改对，再对后面的账。'
  return [headline, ...lines, tail].join('\n')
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
