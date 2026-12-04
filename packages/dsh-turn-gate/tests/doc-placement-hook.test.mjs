/**
 * 接线层（hook）的切片测试。
 *
 * 这一层只干「把已改的 md 找出来、读进来、交给判定模块、把结果拼成一句话」，
 * 不打回、不写状态 —— 打回由 `lib/index.js` 做，这里全是纯函数，靠注入的
 * `readFile` 喂文件，不碰真磁盘。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { checkTurnDocs } from '../lib/doc-placement-hook.js'

const PROJECT = 'E:\\work\\demo'

/**
 * 造一个假的读文件函数。
 * @param {Record<string, string>} map - 路径 → 内容。
 * @returns {(path: string) => string} 读不到就抛 ENOENT。
 */
function reader(map) {
  return path => {
    if (Object.prototype.hasOwnProperty.call(map, path)) return map[path]
    const error = new Error(`ENOENT: ${path}`)
    error.code = 'ENOENT'
    throw error
  }
}

// 4.1 这轮没动 md：一眼都不看，直接放过。
test('hook：没改 Markdown 就返回 null', () => {
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [join(PROJECT, 'lib', 'x.js')],
    turn: 3,
    readFile: reader({}),
  })
  assert.equal(result, null)
})

// 4.2 改了 md 且写错位置：给出打回文案，点名文件、行号、该挪去哪。
test('hook：改了 AGENT.md 又裸写 .NET 调用要打回并指路', () => {
  const file = join(PROJECT, 'AGENT.md')
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [file],
    turn: 3,
    readFile: reader({ [file]: '读文件用 [System.IO.File]::ReadAllBytes($p) 这一句。\n' }),
  })
  assert.notEqual(result, null)
  assert.equal(result.level, 'block')
  assert.equal(result.findings.length, 1)
  assert.match(result.nudge, /AGENT\.md/)
  assert.match(result.nudge, /第 1 行/)
  assert.match(result.nudge, /knowledge-trees\//)
})

// 4.3 warn 模式：照样判定、照样留痕，但不动手打回。
test('hook：warn 模式只报不打回', () => {
  const file = join(PROJECT, 'AGENT.md')
  const result = checkTurnDocs({
    mode: 'warn',
    projectRoot: PROJECT,
    changedFiles: [file],
    turn: 3,
    readFile: reader({ [file]: '读文件用 [System.IO.File]::ReadAllBytes($p) 这一句。\n' }),
  })
  assert.notEqual(result, null)
  assert.equal(result.level, 'warn')
  assert.equal(result.nudge, null)
  assert.equal(result.findings.length, 1)
})

// 4.4 同一轮已经打过一次：不再重复打回（不然它会陷在同一个回合里出不来）。
test('hook：同一轮已经打回过就不再打回', () => {
  const file = join(PROJECT, 'AGENT.md')
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [file],
    turn: 3,
    docBlockedTurn: 3,
    readFile: reader({ [file]: '读文件用 [System.IO.File]::ReadAllBytes($p) 这一句。\n' }),
  })
  assert.equal(result, null)
})

// 4.5 文件读不到（被删了、名字对不上）：跳过这一个，别让整轮崩。
test('hook：某个 md 读不到就跳过，不影响别的', () => {
  const good = join(PROJECT, 'AGENT.md')
  const missing = join(PROJECT, 'gone.md')
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [missing, good],
    turn: 3,
    readFile: reader({ [good]: '读文件用 [System.IO.File]::ReadAllBytes($p) 这一句。\n' }),
  })
  assert.notEqual(result, null)
  assert.equal(result.findings.length, 1)
})

// 4.6 项目目录外面的 md 不归这个项目管（可能是别的会话改的）。
test('hook：项目目录外的 md 不查', () => {
  const outside = 'E:\\other\\AGENT.md'
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [outside],
    turn: 3,
    readFile: reader({ [outside]: '- **2026-12-03** 改成新版本\n' }),
  })
  assert.equal(result, null)
})

// 4.7 豁免表在这层就生效：工作区变动记录怎么改都不查。
test('hook：豁免文件即使改得违规也放过', () => {
  const file = join(PROJECT, '工作区变动记录.md')
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [file],
    turn: 3,
    readFile: reader({ [file]: '- **2026-12-03** 改成新版本\n' }),
  })
  assert.equal(result, null)
})

// 4.8 干净改动：一句意见都不留。
test('hook：改得规整就返回 null', () => {
  const file = join(PROJECT, '交接.md')
  const result = checkTurnDocs({
    mode: 'block',
    projectRoot: PROJECT,
    changedFiles: [file],
    turn: 3,
    readFile: reader({ [file]: '## 下次先干什么\n\n- 修 BOM\n' }),
  })
  assert.equal(result, null)
})
