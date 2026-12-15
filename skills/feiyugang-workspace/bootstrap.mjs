#!/usr/bin/env node
/**
 * 飞鱼港工作区底座引导：在当前工作区里建立 workspace-kit。
 *
 * 用法：
 *   node bootstrap.mjs <工作区目录> [--preset code|doc|all|minimal] [--name 名字] [--kit <workspace-kit源码目录>]
 *
 * 空工作区：交给 workspace-kit 的 init 铺全套骨架。
 * 老工作区：只新增 tools/workspace-kit/ 和 workspace.json，绝不覆盖 AGENT.md / 交接.md / 其它已有文件；
 *           随后尝试 generate / verify，把还需要人处理的检查项原样报出来。
 *
 * 查找 kit 源码的顺序：--kit → 环境变量 FEIYUGANG_KIT → 当前目录/向上几层的 feiyugang/workspace-kit 或 workspace-kit。
 * 退出码：0 成功；1 生成或核对有提示/失败；2 用法或环境错误。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const HELP = `用法：node bootstrap.mjs <工作区目录> [选项]

选项：
  --preset <minimal|code|doc|all>  预设，默认 code
  --name <名字>                    项目名，默认目录名
  --kit <目录>                     workspace-kit 源码目录（也可设环境变量 FEIYUGANG_KIT）
  --help                           显示帮助

空目录交给 workspace-kit init；已有 AGENT.md / 交接.md 的老工作区只新增底座文件，不覆盖旧内容。`

function parseArgs(argv) {
  const out = { target: null, preset: 'code', name: null, kit: null, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--preset') out.preset = argv[++i]
    else if (a === '--name') out.name = argv[++i]
    else if (a === '--kit') out.kit = argv[++i]
    else if (a.startsWith('--')) { console.error(`未知选项：${a}`); process.exit(2) }
    else if (!out.target) out.target = a
    else { console.error(`多余的参数：${a}`); process.exit(2) }
  }
  if (!out.preset) { console.error('--preset 缺少值'); process.exit(2) }
  return out
}

function isKitDir(dir, preset) {
  if (!dir) return false
  return fs.existsSync(path.join(dir, 'ws.mjs'))
    && fs.existsSync(path.join(dir, 'lib', 'config.mjs'))
    && fs.existsSync(path.join(dir, 'presets', `${preset}.json`))
}

function findKit(explicit, preset) {
  const candidates = []
  if (explicit) candidates.push(path.resolve(explicit))
  if (process.env.FEIYUGANG_KIT) candidates.push(path.resolve(process.env.FEIYUGANG_KIT))
  let cur = process.cwd()
  for (let i = 0; i < 4; i++) {
    candidates.push(path.join(cur, 'feiyugang', 'workspace-kit'))
    candidates.push(path.join(cur, 'workspace-kit'))
    const up = path.dirname(cur)
    if (up === cur) break
    cur = up
  }
  for (const c of candidates) if (isKitDir(c, preset)) return c
  console.error('找不到 workspace-kit 源码。请用 --kit 或环境变量 FEIYUGANG_KIT 指向飞鱼港仓库的 workspace-kit 目录（里面应有 ws.mjs、lib/、presets/）。')
  process.exit(2)
}

const opts = parseArgs(process.argv.slice(2))
if (opts.help) { console.log(HELP); process.exit(0) }
if (!opts.target) { console.error('缺少工作区目录。\n\n' + HELP); process.exit(2) }
if (!['minimal', 'code', 'doc', 'all'].includes(opts.preset)) {
  console.error(`未知预设：${opts.preset}（可选 minimal / code / doc / all）`); process.exit(2)
}

const targetAbs = path.resolve(opts.target)
const kitSource = findKit(opts.kit, opts.preset)
const name = opts.name || path.basename(targetAbs)
const exists = (...p) => fs.existsSync(path.join(targetAbs, ...p))

if (exists('workspace.json') && exists('tools', 'workspace-kit', 'ws.mjs')) {
  console.log(`✓ 这个工作区已经接入 workspace-kit：${targetAbs}`)
  console.log('  下一步：node tools/workspace-kit/ws.mjs status')
  process.exit(0)
}
if (exists('workspace.json') || exists('tools', 'workspace-kit')) {
  console.error(`⚠ ${targetAbs} 里只有 workspace.json 或 tools/workspace-kit 其中一半，像是半接入。先让主人确认怎么处理，不要覆盖。`)
  process.exit(2)
}

const isLegacy = exists('AGENT.md') || exists('交接.md')
if (!isLegacy) {
  // 新工作区：直接走 workspace-kit 自带的 init，铺模板、配置、底座并生成索引
  const r = spawnSync(process.execPath, [
    path.join(kitSource, 'ws.mjs'), 'init', targetAbs, '--preset', opts.preset, '--name', name,
  ], { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}

// 老工作区：只新增底座与配置，不碰原有入口文件
console.log(`老工作区接入：${targetAbs}`)
console.log(`  底座源码：${kitSource}`)
console.log('  只新增 tools/workspace-kit/ 和 workspace.json；已有的 AGENT.md、交接.md、索引、知识叶子都不改。')
const destKit = path.join(targetAbs, 'tools', 'workspace-kit')
fs.mkdirSync(destKit, { recursive: true })
const entries = ['ws.mjs', 'lib', 'presets', 'package.json', 'README.md']
for (const entry of entries) {
  const src = path.join(kitSource, entry)
  if (!fs.existsSync(src)) continue
  fs.cpSync(src, path.join(destKit, entry), {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}tests${path.sep}`) && !source.endsWith(`${path.sep}tests`),
  })
}

const { buildInitialConfig } = await import(pathToFileURL(path.join(kitSource, 'lib', 'config.mjs')).href)
const config = buildInitialConfig(opts.preset, { name })
fs.writeFileSync(path.join(targetAbs, 'workspace.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
for (const key of ['knowledge', 'decisions']) {
  if (config.modules.includes(key)) fs.mkdirSync(path.join(targetAbs, ...config.paths[key].split('/')), { recursive: true })
}
console.log('✓ 已放入 tools/workspace-kit/ 与 workspace.json（旧文件未动）')

function runKit(...args) {
  const r = spawnSync(process.execPath, [path.join(destKit, 'ws.mjs'), ...args, '--root', targetAbs], { stdio: 'inherit' })
  return r.status ?? 1
}

const gen = runKit('generate')
if (gen !== 0) {
  console.error('\n底座文件已放好，但首次生成还有旧文件需要处理（常见：交接.md 缺自动块、旧 knowledge-trees/index.md 无所有权记录）。')
  console.error('按 SKILL.md「老工作区接入」一节处理：先备份/挪走冲突的旧索引，或补上自动块，不要直接覆盖手写内容。')
  process.exit(gen)
}
const ver = runKit('verify')
if (ver !== 0) {
  console.error('\n底座已生成，但静态核对该工作区还有不达标项；按输出逐条处理，不要为了过检删掉旧内容。')
  process.exit(ver)
}
console.log('\n✓ 飞鱼港工作区底座已接入当前工作区。收工前可再跑：node tools/workspace-kit/ws.mjs doctor')
process.exit(0)
