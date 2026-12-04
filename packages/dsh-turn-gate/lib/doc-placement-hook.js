/**
 * 文档归属核验的接线层。
 *
 * 纯函数：把「这一轮改了哪些文件」变成「有没有写错位置」，再拼成一句能直接
 * 打回给模型的话。打回、写状态、读配置由 `lib/index.js` 负责，这里不碰 ctx。
 */
import { readFileSync } from 'node:fs'
import { isAbsolute, relative } from 'node:path'

import { DEFAULT_RULES, checkPlacement } from './doc-placement.js'

/**
 * 把文件的绝对路径换算成「相对项目根的路径」，项目外的一律扔掉。
 *
 * `checkPlacement` 里的 `#root-md` 认「不带目录分隔符」，所以这一步必须先做对，
 * 否则 `AGENT.md` 永远匹配不上。
 * @param {string} projectRoot - 项目根目录。
 * @param {string} filePath - 工具报上来的路径，可能是绝对也可能是相对。
 * @returns {string | null} 相对路径；不在项目里就返回 null。
 */
function relativeOf(projectRoot, filePath) {
  if (!isAbsolute(filePath)) return filePath
  const rel = relative(projectRoot, filePath)
  if (rel.length === 0) return null
  if (rel === '..' || rel.startsWith('..')) return null
  if (isAbsolute(rel)) return null
  return rel
}

/**
 * 把违规项拼成打回文案。一行一条，点名文件、行号、规则，给出该挪去哪。
 * @param {{ file: string, line: number, rule: string, suggestedPath: string }[]} findings - 违规项。
 * @returns {string} 打回文案。
 */
function renderNudge(findings) {
  const lines = findings.map(item => `- \`${item.file}\` 第 ${item.line} 行（${item.rule}）：该挪去 \`${item.suggestedPath}\``)
  return [
    '[文档写错位置] 这一轮有内容放错了地方：',
    ...lines,
    '',
    '把这些内容移到上面指的那份文件里，再声明完成。同一个事实只写一处 —— 留在原处会变成两份，以后改一处漏一处。',
  ].join('\n')
}

/**
 * 检查这一轮改过的 Markdown 有没有写错位置。
 * @param {object} input - 入参。
 * @param {'off' | 'warn' | 'block'} [input.mode] - 模式，缺省 block。
 * @param {readonly object[]} [input.rules] - 规则，缺省内置。
 * @param {string} input.projectRoot - 项目根目录（`workingDirectory` 给的那个）。
 * @param {readonly string[]} input.changedFiles - 本回合改过的文件。
 * @param {number} input.turn - 当前轮次。
 * @param {number} [input.docBlockedTurn] - 已经因为文档问题打回过的轮次。
 * @param {(path: string) => string} [input.readFile] - 读文件方式，注入进来方便测。
 * @returns {{ level: 'warn' | 'block', nudge: string | null, findings: object[] } | null} 判定；没意见返回 null。
 */
export function checkTurnDocs(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const mode = source.mode ?? 'block'
  const rules = Array.isArray(source.rules) ? source.rules : DEFAULT_RULES
  const readFile = typeof source.readFile === 'function' ? source.readFile : path => readFileSync(path, 'utf8')

  if (mode === 'off') return null
  if (!Array.isArray(source.changedFiles) || source.changedFiles.length === 0) return null
  if (!Number.isInteger(source.turn)) return null
  if (source.docBlockedTurn === source.turn) return null
  if (typeof source.projectRoot !== 'string' || source.projectRoot.length === 0) return null

  const findings = []
  for (const filePath of source.changedFiles) {
    if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.md')) continue
    const rel = relativeOf(source.projectRoot, filePath)
    if (rel === null) continue
    let content
    try {
      content = readFile(filePath)
    } catch {
      // 文件被删了、路径对不上：跳过，别让一个读不到的文件搞崩整轮收尾。
      continue
    }
    if (typeof content !== 'string') continue
    for (const finding of checkPlacement(rel, content, rules)) {
      findings.push({ ...finding, file: rel })
    }
  }

  if (findings.length === 0) return null
  if (mode === 'warn') return { level: 'warn', nudge: null, findings }
  return { level: 'block', nudge: renderNudge(findings), findings }
}
