/**
 * silent-failure.test.mjs —— dsh-light-tool 的「失败必须出声」回归测试。
 *
 * 这个包里有 70 多个 catch。它们不全是坏事：探测工具链、读不到可选服务、老宿主
 * 没有新能力 —— 这些失败都该被兜住。问题在于「兜住」之后**没人知道发生过**：
 * 2026-12-02 的审计就是靠翻源码才发现「每轮用量折叠」在好几台机器上根本没跑起来，
 * 因为解析 dsh-token-meter 的四条路全失败之后只 `return null`，一行日志都没有。
 *
 * 所以这里钉两条规矩：
 *   1. 每条静默 catch 必须写「为什么可以静默」——写在块里或 catch 上一行都算。
 *   2. 「功能会悄悄不工作」的那种失败必须留 warn —— 本包的代表是 deriveTurnUsage
 *      四条解析路径全失败。
 *
 * 跑法（裸 node，不用测试框架，与本包其它测试一致）：
 *   node tests/silent-failure.test.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// DLT_LIB_DIR 供变异验证用：把 lib 拷一份、删掉静默 catch 的理由注释，同一套用例必须转红。
// 不给就用本包真实的 lib。
const LIB_DIR = process.env.DLT_LIB_DIR
  ? path.resolve(process.env.DLT_LIB_DIR)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib')

let pass = 0
let fail = 0

function check(name, fn) {
  try {
    fn()
    pass += 1
    console.log(`✔ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`✖ ${name}`)
    console.log(`    ${error && error.message ? error.message : error}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

// ── 扫描器：把注释和字符串抹成空格，再找 catch 块 ────────────────────────────

/**
 * @param {string} source 源码
 * @returns {string} 等长的「只剩代码」文本（注释、字符串内容抹成空格，保留换行）
 */
function maskNonCode(source) {
  const chars = source.split('')
  let state = 'code'
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    const next = chars[i + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch === '/' && next === '*') { state = 'block'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch === "'" || ch === '"' || ch === '`') { state = 'string'; chars[i] = ' '; continue }
      continue
    }
    if (state === 'line') {
      if (ch === '\n') state = 'code'
      else chars[i] = ' '
      continue
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; chars[i] = ' '; chars[i + 1] = ' '; i += 1; continue }
      if (ch !== '\n') chars[i] = ' '
      continue
    }
    if (ch === '\\') {
      chars[i] = ' '
      if (i + 1 < chars.length && chars[i + 1] !== '\n') { chars[i + 1] = ' '; i += 1 }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { state = 'code'; chars[i] = ' '; continue }
    if (ch !== '\n') chars[i] = ' '
  }
  return chars.join('')
}

/**
 * 找每个 catch 块：出声了没、写理由了没、在第几行。
 * @param {string} source 源码
 * @returns {{line:number, speaks:boolean, reason:boolean, body:string}[]}
 */
function findCatchBlocks(source) {
  const mask = maskNonCode(source)
  const blocks = []
  const pattern = /\bcatch\s*(?:\([^)]*\))?\s*\{/g
  let match
  while ((match = pattern.exec(mask)) !== null) {
    const open = mask.indexOf('{', match.index)
    let depth = 0
    let close = open
    for (; close < mask.length; close += 1) {
      if (mask[close] === '{') depth += 1
      else if (mask[close] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    const bodyMask = mask.slice(open + 1, close)
    const bodyRaw = source.slice(open + 1, close + 1)
    const lineStart = source.lastIndexOf('\n', match.index) + 1
    const before = source.slice(Math.max(0, lineStart - 240), lineStart)
    const speaks = /\b(?:warn|info|debug|error|logAt|console\.(?:warn|error|log))\s*[.(]|\bthrow\b/.test(bodyMask)
    const reason = /\/\/|\/\*/.test(bodyRaw) || /\/\/|\/\*/.test(before)
    blocks.push({
      line: source.slice(0, match.index).split('\n').length,
      speaks,
      reason,
      body: bodyRaw.replace(/\s+/g, ' ').trim(),
    })
  }
  return blocks
}

// ── 用例 ────────────────────────────────────────────────────────────────────

check('lib 里每条静默 catch 都写了「为什么可以静默」', () => {
  const offenders = []
  for (const file of fs.readdirSync(LIB_DIR).filter((name) => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(LIB_DIR, file), 'utf8')
    for (const block of findCatchBlocks(source)) {
      if (block.speaks || block.reason) continue
      offenders.push(`${file}:${block.line}  ${block.body.slice(0, 80)}`)
    }
  }
  assert(
    offenders.length === 0,
    `这些 catch 既不出声也没写理由（下一个人分不清是权衡还是漏了）：\n    ${offenders.join('\n    ')}`,
  )
})

check('扫描器本身会判红：改前的三处典型静默 catch 必须被抓出来', () => {
  // 这三段是 2026-12-03 改之前的原文（此时已被补上注释或 warn）。
  // 把它留在这里，是为了证明上面那条用例不是「永远绿」的摆设。
  const legacy = [
    'function a() { try { return 1 } catch { return 0 } }',
    'function b() { try { x() } catch (e) { return null } }',
    'function c() { try { y() } catch { } }',
  ].join('\n')
  const blocks = findCatchBlocks(legacy)
  assert(blocks.length === 3, `应该扫出 3 个 catch，实际 ${blocks.length}`)
  assert(blocks.every((block) => !block.reason), '这三段都没有「为什么可以静默」的说明，必须判为无理由')
})

check('deriveTurnUsage 四条解析路径全失败时留 warn（否则用量折叠会悄悄不工作）', () => {
  const source = fs.readFileSync(path.join(LIB_DIR, 'index.js'), 'utf8')
  const start = source.indexOf('async deriveTurnUsage()')
  assert(start !== -1, '找不到 deriveTurnUsage 方法')
  const end = source.indexOf('return null', start)
  assert(end !== -1, '找不到 deriveTurnUsage 的失败返回')
  const body = source.slice(start, end)
  assert(
    /logger\?\.warn\?\.\([^\n]*turn-usage/.test(body),
    '四条路全失败时没有 warn：功能降级（每轮用量折叠）会悄悄不工作',
  )
  assert(
    /功能降级必须能查得到|降级必须能查得到/.test(body),
    '这条 warn 附近没写「为什么必须出声」的说明',
  )
})

check('turn-gate 那种「时间 + 正文、没有级别」的写法不该出现在本包落盘日志里', () => {
  // 本包目前不落盘（只有宿主 logger）。这条用例守的是「将来加落盘日志时别忘了带级别」：
  // 一旦有人在 lib 里写 appendFileSync(LOG_PATH, iso + '  ' + text)，这里会红。
  const offenders = []
  for (const file of fs.readdirSync(LIB_DIR).filter((name) => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(LIB_DIR, file), 'utf8')
    const lines = source.split('\n')
    lines.forEach((line, index) => {
      if (!/appendFileSync\s*\(/.test(line)) return
      if (/\[(?:DEBUG|INFO|WARN|ERROR)\]|formatLogLine|logLine/.test(line)) return
      offenders.push(`${file}:${index + 1}`)
    })
  }
  assert(offenders.length === 0, `这些落盘写入没有级别前缀：${offenders.join(', ')}`)
})

console.log(`\n${pass} 通过，${fail} 失败`)
if (fail > 0) process.exitCode = 1
