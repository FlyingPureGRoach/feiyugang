---
name: feiyugang-workspace
description: Audit or set up a project workspace against the six-file standard (AGENT.md, 交接.md, knowledge-trees/, logs/, specs/, tools/); use when starting a new project directory or asked to check, standardize, or tidy an existing workspace.
---

# 工作区标准

任何工作区都按同一套骨架摆文件：**两个必有 + 四个按需**。
改造老工区成本最低的第一步是体检，不是重写。

## 装法

把整个 `feiyugang-workspace/` 目录拷到 DSH 的用户 skill 目录：

```powershell
# Windows: %USERPROFILE%\.dsh\skills\feiyugang-workspace\  (SKILL.md + check.mjs)
# macOS/Linux: ~/.dsh/skills/feiyugang-workspace/
```

DSH 启动时自动扫这个目录，不用改任何配置。拷完在会话里就能看到 `feiyugang-workspace`。

## 一、标准

| 东西 | 必有? | 放什么 | 起什么作用 | 多久变一次 |
|---|---|---|---|---|
| `AGENT.md` | **必有** | 这是什么地方、有什么规矩、别碰什么、进来先读哪 | 冷启动第一份，让 AI 一进门就知道怎么干活 | 几乎不变 |
| `交接.md` | **必有** | 做到哪、下一步、待办、刚踩的坑 | 冷启动第二份，接着上一轮往下干 | 每次收工 |
| `.git/` 版本库 | **必有** | 全部历史（不是放东西的地方，是整个区的底卷） | 命令行改的文件也看得见、改坏了能回滚 | 每次提交 |
| `knowledge-trees/` | 按需 | 踩过的坑、能复用的经验 | 跨项目查「这错我是不是见过」 | 偶尔新增 |
| `logs/` | 按需 | 按天一个文件的流水 | 事后查「某天改了什么」 | 只往后加 |
| `specs/` | 按需 | 方案、工单、审计报告 | 动手时的决策依据 + 事后「当初为什么这么干」 | 一个项目一批 |
| `tools/` | 按需 | 能重复跑的小脚本 | 做事的手，不是知识也不是方案 | 需要才加 |

为什么只有这三个是必有：任何一次冷启动都必须回答「这是什么地方」「干到哪了」，
而**「这轮到底改了哪些文件」只有版本库答得准**——见下一节。

**文件名必须是 `AGENT.md`（单数）。** 社区惯用的 `AGENTS.md`（复数）DSH 的 agent-md 插件不认
（`<DSH_HOME>\profiles\desktop\node_modules\dsh-agent-md\lib\index.js` 里写死了 `localNames: ['AGENT.md']`），
写了也进不了上下文——名字错了，整份规矩等于没写。

**最关键的一条：一个事实只写一处**，其他地方留指针。
同一个坑既写进交接又写进知识树，改的时候要动两处，漏一处两边就开始打架。

### 版本库：为什么它是必有

`git init` 一条命令，不联网、不要账号、不占空间（`.git/` 通常几 MB）。

它解决的是**别的办法解决不了的两个问题**：

1. **「这一轮改了哪些文件」只有它答得准。** 能盯住工具调用的门禁，盯不住命令行的
   `Set-Content`、`Out-File`、`> file`、`sed -i`。而 `git status --porcelain` 一跑就全知道，
   不管改动来自哪个工具、哪个进程、甚至你自己手动保存的编辑器。
2. **改坏了能回来。** 备份目录需要人记得建；版本库不需要——只要提交过，`git checkout -- <文件>`
   一句话就回来。手工备份靠自觉，版本库靠机制。

**顺序不能反**：先写 `.gitignore`，再 `git init`。反了的话第一次 `git status`
会列出 `node_modules/`、归档区、大素材，几千行噪音，人和工具都不愿意看。

`.gitignore` 至少要有这几类：

```gitignore
node_modules/
_archive_*/
*.log
原料/          # 大素材，几百 MB 的别进仓
.DS_Store
```

**已经是大仓的子目录时**（比如它本来就是某个仓库里的一部分）：要么在父仓 `.gitignore` 里排除它，
要么把它做成 submodule。别让两个仓互相包含。

### 门禁查哪几份（这条决定东西该放哪）

飞鱼港的门禁插件会核验「内容有没有放错位置」，但**它的管辖范围只有两份文件**：

| 文件 | 被查什么 | 写错了会怎样 |
|---|---|---|
| `AGENT.md` | 历史流水、操作细节 | 回合末被打回，要求挪走 |
| `交接.md` | 同上 | 同上 |
| 其它（`logs/`、`specs/`、`TOOLS.md`、`README.md`…） | **不查** | 没人管 |

听上去像漏洞，其实是刻意的：只有这两份「跟着每次改动走」，才值得每轮核验一遍。
但它带出一个必须记住的结论 —— **写对位置不只是整洁问题，是「能不能被检查到」的问题**：

