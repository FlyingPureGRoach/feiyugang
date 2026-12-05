// tests/link.test.mjs —— 链接期冒烟：从插件真实路径 import 入口，断言导出名齐全。
//
// 为什么单列一个文件：其余测试都 import 具体模块（judge.js / ledger.js / records.js），
// 从没验证过「宿主按 package.json 的 main 去解析，能不能真拿到东西」。
// 1.4.5 那三个 ReferenceError 它抓不到（那是求值期的），但链接期能抓的那半它全抓：
//   - 导出了但没提供（名字拼错 / 忘了 export）
//   - 删了某个导出、忘了改调用方
//   - package.json 的 main 指向不存在的文件
//   - cordis.patch.yml 的 name 写成子路径（宿主靠裸包名解析）
//
// 23ms 跑完。见 specs\评审-12-03.md 第 99 行。
//
// 对照：dsh-light-tool 做不了这件事 —— 它 import 了 @deepseek-ai/dsh-tools 与
// dsh-typert-protocol，那两个包只存在于 DSH 主程序的 asar 里，磁盘上找不到。
// 所以那边的链接检查只能退化成静态读源码，见 packages\dsh-light-tool\tests\link.test.mjs。

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const ENTRY = join(ROOT, 'lib', 'index.js')

test('宿主按 main 解析时拿得到四个导出', async () => {
  const mod = await import(pathToFileURL(ENTRY).href)
  const names = Object.keys(mod).filter((key) => key !== 'default').sort()
  assert.deepEqual(names, ['Config', 'apply', 'inject', 'name'])
})

test('package.json 的 main 指向真实存在的文件，且与 exports["."] 一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.doesNotThrow(() => readFileSync(join(ROOT, pkg.main), 'utf8'))
})

test('cordis.patch.yml 里 insert 的 name 是裸包名，与 package.json 的 name 一致', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  const bare = patch.match(/name:\s*(\S+)/)
  assert.ok(bare, 'cordis.patch.yml 里没有 name 行')
  const declared = bare[1].replace(/^['"]|['"]$/g, '') // YAML 允许带引号，写哪种都行
  assert.equal(declared, pkg.name, 'patch 里的 name 必须是裸包名，不能写子路径')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
})

test('inject 声明的服务名与宿主一致，name 与包身份一致', async () => {
  const mod = await import(pathToFileURL(ENTRY).href)
  assert.deepEqual(mod.inject, ['workingDirectory'])
  assert.equal(mod.name, 'turn-gate')
})
