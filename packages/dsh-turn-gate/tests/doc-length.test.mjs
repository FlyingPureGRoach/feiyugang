/**
 * 开场「文档长度」提醒的切片测试。
 *
 * 它只干一件事：新会话开张时，把 `AGENT.md` 与 `交接.md` 现在多长报一句。
 * 不改文件、不算趋势、不拦写入 —— 提醒不掺判定，判定留给 `doc-placement.js`。
 *
 * 全靠注入的 `readText` 喂内容，不碰真磁盘：真磁盘上这两份文件每天都在变，
 * 拿真实大小写断言等于把测试绑在当天的数据上。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { DEFAULT_DOC_TARGETS, measureDocs, renderDocLengthNotice } from '../lib/doc-length.js'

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

// 1.1 两份都在：各报各的字符数。
test('两份都在时按字符数报告', () => {
  const read = reader({
    [join(PROJECT, 'AGENT.md')]: 'a'.repeat(120),
    [join(PROJECT, '交接.md')]: '中'.repeat(80),
  })
  const measured = measureDocs(PROJECT, read)
  assert.equal(measured.length, 2)
  assert.deepEqual(measured.map(item => item.file), ['AGENT.md', '交接.md'])
  assert.deepEqual(measured.map(item => item.chars), [120, 80])
})

// 1.2 缺一份是常态（很多工作区还没交接.md），跳过就好，不能抛。
test('缺的那份直接跳过，不抛错', () => {
  const read = reader({ [join(PROJECT, 'AGENT.md')]: 'x'.repeat(10) })
  const measured = measureDocs(PROJECT, read)
  assert.equal(measured.length, 1)
  assert.equal(measured[0].file, 'AGENT.md')
})

// 1.3 必须按字符数算。按字节算中文会虚三倍，把 4000 字报成 12000，提醒就成了狼来了。
test('中文按字符数算，不按字节数', () => {
  const read = reader({ [join(PROJECT, 'AGENT.md')]: '中'.repeat(4000) })
  const measured = measureDocs(PROJECT, read)
  assert.equal(measured[0].chars, 4000)
  assert.ok(Buffer.byteLength('中'.repeat(4000), 'utf8') > 10000, '前提：这份按字节算确实过万')
})

// 1.4 一个字都没读到：闭嘴。空工作区里喊「你文件太长了」纯属噪声。
test('两份都读不到时不提醒', () => {
  assert.equal(renderDocLengthNotice([], 8000), null)
})

// 1.5 正常情况：一句话点名两份文件与数字，且不含「该拆了」。
test('提醒里点名文件与字符数', () => {
  const text = renderDocLengthNotice([
    { file: 'AGENT.md', role: '规矩', chars: 1200 },
    { file: '交接.md', role: '进度与待办', chars: 800 },
  ], 8000)
  assert.ok(text.includes('AGENT.md'))
  assert.ok(text.includes('1200'))
  assert.ok(text.includes('交接.md'))
  assert.ok(text.includes('800'))
  assert.equal(text.includes('该拆了'), false)
})

// 1.6 只给超了的那份加感叹，没超的不加 —— 全都加等于全都白加。
test('超阈值的点名该拆了，没超的不点', () => {
  const text = renderDocLengthNotice([
    { file: 'AGENT.md', role: '规矩', chars: 9000 },
    { file: '交接.md', role: '进度与待办', chars: 800 },
  ], 8000)
  assert.equal(text.split('该拆了').length - 1, 1)
  assert.ok(text.includes('AGENT.md 9000 字符（超 8000，该拆了）'))
})

// 1.7 边界定成「等于就算超」，跟实现里的 `>=` 对齐，别留模糊地带。
test('正好等于阈值算超', () => {
  const text = renderDocLengthNotice([{ file: 'AGENT.md', role: '规矩', chars: 8000 }], 8000)
  assert.ok(text.includes('该拆了'))
})

// 1.8 阈值写成负数、字符串、undefined 都不能让提醒失效 —— 失效了就悄悄不报了。
test('阈值不合法时退回默认 8000', () => {
  for (const bad of [-1, 0, 'abc', null, undefined, Number.NaN]) {
    const text = renderDocLengthNotice([{ file: 'AGENT.md', role: '规矩', chars: 9000 }], bad)
    assert.ok(text !== null, `阈值 ${String(bad)} 不该让提醒消失`)
    assert.ok(text.includes('超 8000'), `阈值 ${String(bad)} 应退回 8000`)
  }
})

// 1.9 默认只管这两份。加文件要改默认值，测试就是那道锁。
test('默认目标只有 AGENT.md 与 交接.md', () => {
  assert.deepEqual(DEFAULT_DOC_TARGETS.map(item => item.file), ['AGENT.md', '交接.md'])
})
