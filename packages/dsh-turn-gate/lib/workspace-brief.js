/**
 * 飞鱼港工作区简报（DSH 第三步的干跑半）。
 *
 * 这里只做纯文件读取与文本生成，不碰 cordis。宿主胶水在 `index.js`：
 * 干跑时照样生成、照样写 JSONL，但返回空串，一个字都不进上下文；
 * 只有显式 `mode: 'on'` 才把文字交给 systemPrompt.context。
 *
 * 失败一律返回空串（fail-open）：简报是帮忙的，不能因为它挡住会话。
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_WORKSPACE_BRIEF } from './judge-config.js'

export { DEFAULT_WORKSPACE_BRIEF, normalizeWorkspaceBrief } from './judge-config.js'

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readJson(path) {
  const text = readText(path)
  if (text === null) return { status: 'missing', value: null }
  try {
    return { status: 'ok', value: JSON.parse(text) }
  } catch {
    return { status: 'malformed', value: null }
  }
}

function cleanInline(text) {
  return String(text)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim()
}

function collectSection(lines, titlePattern) {
  const collected = []
  let inside = false
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const title = cleanInline(heading[2])
      if (level === 2 && titlePattern.test(title)) {
        inside = true
        continue
      }
      if (inside && level <= 2) break
      if (inside && level > 2) continue
      continue
    }
    if (inside) collected.push(line)
  }
  return collected
}

function cleanNow(lines) {
  const items = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('>') || line.startsWith('|') || line.startsWith('---')) continue
    const match = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (!match) continue
    const item = cleanInline(match[1])
    if (item.length > 0 && !items.includes(item)) items.push(item)
  }
  return items
}

function isDoneStatus(status) {
  return /已完成|完成|已办|已取消|取消|不做|done/i.test(status)
}

function cleanNext(lines) {
  const items = []
  const tableRows = []
  const plainBullets = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line.length === 0) continue
    if (line.startsWith('|')) {
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cleanInline(cell))
      if (cells.every(cell => /^:?-{2,}:?$/.test(cell) || cell.length === 0)) continue
      if (cells.some(cell => /^(#?|序号)$/.test(cell) || /^(活|事项|任务|内容)$/.test(cell))) continue
      tableRows.push(cells)
      continue
    }
    if (line.startsWith('>') || line.startsWith('---')) continue
    const match = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (match) plainBullets.push(cleanInline(match[1]))
  }
  const push = (item) => {
    if (item.length > 0 && !items.includes(item)) items.push(item)
  }
  for (const cells of tableRows) {
    const first = cells[0] ?? ''
    const start = /^\d+$/.test(first) ? 1 : 0
    const task = cells[start] ?? ''
    const status = cells[start + 1] ?? ''
    if (task.length === 0 || isDoneStatus(task) || isDoneStatus(status)) continue
    push(status.length > 0 ? `${task}（${status}）` : task)
  }
  for (const item of plainBullets) {
    if (isDoneStatus(item)) continue
    push(item)
  }
  return items
}

/**
 * 生成一段确定性的工作区简报；不是飞鱼港工作区、文件缺失或损坏时返回空串。
 * @param {string} root - 会话工作目录。
 * @param {{ maxChars?: number }} [options]
 * @returns {string}
 */
export function renderWorkspaceBrief(root, options = {}) {
  try {
    if (typeof root !== 'string' || root.length === 0) return ''
    const maxChars = typeof options.maxChars === 'number'
      && Number.isFinite(options.maxChars)
      && options.maxChars > 0
      ? Math.max(1, Math.trunc(options.maxChars))
      : DEFAULT_WORKSPACE_BRIEF.maxChars
    const workspacePath = join(root, 'workspace.json')
    if (!existsSync(workspacePath)) return ''
    const workspace = readJson(workspacePath)
    if (workspace.status !== 'ok' || workspace.value === null || typeof workspace.value !== 'object') return ''

    const handoffRel = workspace.value.paths !== null
      && typeof workspace.value.paths === 'object'
      && typeof workspace.value.paths.handoff === 'string'
      && workspace.value.paths.handoff.trim().length > 0
      ? workspace.value.paths.handoff.trim()
      : '交接.md'
    const handoffPath = isAbsolute(handoffRel) ? handoffRel : resolve(root, handoffRel)
    const handoffText = readText(handoffPath)
    const lines = handoffText === null ? [] : handoffText.replace(/\r\n?/g, '\n').split('\n')

    const now = cleanNow(collectSection(lines, /现在做到哪|当前状态|现在进展|做到哪|现在/))
    const next = cleanNext(collectSection(lines, /下次先干|下一步|接下来|待办/))

    const warnings = []
    const state = readJson(join(root, '.workspace', 'cache', 'state.json'))
    if (state.status === 'missing') warnings.push('还没有成功校验记录')
    else if (state.status === 'malformed' || state.value === null || typeof state.value !== 'object') warnings.push('校验快照无法解析')

    const tests = readJson(join(root, '.workspace', 'cache', 'tests.json'))
    if (tests.status === 'missing') warnings.push('还没有测试快照')
    else if (tests.status === 'malformed' || tests.value === null || typeof tests.value !== 'object') warnings.push('测试快照无法解析')
    else {
      const exit = typeof tests.value.exit === 'number' ? tests.value.exit : NaN
      const failed = typeof tests.value.failed === 'number' ? tests.value.failed : 0
      if (exit !== 0 || failed > 0) warnings.push(`最近测试未通过（exit=${Number.isFinite(exit) ? exit : '?'}，failed=${failed}）`)
    }

    if (now.length === 0 && next.length === 0 && warnings.length === 0) return ''
    const output = ['【飞鱼港工作区简报】']
    if (now.length > 0) output.push(`现在：${now.join('；')}`)
    if (next.length > 0) output.push(`下一步：${next.join('；')}`)
    if (warnings.length > 0) output.push(`提醒：${warnings.join('；')}`)
    const text = output.join('\n')
    if (text.length <= maxChars) return text
    return `${text.slice(0, Math.max(0, maxChars - 1))}…`
  } catch {
    return ''
  }
}

export function workspaceBriefDigest(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)
}

export function appendWorkspaceBriefRecord(logPath, record, now = () => new Date()) {
  try {
    const path = String(logPath)
    if (path.length === 0) return false
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${JSON.stringify({ time: now().toISOString(), ...record })}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}
