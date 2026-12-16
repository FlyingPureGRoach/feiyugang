#!/usr/bin/env node
/**
 * 工作区标准体检
 *   用法：node check.mjs <目录>      不传则查当前目录
 *   退出码：0 必备齐 / 1 缺必备 / 2 用错
 *
 * 只读，不改任何文件。
 */
import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const target = resolve(process.argv[2] ?? process.cwd())

if (!existsSync(target) || !statSync(target).isDirectory()) {
  console.error(`不是目录：${target}`)
  process.exit(2)
}

const REQUIRED = [
  ['AGENT.md', '这是什么地方、怎么干活'],
  ['交接.md', '做到哪、下一步干什么'],
]

const OPTIONAL = [
  ['knowledge-trees', '踩过的坑、能复用的经验'],
  ['工作区变动记录.md', '只追加的流水账'],
  ['specs', '方案、工单、审计'],
  ['tools', '能重复跑的小脚本'],
]

console.log(`工作区：${target}`)
console.log('')
let missing = 0
const hasConfig = existsSync(join(target, 'workspace.json'))
const hasKit = existsSync(join(target, 'tools', 'workspace-kit', 'ws.mjs'))
console.log('底座（workspace-kit）：')
if (hasConfig && hasKit) {
  console.log('  ✓ 已接入 —— 下一步：node tools/workspace-kit/ws.mjs status')
} else if (!hasConfig && !hasKit) {
  console.log('  · 未接入 —— 只有主人明确要求接入时，才按 SKILL.md 用 bootstrap.mjs；不接入就不动它')
} else {
  console.log('  ✗ 半接入 —— workspace.json 和 tools/workspace-kit/ws.mjs 只存在一个，先问主人再处理')
  missing++
}
console.log('')
console.log('必有：')
for (const [name, why] of REQUIRED) {
  const ok = existsSync(join(target, name))
  console.log(`  ${ok ? '✓' : '✗'} ${name.padEnd(14)} ${ok ? why : `缺 —— ${why}`}`)
  if (!ok) missing++
}

// 版本库：第三个必有。它回答「这轮到底改了哪些文件」——工具调用看得见，命令行改的看不见
const gitDir = join(target, '.git')
const hasGit = existsSync(gitDir)
const hasIgnore = existsSync(join(target, '.gitignore'))
if (hasGit) {
  console.log(`  ✓ ${'.git/'.padEnd(13)} 版本库 —— 命令行改的文件也看得见、改坏了能回滚`)
  if (!hasIgnore) {
    console.log('  ⚠ 有 .git/ 但没有 .gitignore —— 赶紧补，不然 git status 全是噪音')
  }
} else {
  console.log(`  ✗ ${'.git/'.padEnd(13)} 缺 —— 先写 .gitignore 再 git init --initial-branch=main`)
  missing++
}

// 社区惯用的是复数 AGENTS.md，但插件只认单数
const wrongName = join(target, 'AGENTS.md')
if (existsSync(wrongName) && !existsSync(join(target, 'AGENT.md'))) {
  console.log('  ⚠ AGENTS.md 存在，但插件只认 AGENT.md')
  console.log('    改名即可，文件内容一个字节都不用动')
  missing++
}

console.log('')
console.log('按需（有就留着，没有不算错）：')
for (const [name, why] of OPTIONAL) {
  const ok = existsSync(join(target, name))
  console.log(`  ${ok ? '·' : ' '} ${name.padEnd(16)} ${why}`)
}

console.log('')
if (missing === 0) {
  console.log('结论：必备齐了。已接入底座的话，再跑 ws verify / ws doctor 看内容层。')
  process.exit(0)
}
console.log(`结论：缺 ${missing} 项必备。补齐即可，别删改已有内容。`)
process.exit(1)
