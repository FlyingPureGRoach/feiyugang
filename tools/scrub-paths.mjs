#!/usr/bin/env node
// 脱敏自查：找出仓库里残留的本机路径 / 用户名，可一键换成中性占位。
//
// 为什么需要它：飞鱼港同时存在两份代码 —— dsh_plugins\（真源，跑在 DSH 里）
// 和 feiyugang\（开源镜像）。从真源同步进镜像时，本机路径很容易跟着溜进去。
// 开源前跑一遍，比事后在 GitHub 上被自己人看见强。
//
// 用法：
//   node tools/scrub-paths.mjs                  只报告，一个字节都不改（默认）
//   node tools/scrub-paths.mjs --write          真的改
//   node tools/scrub-paths.mjs --verbose        连每一处命中都打出来
//   node tools/scrub-paths.mjs --root ..        指定扫描根（默认 = 本脚本的上一层）
//   node tools/scrub-paths.mjs --workspace E:\code\proj --home C:\Users\me
//                                               手动指定本机真实路径（默认自动推导）
//   node tools/scrub-paths.mjs --workspace-to E:\work\demo --home-to C:\Users\user
//                                               换掉之后想变成什么样
//
// 本机路径不写死在脚本里，全部运行时从 homedir() / cwd / 参数算出来 ——
// 脚本自身要能安全地公开。
//
// 想补手写变体（比如测试夹具里的怪大小写组合），在脚本同目录放一个
// scrub-paths.local.json，内容形如 [["e:\\OLDPATH\\proj", "e:\\Work\\Demo"]]。
// 那个文件已在 .gitignore 里，不会跟着提交。
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')

const argv = process.argv.slice(2)
const has = (name) => argv.includes(`--${name}`)
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  const next = argv[i + 1]
  return i >= 0 && next && !next.startsWith('--') ? next : fallback
}

const ROOT = path.resolve(opt('root', REPO))
const HOME = opt('home', homedir())
const WORKSPACE = opt('workspace', process.cwd())
const HOME_TO = opt('home-to', 'C:\\Users\\user')
const WORKSPACE_TO = opt('workspace-to', 'E:\\work\\demo')
const WRITE = has('write')
const VERBOSE = has('verbose')

/**
 * DSH 的安装目录（比如 `E:\某个DSH安装目录`）。
 *
 * 它跟工作区是平级的，`dirname(WORKSPACE)` 盖不到它 —— 测试里写死「本机 node 在哪」
 * 这种路径就漏出去了。默认从 `process.execPath` 推（跑这个脚本的 node 就装在 DSH 里）：
 * 取盘符 + 第一级目录。装到别处就用 `--dsh-root` 指定，或写进 `scrub-paths.local.json`。
 */
const DSH_ROOT = (() => {
  const explicit = opt('dsh-root', '')
  if (explicit) return explicit
  const parts = process.execPath.split(path.sep)
  return parts.length > 2 ? parts[0] + path.sep + parts[1] : ''
})()
const DSH_ROOT_TO = opt('dsh-root-to', 'C:\\apps\\dsh')

/** 一个真实路径的全部变体：单反斜杠、双反斜杠、正斜杠、全大写、全小写。 */
function variants(real, neutral) {
  if (!real || real.length < 6) return []
  const win = real.replace(/\//g, '\\')
  const out = new Map()
  const add = (from, to) => {
    if (from && to && from !== to) out.set(from, to)
  }
  add(win, neutral)
  add(win.replace(/\\/g, '\\\\'), neutral.replace(/\\/g, '\\\\'))
  add(win.replace(/\\/g, '/'), neutral.replace(/\\/g, '/'))
  add(win.toUpperCase(), neutral)
  add(win.toLowerCase(), neutral)
  return [...out]
}

// 长串在前：短串会把长串的前缀吃掉（E:\work 吃掉 E:\work\demo）
const MAP = [
  ...variants(WORKSPACE, WORKSPACE_TO),
  ...variants(path.dirname(WORKSPACE), path.dirname(WORKSPACE_TO)),
  ...variants(HOME, HOME_TO),
  ...variants(DSH_ROOT, DSH_ROOT_TO),
]

const LOCAL = path.join(HERE, 'scrub-paths.local.json')
if (fs.existsSync(LOCAL)) {
  try {
    for (const [from, to] of JSON.parse(fs.readFileSync(LOCAL, 'utf8'))) {
      MAP.push([from, to])
    }
  } catch (err) {
    console.error(`scrub-paths.local.json 读不了，跳过：${err.message}`)
  }
}

MAP.sort((a, b) => b[0].length - a[0].length)

const EXT = new Set([
  '.md', '.markdown', '.js', '.mjs', '.cjs', '.ts', '.json', '.yml', '.yaml',
  '.ps1', '.psm1', '.py', '.txt', '.cmd', '.bat', '.sh', '.html', '.css', '.sql',
])
const SKIP_DIRS = new Set(['node_modules', '.git'])

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out)
    } else if (EXT.has(path.extname(entry.name).toLowerCase())) {
      out.push(full)
    }
  }
  return out
}

const files = walk(ROOT)
const report = []

for (const file of files) {
  const raw = fs.readFileSync(file)
  let text = raw.toString('utf8')
  // BOM 要保住：.ps1 丢了它就跑不起来。写回时原样补上。
  const hadBOM = text.charCodeAt(0) === 0xfeff
  if (hadBOM) text = text.slice(1)

  let total = 0
  const hits = []
  for (const [from, to] of MAP) {
    if (!text.includes(from)) continue
    const n = text.split(from).length - 1
    text = text.split(from).join(to)
    total += n
    hits.push(`${from}  →  ${to}  ×${n}`)
  }
  if (!total) continue

  if (WRITE) fs.writeFileSync(file, (hadBOM ? '\uFEFF' : '') + text, 'utf8')
  report.push({ file: path.relative(ROOT, file), total, hits })
}

let sum = 0
for (const r of report) {
  sum += r.total
  console.log(`${r.file}  (${r.total})`)
  if (VERBOSE) for (const h of r.hits) console.log(`    ${h}`)
}

console.log(`\n扫了 ${files.length} 个文件，根目录 ${ROOT}`)
if (!sum) {
  console.log('✓ 干净：没有残留的本机路径或用户名。')
  process.exit(0)
}
console.log(`${WRITE ? '已改' : '发现'} ${report.length} 个文件 / ${sum} 处`)
if (!WRITE) {
  console.log('加 --write 才会真的写进去；想逐处看清楚加 --verbose。')
  process.exit(1)
}
