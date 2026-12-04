/**
 * 项目维护日志（Project Maintenance Log）—— 纯逻辑，不许 import 任何宿主模块。
 *
 * 2026-12-02 晚从「项目账本」改造而来。原来那张卡里有「手里这格 / 待办」，跟任务树
 * 抢同一件事，两边必然对不上。现在只记三样：
 *
 *   - 目标（主人说，不许模型改）
 *   - 不能碰的规矩（主人说，不许模型改）
 *   - 一条条发生过什么（机器记事实，人补理由）
 *
 * 任务规划交回任务树。日志是「回头看」用的，不是「往前排」用的。
 *
 * 四条规矩（写死在实现里，别在别处放宽）：
 *   1. 日志坏掉了不许抛错整份作废 —— 字段级兜底，能救多少救多少。
 *   2. 每条日志必须说清「发生了什么」；没 `what` 的条目不是日志，是噪音。
 *   3. 只认认识的字段，脏字段一律丢掉 —— 日志是长期文件，别让它长成杂物间。
 *   4. 注入给模型的简报只给「目标 + 规矩 + 最近几条」，不给整本日志 ——
 *      否则日志自己会变成新的长上下文。
 */

export const LEDGER_NAME = 'ledger.json'
export const LEDGER_VERSION = 2

/** 日志最多留这么多条，老的滚出去。 */
export const LOG_KEEP = 200

/** 简报里最多列几条最近记录。 */
export const BRIEF_RECENT = 5

/** 简报里最多列几条否决记录。 */
export const BRIEF_MAX_REJECTED = 5

/** 认识的日志类型。不认识的归 `change`，不丢这条。 */
export const LOG_KINDS = ['change', 'done', 'decision', 'reject', 'verify']

/** 简报里理由最多这么多字 —— 再长就截，一条别挤爆一屏。 */
const MAX_WHY = 40

/** 一条日志的「发生了什么」最多这么多字。脏数据进门时就挡掉，别等渲染时再截。 */
const MAX_WHAT = 160

/** 简报里的目标最多这么多字 —— 目标可以写得很长，简报只给一眼。 */
const MAX_OBJECTIVE = 120

