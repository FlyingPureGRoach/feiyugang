/**
 * 开场「文档长度」提醒。
 *
 * 为什么不并进 `doc-placement.js`：判定归判定（东西放错位置就打回），提醒归提醒
 * （文件多长了说一声）。两件事时机和后果都不同 —— 判定在回合末、会拦；提醒在会话
 * 开张、只说话。混在一起以后想单独关掉哪个都得改判定。
 *
 * 为什么每次新会话都说一遍：文件是一点点长起来的，等它长到读不动才出手就晚了。
 * 这一句的成本约 40 个字，换的是「每天早上都看见它比昨天多了多少」。
 */
import { join } from 'node:path'

/** 默认关注的两份必备文件：文件名 + 它管什么。 */
export const DEFAULT_DOC_TARGETS = [
  { file: 'AGENT.md', role: '规矩' },
  { file: '交接.md', role: '进度与待办' },
]

/** 超过这个字符数就点名「该拆了」。 */
export const DEFAULT_DOC_LIMIT = 8000

/**
 * 数一数这几份文件现在多长。
 *
 * 按**字符**数算，不按字节。中文一个字三字节，按字节算会把 4000 字报成 12000，
 * 提醒立刻变成狼来了 —— 而狼来了的提醒等于没有提醒。
 *
 * 读不到就跳过：很多工作区还没有 `交接.md`，那是正常状态，不该报错。
 * @param {string} dir - 工作区目录。
 * @param {(path: string) => string} readText - 读文本的注入点（测试用假的）。
 * @param {Array<{file: string, role: string}>} [targets] - 要数哪几份。
 * @returns {Array<{file: string, role: string, chars: number}>} 读得到的那些。
 */
export function measureDocs(dir, readText, targets = DEFAULT_DOC_TARGETS) {
  const measured = []
  if (typeof dir !== 'string' || dir.length === 0) return measured
  if (typeof readText !== 'function') return measured
  for (const target of targets) {
    let text
    try {
      text = readText(join(dir, target.file))
    } catch {
      continue
    }
    if (typeof text !== 'string') continue
    measured.push({ file: target.file, role: target.role, chars: text.length })
  }
  return measured
}

/**
 * 正常阈值：只有正有限数才算数，其余（负数、0、字符串、NaN、undefined）退回默认。
 *
 * 退回而不是报错 —— 一项配置写坏了就整条提醒消失，是最难查的那种失效。
 * @param {unknown} limit - 用户配的阈值。
 * @returns {number} 可用的阈值。
 */
function resolveLimit(limit) {
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_DOC_LIMIT
}

/**
 * 把数出来的长度拼成一句提醒。
 *
 * 一份都读不到就返回 `null`：宁可不说，也别在空工作区里喊「你的文件太长了」。
 * 只有超了的才标「该拆了」—— 全标等于全不标。
 * @param {Array<{file: string, role: string, chars: number}>} measured - {@link measureDocs} 的结果。
 * @param {number} [limit] - 阈值，默认 {@link DEFAULT_DOC_LIMIT}。
 * @returns {string | null} 注入文本，或 null 表示不必说话。
 */
export function renderDocLengthNotice(measured, limit) {
  if (!Array.isArray(measured) || measured.length === 0) return null
  const cap = resolveLimit(limit)
  const parts = measured.map(item => {
    const over = item.chars >= cap ? `（超 ${cap}，该拆了）` : ''
    return `${item.file} ${item.chars} 字符${over}`
  })
  return `[文档长度] ${parts.join(' ｜ ')}。一个文件只放一件事 —— 觉得长了就挪出去，别让它长到一万。`
}