- 规矩写进 `AGENT.md` → 违反了会被拦
- 现在状态写进 `交接.md` → 写成流水会被拦
- 历史流水写进 `logs/` → 本来就该这样，而且它整份豁免
- **历史流水写进 `交接.md` → 会被拦**（表格形态也算，1.5.2 起）
- 规矩写进 `README.md`、状态写进 `TOOLS.md` → 没人管，等于没写

所以摆文件之前先问一句：**这条东西以后需要被机器盯着吗？** 需要，就放进那两份里。

## 二、体检（先跑这个）

```powershell
node "<DSH_HOME>/skills/feiyugang-workspace/check.mjs" "<工作区目录>"
```

不传目录就查当前目录。只读，不改任何文件。退出码：0 必备齐 / 1 缺必备 / 2 用错。

## 三、新工作区：一条命令铺好

```powershell
node tools/new-workspace.mjs "<新目录>" --preset code
```

`new-workspace.mjs` 在本仓库的 `tools/` 下（也可能在你某个工作区的 `tools/` 里），按实际位置调。
`--preset` 三档：`code`（写代码）/ `doc`（写文档）/ `all`（全都要）。
铺出 `AGENT.md` + `任务树.md` + `.gitignore` + **`git init` 与首次提交**，并把档位记进 `<DSH_HOME>/tool-scope.json`。

它内部保证的顺序是 **先写 `.gitignore` → 再 `git init` → 再首次提交**（`init --initial-branch=main`，
提交信息「初始工作区骨架」）。第二次在新目录跑不会重初始化，只补缺的文件。

**别照抄别的工作区。** 每个区的规矩不一样，抄来的「别碰什么」往往是错的。
`AGENT.md` 里只写这个区特有的东西：这是什么地方、有什么坑、进来先读哪两份文件。

## 四、老工作区：只补不删

1. 先跑体检，看清缺哪项。
2. 有 `AGENTS.md`（复数）→ 改名成 `AGENT.md`，**内容一个字节都不用动**。改完顺手查一下文件里的自指
   （标题、链接、正文里的「只许 AGENTS.md 一个文件」这类话），一起改掉。
3. 缺 `AGENT.md` → 先摸清这个区在干什么（读它已有的文档、看目录结构和最近改动），再写四件事：
   这是什么地方 / 怎么干活 / 别碰什么 / 进来先读哪。**摸不清就先问用户，别编。**
4. 缺 `交接.md` → **从现状提炼，不要编**：写「现在做到哪 / 下一步干什么 / 待办」。
   宁可短，也别写一堆没发生的计划。
5. **绝不删除、绝不覆盖已有内容。** 只移动、只新增。要清空先问用户。
6. **没有 `.git/` 就补一个**：先看有没有 `.gitignore`，没有就照「版本库」那节写一份，
   然后 `git init --initial-branch=main` + 首次提交。**顺序不能反**。
   有 `.git/` 但工作区脏的话，别急着提交——先 `git status` 看清楚它为什么脏，脏的东西该进
   `.gitignore` 就补进去，别把垃圾一起提交上去。
7. 改完重跑体检，把输出贴出来。

## 五、skill 的产出放哪

skill 产出的东西落在上面六个格子里，不单独建目录：

| skill | 产出 | 放哪 |
|---|---|---|
| `research` | 调研报告 | `specs/` |
| `to-spec` / `to-tickets` / `wayfinder` | 规格、工单、决策地图 | `specs/` |
| `code-review` | 评审意见 | `specs/` |
| `grill-me` / `grilling` | 对方案的质疑与修正 | 不单独落盘，结论进 `specs/` 或 `交接.md` |
| `tdd` / `implement` | 代码 + 测试 | 源码目录 + `tests/` |
| `diagnosing-bugs` | 根因与复现步骤 | `knowledge-trees/`，一个坑一篇 |
| `retro` | 改进项 | 当场修；改了什么进 `logs/` |
| `handoff` | 交接文档 | 直接写进 `交接.md` |
| `domain-modeling` | 术语表、ADR | `specs/` |

再在 `AGENT.md` 里留一行「这个区常用哪几个 skill」，冷启动就知道该喊谁，不用临时想。

## 六、不要做的事

- **别为了齐整硬凑按需项。** 没有方案就别建空 `specs/`，空目录只会让下一个 AI 以为这里该有东西。
- **别用 `robocopy /MIR` 或整目录覆盖。** 会抹掉那个区自己写的内容。
- **别在 `AGENT.md` 里抄知识树或交接的内容。** 那里只放指针。
- **别把标准当执法。** 体检问的是「缺不缺」，不是「够不够好」。内容写什么、写多少，由那个区的实际情况决定。
