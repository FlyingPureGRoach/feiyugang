#!/usr/bin/env node
/**
 * 一键给空白目录铺一个项目工作区。
 *
 *   node tools\new-workspace.mjs "E:\work\my-project" --preset code
 *
 * 铺六样：AGENT.md（项目规矩）、交接.md（进度与待办）、任务树.md（进度载体）、.gitignore、
 * git 版本库（含首次提交）、tool-scope.json 里的一条档位记录（这个才是脚本真正的价值 —— 不加就得进去重弹一次窗）。
 *
 * 设计上的三个取舍：
 *   1. **不照抄 deep_one 的 AGENT.md**。那份全是「profile 在哪、插件怎么挂」，
 *      换个项目一个字都用不上。这里写的是跨项目真正复用的三条：怎么跑、哪里不能碰、收工更新哪两个文件。
 *   2. **目录非空就不动**。铺地基建在半路上会覆盖别人的东西，必须显式 --force。
 *   3. **写 .dsh 失败不报错，只打印手动指令**。权限在宿主那层，脚本没法自己提权，
 *      与其让整条命令挂掉，不如把「你手敲这句就行」写清楚。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(here, '..')
// 不许写死任何用户名：优先 $DSH_HOME，否则按当前用户算
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const STORE_PATH = join(DSH_HOME, 'tool-scope.json')
const TREE_TEMPLATE = join(workspace, 'specs', '任务树-模板.md')

/** 三个档位就是 dsh-tool-scope 认得的那三个，别自创。 */
const PRESETS = new Set(['code', 'doc', 'all'])

// ── 参数 ─────────────────────────────────────────────
const argv = process.argv.slice(2)
const positional = []
let preset = null
let force = false
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]
  if (a === '--preset') { preset = (argv[i + 1] ?? '').toLowerCase(); i += 1; continue }
  if (a === '--force') { force = true; continue }
  if (a === '--help' || a === '-h') {
    console.log(usage())
    process.exit(0)
  }
  positional.push(a)
}

const target = positional[0] ? resolve(positional[0]) : ''
if (!target) {
  console.error(usage())
  process.exit(1)
}
if (preset !== null && !PRESETS.has(preset)) {
  console.error(`档位只能是 code / doc / all，收到的是「${preset}」。`)
  process.exit(1)
}

const name = positional[1] || target.split(/[\\/]/).filter(Boolean).pop()

function usage() {
  return [
    '用法：node tools\\new-workspace.mjs <目标目录> [项目名] [--preset code|doc|all] [--force]',
    '',
    '  <目标目录>   要铺的空白目录，不存在会自动建',
    '  [项目名]     写进 AGENT.md 与任务树的标题，默认用目录名',
    '  --preset     顺手记进 tool-scope.json，进去就不弹「写代码/写文档/全开」的窗',
    '  --force      目录里已经有文件也照铺（默认拒绝，免得覆盖东西）',
  ].join('\n')
}

// ── 安全闸 ───────────────────────────────────────────
if (existsSync(target)) {
  const entries = readdirSync(target, { withFileTypes: true }).filter(e => !e.name.startsWith('.'))
  if (entries.length > 0 && !force) {
    console.error(`目录里已经有 ${entries.length} 个东西，不铺了：${target}`)
    console.error('确实是新项目、要覆盖就加 --force。')
    process.exit(1)
  }
} else {
  mkdirSync(target, { recursive: true })
}

// ── 一、AGENT.md ────────────────────────────────────
const agentMd = `# ${name} · 项目规矩

> 给接手的我：先读这里知道怎么干活，进度看 [任务树.md](任务树.md)。
> 跨项目的通用在 \`${DSH_HOME}\\AGENT.md\`，这里只写这个项目独有的。

## 这个项目是什么

<一句话：给谁用、解决什么问题。写完删掉这行。>

## 怎么跑

\`\`\`powershell
# 启动
<命令>

# 测试
<命令>
\`\`\`

**命令必须能复制粘贴就跑**。写不清就先跑一遍再写。

## 哪些地方不能碰

- <生成物 / 别人的文件 / 写死不许改的路径>

## 收工要更新

- \`任务树.md\` 的「1. 现在在哪一格」
- 本文的「怎么跑」，如果变了

## 三条规矩

1. **一回合只推一格**，换方向先关掉当前格，别顺手做别的。
2. **说「完成」必须附证据**：能重跑的命令 + 输出，或 \`文件:行号\`。说「测试通过了」不算。
3. **正文超过 20 行就写进文件**，回话只留结论 + 路径。
`

// ── 二、任务树.md（从模板复制，只把标题里的 <项目名> 填掉）──
let treeMd
if (existsSync(TREE_TEMPLATE)) {
  const template = readFileSync(TREE_TEMPLATE, 'utf8')
  treeMd = template.replace('# <项目名> · 任务树', `# ${name} · 任务树`)
} else {
  treeMd = `# ${name} · 任务树\n\n（模板没找到：${TREE_TEMPLATE}，自己写一份）\n`
}

