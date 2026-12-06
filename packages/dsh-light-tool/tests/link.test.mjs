// tests/link.test.mjs —— 链接期冒烟（静态版）。
//
// 正常做法是从插件真实路径 import() 入口、断言导出名齐全（dsh-turn-gate 就是这么干的，
// 23ms 跑完）。这个包做不了：lib/index.js 顶部 import 了三个宿主私有包 ——
//   import z from '@deepseek-ai/schemastery'
//   import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
//   import { defineTool } from '@deepseek-ai/dsh-tools'
// 前一个只在 profile 的 node_modules 里，后两个被打进 DSH 主程序的 asar、磁盘上根本没有。
// profile 用 link: 挂本包，Node 会 realpath 回 E 盘再往上找 node_modules，
// 永远爬不回 C 盘的 profile ⇒ import() 必失败：ERR_MODULE_NOT_FOUND。
// （package.json 里这三个是 optional 的 peer 依赖，方向没错，是运行环境的形状决定了解析不到。）
//
// 退而求其次：静态读源码。挡得住 specs\评审-12-03.md 第 99 行列的两类 ——
// 「导出了但没提供」「删了某个导出、忘了改调用方」；
// 挡不住求值期的 ReferenceError，那要靠真跑，见 files-sweep.test.mjs。

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const entry = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')

test('入口源码导出了宿主需要的四个名字', () => {
  const named = entry.match(/^export\s*\{([^}]*)\}/m)
  assert.ok(named, 'lib/index.js 里没有 `export { ... }` 行')
  for (const name of ['Config', 'apply', 'inject', 'name']) {
    assert.ok(named[1].includes(name), `export { ... } 里缺 ${name}`)
  }
  assert.match(entry, /^export default\s*\{/m, 'lib/index.js 里没有 `export default { ... }`')
})

test('apply 是函数，且体内真的调了 applyRuntime', () => {
  assert.match(entry, /^function apply\([^)]*\)\s*\{/m, 'lib/index.js 里没有 `function apply(...)`')
  assert.ok(entry.includes('service.applyRuntime()'), 'apply 体内没调 service.applyRuntime()')
})

test('package.json 的 main 与 exports 都指向真实存在的文件', () => {
  assert.equal(pkg.main, 'lib/index.js')
  const entries = Object.entries(pkg.exports ?? {})
  assert.ok(entries.length > 0, 'package.json 没有 exports')
  for (const [key, target] of entries) {
    const rel = String(target).replace(/^\.\//, '')
    assert.ok(existsSync(join(ROOT, rel)), `exports${JSON.stringify(key)} 指向的 ${rel} 不存在`)
  }
})

test('cordis.patch.yml 里 insert 的 name 是裸包名，与 package.json 的 name 一致', () => {
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  const bare = patch.match(/name:\s*(\S+)/)
  assert.ok(bare, 'cordis.patch.yml 里没有 name 行')
  const declared = bare[1].replace(/^['"]|['"]$/g, '') // YAML 允许带引号，两个包写法不同
  assert.equal(declared, pkg.name, 'patch 里的 name 必须是裸包名，不能写子路径')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
})
