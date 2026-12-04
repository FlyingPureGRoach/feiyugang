/**
 * `lib\records.js` 里几个纯函数的测试。
 *
 * 这个文件此前一条测试都没有 —— 它管的是「维护日志写什么」，而日志是下一轮
 * 注入给我看的东西。写错了不会报错，只会让我读到一句废话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeChanged, isNoisePath, shortenPath } from '../lib/records.js'

test('describeChanged：单文件给完整路径', () => {
  assert.equal(describeChanged(['lib/judge.js']), '改了 lib/judge.js')
})

test('describeChanged：多文件给出前两个文件名，剩下的用「等 N 个」收尾', () => {
  // 2026-12-03 之前这里返回「改了 3 个文件」，等于没说
  const text = describeChanged(['lib/judge.js', 'lib/tracking.js', 'lib/index.js'])
  assert.equal(text, '改了 judge.js、tracking.js 等 3 个文件')
  assert.notEqual(text, '改了 3 个文件')
})

test('describeChanged：Windows 反斜杠路径也认', () => {
  assert.equal(
    describeChanged(['dsh_plugins\\dsh-turn-gate\\lib\\judge.js', 'dsh_plugins\\dsh-turn-gate\\CHANGELOG.md', 'x.md']),
    '改了 judge.js、CHANGELOG.md 等 3 个文件',
  )
})

test('describeChanged：空输入给一句人话，不是「改了 0 个文件」', () => {
  assert.equal(describeChanged([]), '没记到改了哪个文件')
  assert.equal(describeChanged(null), '没记到改了哪个文件')
  assert.equal(describeChanged(['', null, undefined]), '没记到改了哪个文件')
})

test('isNoisePath：换行、临时产物不算「改过的文件」', () => {
  const base = 'E:\\proj'
  assert.equal(isNoisePath('E:\\proj\\node_modules\\x.js', base), true)
  assert.equal(isNoisePath('E:\\proj\\.git\\HEAD', base), true)
  assert.equal(isNoisePath('E:\\proj\\lib\\judge.js', base), false)
})

test('shortenPath：项目内的文件压成相对路径，项目外的不动', () => {
  const base = 'E:\\proj'
  // 分隔符跟着平台走：Windows 上 path.relative 给的是反斜杠，两种都算对。
  assert.match(shortenPath('E:\\proj\\lib\\judge.js', base), /^lib[\\/]judge\.js$/)
  // 项目外的不硬压成 `..\..\` 这种看不清的写法
  const outside = 'C:\\Users\\user\\.dsh\\turn-gate.jsonl'
  const shortened = shortenPath(outside, base)
  assert.ok(
    shortened === outside || shortened.startsWith('..') === false,
    `项目外的路径不该被压成看不清的样子，实际是 ${shortened}`,
  )
})