export function emptyLedger(project) {
  return {
    version: LEDGER_VERSION,
    project: typeof project === 'string' ? project : '',
    objective: '',
    constraints: [],
    log: [],
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

function normalizeKind(value) {
  const text = asText(value).trim().toLowerCase()
  return LOG_KINDS.includes(text) ? text : 'change'
}

/**
 * 把一条外来记录洗成日志条目。缺 `what` 的返回 `null`（不收）。
 *
 * 只留白名单字段：`at` / `kind` / `what` / `why` / `files` / `verification` / `turn`。
 * 别处的字段进不来 —— 日志是长期文件，脏字段留着就是下一个人的负担。
 * @param {unknown} raw - 外来记录。
 * @returns {object|null} 洗干净的条目。
 */
function normalizeEntry(raw) {
  const item = asObject(raw)
  if (item === undefined) return null

  const rawWhat = asText(item.what).trim()
  if (rawWhat.length === 0) return null

  const entry = {
    at: asText(item.at).trim() || new Date().toISOString(),
    kind: normalizeKind(item.kind),
    // 2026-12-02 深：`what` 原来不截，一条写 500 字简报就跟着长 520 字符，每轮都往
    // 模型收件箱里塞一份（第三方审查 P1）。脏数据进门时就挡掉。
    what: clip(rawWhat, MAX_WHAT),
  }

  const why = asText(item.why).trim()
  if (why.length > 0) entry.why = why

  // 2026-12-02 深：单个字符串也算一个文件（迁移老数据时 `changed: 'router.ts'` 就长这样），
  // 顺手 trim —— `'  a.md  '` 原样留着，比较路径时对不上（第三方审查 P1 / P2）。
  const files = (Array.isArray(item.files) ? item.files : [item.files])
    .filter(file => typeof file === 'string' && file.trim().length > 0)
    .map(file => file.trim())
  if (files.length > 0) entry.files = files

  const verification = asText(item.verification).trim()
  if (verification.length > 0) entry.verification = verification

  if (Number.isFinite(item.turn)) entry.turn = item.turn

  return entry
}

/**
 * 把 1.x 那份「任务卡」摊平成日志条目。
 *
 * `evidence` → `change`；`rejected` → `reject`；`done` → `done`（原 `evidence` 字段
 * 改叫 `verification`）；`current` 留一条「当时手里这格」，别把上下文抹掉。
 * `pending` 直接丢 —— 待办归任务树。
 * @param {object} source - 1.x 的原始对象。
 * @returns {object[]} 日志条目。
 */
function migrateV1(source) {
  const out = []

  for (const raw of asArray(source.evidence)) {
    const item = asObject(raw)
    if (item === undefined) continue
    // 2026-12-02 深：1.2.0 的 `mergeEvidence` 把文件列表写在 `changed`，
    // 字段名对不上就跑成噪音，补一层兼容（第三方审查 P1）。
    const files = asArray(item.files).length > 0 ? item.files : item.changed
    const what = asText(item.what).trim()
    // 老数据也可能只写了文件没写 `what`；有文件就兜一句，别整条丢掉。
    const entry = normalizeEntry({
      ...item,
      files,
      what: what.length > 0 ? what : describeFiles(files),
    })
    if (entry !== null) out.push(entry)
  }

  for (const raw of asArray(source.rejected)) {
    const item = asObject(raw)
    if (item === undefined) continue
    const entry = normalizeEntry({ ...item, kind: 'reject' })
    if (entry !== null) out.push(entry)
  }

  for (const raw of asArray(source.done)) {
    const item = asObject(raw)
    if (item === undefined) continue
    const entry = normalizeEntry({ ...item, kind: 'done', verification: item.evidence })
    if (entry !== null) out.push(entry)
  }

  const current = asObject(source.current)
  if (current !== undefined) {
    const objective = asText(current.objective).trim()
    const acceptance = asArray(current.acceptance)
      .map(item => asText(item).trim())
      .filter(item => item.length > 0)
    if (objective.length > 0) {
      // 它不是一次变更，是一句历史快照 —— 标成 `decision`，简报里就不会混进「最近改了什么」。
      // 验收标准是真信息，丢了就永久没了，塞进 `why` 一起迁走（第三方审查 P1）。
      const entry = normalizeEntry({
        kind: 'decision',
        what: `（1.x 迁移）当时手里这格：${objective}`,
        why: acceptance.length > 0 ? `验收：${acceptance.join('；')}` : '',
      })
      if (entry !== null) out.push(entry)
    }
  }

  return out
}

/**
 * 把文件列表兜成一句「发生了什么」。迁移老数据时缺 `what` 用。
 * @param {unknown} files - 字符串或字符串数组。
 * @returns {string} 一句话；没文件时返回空串。
 */
function describeFiles(files) {
  const list = (Array.isArray(files) ? files : [files])
    .filter(file => typeof file === 'string' && file.trim().length > 0)
  if (list.length === 0) return ''
  return list.length === 1 ? `改了 ${list[0].trim()}` : `改了 ${list.length} 个文件`
}

/**
 * 读一份维护日志。任何情况下都不抛：坏 json、数组、标量、undefined 一律给 `null`，
 * 字段类型不对时各自兜底 —— 某个字段写坏了，不该连累其他字段。
 *
 * 1.x 的账本也能读，自动摊平成日志（见 {@link migrateV1}）。
 * @param {unknown} text - 文件内容。
 * @returns {object|null} 维护日志；读不了返回 `null`。
 */
export function parseLedger(text) {
  if (typeof text !== 'string') return null

  const trimmed = text.trim()
  if (trimmed.length === 0) return null

  let raw
  try {
    raw = JSON.parse(trimmed)
  } catch {
    return null
  }

  const source = asObject(raw)
  if (source === undefined) return null

  const version = Number.isFinite(source.version) ? source.version : LEDGER_VERSION
  const base = {
    version: LEDGER_VERSION,
    project: asText(source.project),
    objective: asText(source.objective),
    constraints: asArray(source.constraints).filter(item => typeof item === 'string'),
    log: [],
  }

  const readLog = () => Array.isArray(source.log)
    ? source.log.map(normalizeEntry).filter(entry => entry !== null)
    : []

  // 2026-12-02 深：先判版本，再判 `log` 数组。原来只要有 `log` 键就提前 return，
  // `version < 2` 那半句永远轮不到，`{version:1, log:[], evidence:[...]}` 的 evidence 会静默丢光（第三方审查 P1）。
  const looksV1 = version < LEDGER_VERSION || ['current', 'rejected', 'done', 'pending', 'evidence']
    .some(key => key in source)

  if (looksV1) {
    // 既迁移老字段，也保留已经写好的 log —— 手写的空壳 `"log": []` 不该把迁移结果顶掉。
    base.log = readLog().concat(migrateV1(source)).slice(-LOG_KEEP)
  } else {
    base.log = readLog().slice(-LOG_KEEP)
  }

  return base
}

export function serializeLedger(ledger) {
  return JSON.stringify(ledger, null, 2)
}

/**
 * 往日志末尾追加一条。返回**新对象**，不改传进来的那份。
 *
 * 缺 `what`、传进来的不是对象 —— 都当没这回事，只回一份浅拷贝。
 * 超过 {@link LOG_KEEP} 条时从头滚出去。
 * @param {object} ledger - 维护日志。
 * @param {unknown} record - 要记的事。
 * @returns {object} 新的维护日志。
 */
export function appendLog(ledger, record) {
  const source = asObject(ledger)
  if (source === undefined) return ledger

  const log = asArray(source.log).slice()
  const entry = normalizeEntry(record)
  if (entry !== null) log.push(entry)

  return { ...source, version: LEDGER_VERSION, log: log.slice(-LOG_KEEP) }
}

/** 时间戳只显示「月-日」，简报里不必带四位年份。 */
function shortAt(value) {
  const text = asText(value).trim()
  if (text.length === 0) return ''
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text)
  if (iso !== null) return `${iso[2]}-${iso[3]}`
  return text.slice(0, 10)
}

function clip(text, max) {
  const value = asText(text).trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 把一条日志压成一行：`12-02 改了什么（为什么）`。 */
function describeEntry(entry) {
  const at = shortAt(entry.at)
  const what = clip(asText(entry.what), MAX_WHAT)
  const why = asText(entry.why)
  const head = at.length > 0 ? `${at} ${what}` : what
  return why.length > 0 ? `${head}（${clip(why, MAX_WHY)}）` : head
}

/**
 * 一句话概括给模型看的那一小屏。空日志返回空串 —— 没东西就别占系统提示。
 *
 * 只给：目标、不能碰的规矩、最近几条、试过不行的。
 * 「最近」里不含否决记录（它们单独占一行），免得同一句出现两遍。
 * @param {object} ledger - 维护日志。
 * @returns {string} 简报正文。
 */
export function renderBrief(ledger) {
  const source = asObject(ledger)
  if (source === undefined) return ''

  const objective = asText(source.objective).trim()
  const constraints = asArray(source.constraints)
    .filter(item => typeof item === 'string' && item.trim().length > 0)
  const log = asArray(source.log)
    .map(asObject)
    .filter(entry => entry !== undefined)

  const recent = log.filter(entry => entry.kind !== 'reject').slice(-BRIEF_RECENT)
  const rejected = log.filter(entry => entry.kind === 'reject').slice(-BRIEF_MAX_REJECTED)

  if (objective.length === 0 && constraints.length === 0 && recent.length === 0 && rejected.length === 0) {
    return ''
  }

  const lines = []
  const project = asText(source.project)
  lines.push(project.length > 0 ? `[维护日志] ${project}` : '[维护日志]')
  if (objective.length > 0) lines.push(`目标：${clip(objective, MAX_OBJECTIVE)}`)
  if (constraints.length > 0) lines.push(`不能碰：${constraints.join(' / ')}`)

  if (recent.length > 0) {
    lines.push('最近：')
    for (const entry of recent) lines.push(`- ${describeEntry(entry)}`)
  }

  if (rejected.length > 0) {
    // 2026-12-02 深：原来只列 `what`。理由才是这张卡存在的意义 —— 不写「为什么不行」，
    // 下一个人还会再试一遍。同名否决也只显示一遍（第三方审查 P1）。
    const vetoes = []
    const seen = new Set()
    for (const entry of rejected) {
      const name = asText(entry.what).trim()
      if (name.length === 0 || seen.has(name)) continue
      seen.add(name)
      const why = asText(entry.why).trim()
      vetoes.push(why.length > 0 ? `${name}（${clip(why, MAX_WHY)}）` : name)
    }
    if (vetoes.length > 0) lines.push(`试过不行的：${vetoes.join('、')}`)
  }

  return lines.join('\n')
}

/**
 * 把一个目录拼成日志文件路径。
 * @param {string} dir - 目录。
 * @param {string} [name] - 文件名，默认 `ledger.json`。
 * @returns {string} 路径。
 */
export function ledgerPathOf(dir, name) {
  const base = typeof dir === 'string' ? dir.replace(/[\\/]+$/, '') : ''
  const file = typeof name === 'string' && name.length > 0 ? name : LEDGER_NAME
  // 盘符根 `E:` 必须补反斜杠，否则拼出来是相对路径 `E/ledger.json`，会按进程 cwd 去读。
  const sep = base.includes('\\') || /^[A-Za-z]:$/.test(base) ? '\\' : '/'
  return `${base}${sep}${file}`
}

/**
 * 从 `startDir` 开始一层层往上找日志文件。`readFn(dir)` 返回非 null 即认为那一层有。
 * 找到最近的一层就停 —— 子项目可以有自己的日志，不该被父目录的盖掉。
 * @param {string} startDir - 起点目录。
 * @param {(dir: string) => unknown} readFn - 读某一层。
 * @returns {string|null} 目录。
 */
export function findLedgerPath(startDir, readFn) {
  if (typeof startDir !== 'string' || startDir.length === 0) return null
  if (typeof readFn !== 'function') return null

  // 2026-12-02 深：先把分隔符统一成反斜杠再往上走。原来 `E:/x\b` 这种混着写的路径，
  // `sep` 取的是反斜杠，`lastIndexOf` 找不到就 `slice(0, -1)` 逐字符削目录名，
  // 一路探到盘符根、每层都 stat 一次（第三方审查 P1）。
  const trimmed = startDir.replace(/[\\/]+$/, '')
  const sep = trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed) ? '\\' : '/'
  let dir = sep === '\\' ? trimmed.replace(/\//g, '\\') : trimmed

  const probe = target => {
    try {
      const verdict = readFn(target)
      return verdict !== null && verdict !== undefined
    } catch {
      return false
    }
  }

  for (;;) {
    if (probe(dir)) return dir

    const index = dir.lastIndexOf(sep)
    if (index === -1) return null

    const parent = dir.slice(0, index)
    // `E:\a` 的父是 `E:`，探过盘符根就收工 —— 再往上没有目录了。
    if (/^[A-Za-z]:$/.test(parent)) return probe(parent) ? parent : null
    if (parent.length === 0 || parent === dir) return null
    dir = parent
  }
}
