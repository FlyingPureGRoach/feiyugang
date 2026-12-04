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

| 文件 | 必有? | 放什么 | 起什么作用 | 多久变一次 |
|---|---|---|---|---|
| `AGENT.md` | **必有** | 这是什么地方、有什么规矩、别碰什么、进来先读哪 | 冷启动第一份，让 AI 一进门就知道怎么干活 | 几乎不变 |
| `交接.md` | **必有** | 做到哪、下一步、待办、刚踩的坑 | 冷启动第二份，接着上一轮往下干 | 每次收工 |
| `knowledge-trees/` | 按需 | 踩过的坑、能复用的经验 | 跨项目查「这错我是不是见过」 | 偶尔新增 |
| `logs/` | 按需 | 按天一个文件的流水 | 事后查「某天改了什么」 | 只往后加 |
| `specs/` | 按需 | 方案、工单、审计报告 | 动手时的决策依据 + 事后「当初为什么这么干」 | 一个项目一批 |
| `tools/` | 按需 | 能重复跑的小脚本 | 做事的手，不是知识也不是方案 | 需要才加 |

为什么只有这两个是必有：任何一次冷启动都必须回答「这是什么地方」和「干到哪了」。
缺前者会乱动手，缺后者会干重复活、或者把人已经否掉的方案又提一遍。

**文件名必须是 `AGENT.md`（单数）。** 社区惯用的 `AGENTS.md`（复数）DSH 的 agent-md 插件不认
（`<DSH_HOME>\profiles\desktop\node_modules\dsh-agent-md\lib\index.js` 里写死了 `localNames: ['AGENT.md']`），
写了也进不了上下文——名字错了，整份规矩等于没写。

**最关键的一条：一个事实只写一处**，其他地方留指针。
同一个坑既写进交接又写进知识树，改的时候要动两处，漏一处两边就开始打架。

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
铺出 `AGENT.md` + `任务树.md` + `.gitignore`，并把档位记进 `<DSH_HOME>/tool-scope.json`。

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
6. 改完重跑体检，把输出贴出来。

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
