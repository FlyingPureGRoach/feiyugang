/**
 * 工具使用频次 —— 从 turn-gate 的证据日志里数「每个工具被调了多少次」。
 *
 * 为什么读 turn-gate 的日志：那是本机唯一一份「每个回合调了哪些工具」的逐条
 * 记录，别的来源（宿主内存、会话 jsonl）要么拿不到，要么字段不稳定。
 *
 * 纯逻辑，零宿主依赖：文本进来、计数出去，方便测试喂假数据。
 * 读不到 / 解析不了的记录一律跳过 —— 频次只用来排序，不参与任何放行判定，
 * 少算一条的后果只是排位偏后，不该让设置页崩掉。
 */

/** 一条记录里可能放工具名的三个位置。 */
const TOOL_FIELDS = [
  (record) => Array.isArray(record?.transcript) ? record.transcript : null,
  (record) => Array.isArray(record?.calls) ? record.calls : null,
  (record) => Array.isArray(record?.verifications) ? record.verifications : null,
]

/**
 * 数一遍文本里每个工具出现了几次。
 * @param {unknown} text jsonl 原文
 * @returns {Map<string, number>} 工具名 → 次数（按出现顺序，调用方自己排）
 */
export function countToolUsage(text) {
  const counts = new Map()
  if (typeof text !== 'string' || text.length === 0) return counts

  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      // 截断 / 手改坏的行跳过：频次只是排序依据，不值得为一行坏数据报错。
      continue
    }
    if (record === null || typeof record !== 'object') continue

    for (const pick of TOOL_FIELDS) {
      const list = pick(record)
      if (!Array.isArray(list)) continue
      for (const item of list) {
        const name = typeof item === 'string' ? item : item?.tool
        if (typeof name !== 'string' || name.length === 0) continue
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
    }
  }

  return counts
}

/**
 * 把「当前可见的工具清单」与「历史频次」合起来，按频次降序、同频按名字排。
 *
 * 清单外但历史里出现过的名字也列出来（标 used 但 unavailable）—— 主人能看出
 * 某个工具被用过后又被别的插件关掉了。
 *
 * @param {unknown} names 当前工具名数组
 * @param {Map<string, number>} [counts] 频次
 * @returns {{ name: string, count: number, available: boolean }[]}
 */
export function mergeUsage(names, counts) {
  const map = counts instanceof Map ? counts : new Map()
  const seen = new Map()

  if (Array.isArray(names)) {
    for (const name of names) {
      if (typeof name !== 'string' || name.length === 0) continue
      seen.set(name, { name, count: map.get(name) ?? 0, available: true })
    }
  }

  for (const [name, count] of map) {
    if (seen.has(name)) continue
    seen.set(name, { name, count, available: false })
  }

  return [...seen.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count
    return a.name.localeCompare(b.name)
  })
}