// ── 三、.gitignore ───────────────────────────────────
const gitignore = `# 归档与临时
_archive_*/
*.tmp
*.log

# 依赖与产物
node_modules/
dist/
__pycache__/
.venv/
`

// ── 三·五、交接.md ───────────────────────────────────
// 标准里交接.md 是必有的（冷启动第二份）。空工区也得有它，否则刚铺完体检就红。
const handoffMd = `# 交接

> 现在做到哪、下一步干什么。**每次收工更新这里。**

## 现在做到哪

（刚开张，还没开始。填一句「这个项目要解决什么」再动手。）

## 下一步

1. （填第一件要做的事）

## 待办

| # | 事 | 状态 |
|---|---|---|
| 1 | （填一件具体的、当天能做完的事） | 待做 |

## 最近踩的坑

（一条一行。同类坑攒到三条以上，就拆进 \`knowledge-trees/\`，这里只留一行指针。）
`

// ── 四、档位记录 ─────────────────────────────────────
function rememberPreset(dirPath, presetId) {
  let store = { version: 1, dirs: {} }
  if (existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(STORE_PATH, 'utf8'))
      if (parsed && typeof parsed === 'object') store = parsed
    } catch {
      // 坏 json 就当空的，别把主人的档位记录整份弄丢
    }
  }
  if (!store.dirs || typeof store.dirs !== 'object') store.dirs = {}
  store.dirs[dirPath] = { preset: presetId, decidedAt: new Date().toISOString() }
  writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8')
}

// ── 落盘 ────────────────────────────────────────────
const wrote = []
for (const [file, content] of [
  ['AGENT.md', agentMd],
  ['交接.md', handoffMd],
  ['任务树.md', treeMd],
  ['.gitignore', gitignore],
]) {
  const full = join(target, file)
  if (existsSync(full) && !force) {
    console.log(`  跳过 ${file}（已存在）`)
    continue
  }
  writeFileSync(full, content, 'utf8')
  wrote.push(file)
}

console.log(`铺好了：${target}`)
for (const f of wrote) console.log(`  + ${f}`)

// ── 版本库 ──────────────────────────────────────────
// 顺序不能反：.gitignore 必须先落盘，否则第一次 status 会列出 node_modules 这类噪音。
// git 不在 PATH 或目标已是 git 仓（或它在别的仓里）时安静跳过，绝不让整条命令挂掉。
function initRepo() {
  const gitDir = join(target, '.git')
  if (existsSync(gitDir)) return '已有版本库，跳过'
  try {
    execFileSync('git', ['init', '--initial-branch=main', '--quiet'], { cwd: target, stdio: 'pipe' })
  } catch (error) {
    const code = error?.code ?? error?.message
    return `跳过（调不到 git：${code}）。手敲：cd "${target}" && git init --initial-branch=main`
  }
  try {
    execFileSync('git', ['add', '-A'], { cwd: target, stdio: 'pipe' })
    execFileSync(
      'git',
      ['-c', 'user.name=workspace-setup', '-c', 'user.email=workspace-setup@localhost',
        'commit', '--quiet', '-m', '初始工作区骨架'],
      { cwd: target, stdio: 'pipe' },
    )
    return '已建仓并做了首次提交'
  } catch (error) {
    const code = error?.code ?? error?.message
    return `已建仓，但首次提交没成（${code}）。手敲：cd "${target}" && git add -A && git commit -m 初始工作区骨架`
  }
}

console.log(`  + .git/ ${initRepo()}`)

if (preset !== null) {
  try {
    rememberPreset(target, preset)
    console.log(`  + 档位记录：${target} → ${preset}`)
  } catch (error) {
    console.log('')
    console.log(`记档位失败了（${error?.code ?? error?.message}）。手动加一条也行：`)
    console.log(`  文件：${STORE_PATH}`)
    console.log(`  在 dirs 里加："${target.replace(/\\/g, '\\\\')}": { "preset": "${preset}", "decidedAt": "..." }`)
  }
}

console.log('')
console.log('接下来：')
console.log(`  1. 打开 ${join(target, 'AGENT.md')}，把「这个项目是什么」和「怎么跑」填掉`)
console.log(`  2. 打开 ${join(target, '任务树.md')}，把格 1 的交付物与验收标准填掉`)
if (preset === null) {
  console.log(`  3. 想固定档位就重跑一遍带 --preset，或者第一次进去时在弹出的选项里选`)
} else {
  console.log(`  3. 重启 DSH 后进这个目录，档位「${preset}」直接生效，不会再弹窗`)
}
