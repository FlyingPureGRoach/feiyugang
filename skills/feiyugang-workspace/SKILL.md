---
name: feiyugang-workspace
description: 仅在用户明确要求「接入飞鱼港工作区」「用 workspace-kit 整理或检查这个工作区」，或点名 workspace-kit / feiyugang-workspace 时使用：先用 check.mjs 看接入状态，需要时用 bootstrap.mjs 接入，再按用户这次的要求运行 ws generate / verify / doctor / event。
---

# 飞鱼港工作区（workspace-kit）

这是按需使用的工作区底座：规矩短、交接短、一个事实只写一处。
底座就是工作区自己的 `tools/workspace-kit/` + `workspace.json`，只用 Node 标准库，不依赖 DSH。

**只有用户明确要求接入或整理飞鱼港工作区时才动它。** 普通项目里写代码、查资料、做调研时，按项目现有规矩干活，不主动铺底座、不主动体检或记流水。被明确叫到时，先看工作区现状，再按下面的步骤做；已有文件只补不删。

## 一、先看工作区现状

```powershell
# 只读体检（不传目录默认查当前目录）
node "<skill目录>\check.mjs" "."

# 已接入时查看状态
node tools/workspace-kit/ws.mjs status
```

- `workspace.json` 和 `tools/workspace-kit/ws.mjs` 都在 → 已接入，继续读当前工作区的 `AGENT.md`、`交接.md`，按下面「日常怎么用」干活。
- 两个都没有 → 只有用户这次明确要求接入时，才按「接入底座」把 kit 放进来；如果用户只是让你看看或整理别的，报告「未接入」就够了，不要擅自铺。
- 只有一个 → 半接入，先问主人怎么处理，别覆盖。

## 二、接入底座

`bootstrap.mjs` 和 `check.mjs` 在本 skill 目录里；`workspace-kit` 源码在飞鱼港仓库的 `workspace-kit/`。
把仓库位置用 `--kit` 或环境变量 `FEIYUGANG_KIT` 指过去（脚本也会从当前目录向上找 `feiyugang/workspace-kit` 或 `workspace-kit`）。找不到就问主人仓库在哪，不要从网上随便拉一份。

```powershell
node "<skill目录>\bootstrap.mjs" "<工作区目录>" --preset code --name "<项目名>" --kit "<飞鱼港仓库>\workspace-kit"
```

`--preset`：

| 预设 | 适合 | 做什么 |
|---|---|---|
| `minimal` | 很小的工区 | `AGENT.md`、`交接.md`；检查入口、链接、字数 |
| `code` | 写代码（默认） | 在 minimal 上加 `knowledge-trees/`、`decisions/` 与索引 |
| `doc` | 写文档 | 与 code 相同，交接字数上限放宽 |
| `all` | 全都要 | 与 code 相同，决策上限略宽 |

脚本会做：

- **空工作区**：调 `ws init` 铺模板、底座、配置并生成索引。
- **老工作区**（已有 `AGENT.md` 或 `交接.md`）：只新增 `tools/workspace-kit/` 和 `workspace.json`，**不改已有文件**；随后尝试 `generate` → `verify`。
- 退出码 `0` 成功；`1` 已放好底座但生成/核对还有问题要处理（输出会列出来）；`2` 用法、kit 位置或半接入问题。

### 老工作区接入常见问题

1. **`auto-block-malformed`：`交接.md` 找不到自动块 status**
   在 `交接.md` 末尾补一对标记，原有内容一个字不动：

   ```markdown
   <!-- ws:auto:begin:status -->
   > 自动状态块由 `ws generate` 维护；不要在标记内手写。
   <!-- ws:auto:end:status -->
   ```

   然后重跑 `node tools/workspace-kit/ws.mjs generate`。

2. **`generated-conflict`：旧 `knowledge-trees/index.md` 或 `decisions/index.md` 已存在、没有所有权记录**
   先备份原文件到 `_archive_backup/`（只移动/复制，不删除）。旧索引只是自动列表 → 运行 `node tools/workspace-kit/ws.mjs generate --adopt`；旧索引里有人手写的说明 → 先把说明合并到合适的位置（知识叶子或 `specs/`），确认后再 `--adopt`。拿不准就问主人。

3. **`ws verify` 报字数超限**
   先别自行删减有用内容。向用户说明超了多少，再商量是把细节移到 `knowledge-trees/`（一个坑一篇）、`logs/` 或 `specs/` 并留指针，还是调整 `workspace.json` 的 `limits`；不要截断重要信息。

4. **没有 `.git/`**
   先写 `.gitignore`（至少 `node_modules/`、`_archive_*/`、`*.log` 等噪音），再 `git init --initial-branch=main` 并做首次提交；顺序不能反。已有 git 仓且工作区脏，先看 `git status` 决定哪些该忽略。

5. **接入或修完后**，按用户这次的要求重跑相关命令并把结果说清；平时干活不需要每轮都跑全套。

## 三、日常怎么用

下面这些是用户明确要用 workspace-kit 办事时可用的工具，按这次要办的事挑着用，不是每个任务收工都要全跑一遍。在工作区根目录执行（不在根目录时加 `--root <目录>`）：

```powershell
node tools/workspace-kit/ws.mjs generate       # 用户要求重建时：索引和自动状态块
node tools/workspace-kit/ws.mjs verify         # 用户要求核对时：链接、字数、成员、配置、生成物
node tools/workspace-kit/ws.mjs doctor         # 用户要求体检时：过期交接、过期知识、坏事件、漏校验
node tools/workspace-kit/ws.mjs event add tests tests.run '{"exit":0,"passed":12,"failed":0}'   # 用户要求登记测试结果时
node tools/workspace-kit/ws.mjs event list
node tools/workspace-kit/ws.mjs archive --before 2026-11   # 只移动不删除：旧事件进归档、失效决策进 decisions/_archive/
```

- 流水：`tests` / `verify` / `handoff` / `version` / `repair` / `notes`；类型固定对应：`tests.run` / `verify.run` / `handoff.update` / `version.change` / `repair` / `note`。
- 退出码：`0` 正常；`1` 校验失败、冲突或提醒；`2` 用法、配置或环境错误。
- 事件是 `events/<流水>/<YYYY-MM>/<时间戳>-<随机>.json`，一条一个不可变文件；`tests.run` 会写测试快照。别手改事件文件，别新增不存在的流水/类型。
- 旧账 `ledger.json` 若存在，只当历史档案，不再往里写。

### 东西放哪

| 文件 | 放什么 | 多久动 |
|---|---|---|
| `AGENT.md` | 这是什么地方、怎么干活、别碰什么、进来先读哪 | 几乎不变 |
| `交接.md` | 做到哪、下一步、待办；自动状态在 `ws:auto:begin:status` 标记之间 | 每次收工 |
| `knowledge-trees/` | 踩过的坑、能复用的经验，一个坑一篇 | 踩新坑时 |
| `decisions/` | 重要取舍记录；失效决策用 `archive` 归档 | 拍板时 |
| `logs/` | 按天流水，只追加 | 事后补 |
| `specs/` | 方案、工单、调研、审计 | 一个项目一批 |
| `tools/` | 能重复跑的小脚本 | 需要才加 |
| `events/` | 不可变事件流水 | 自动追加 |

**文件名必须是 `AGENT.md`（单数）**，DSH 的 agent-md 插件只认单数；看到 `AGENTS.md` 先跟主人确认后改名。
**一个事实只写一处**，其他地方留链接/指针。`AGENT.md` 和 `交接.md` 只放规矩和当前状态；历史流水进 `logs/`，长知识进 `knowledge-trees/`。

### skill 的产出放哪

| skill | 产出 | 放哪 |
|---|---|---|
| `research` / `to-spec` / `to-tickets` / `wayfinder` | 调研、规格、工单、决策地图 | `specs/` |
| `code-review` | 评审意见 | `specs/` |
| `grill-me` | 质疑结论 | `specs/` 或 `交接.md` |
| `tdd` / `implement` | 代码与测试 | 源码目录 + `tests/` |
| `diagnosing-bugs` | 根因与复现 | `knowledge-trees/`，一坑一篇 |
| `retro` | 改进项 | 当场修；结果进 `logs/` |
| `handoff` | 交接 | 写进 `交接.md` |
| `domain-modeling` | 术语表、ADR | `specs/` |

## 四、不要做

- **用户没明确要求时，不要给普通项目铺这套底座，也不要每轮主动跑体检、记流水或追着用户补文档。**
- **不要覆盖已有工作区文件，不要整目录覆盖，不要删除。** 要清空或大改先问主人。
- **`ws verify` 报字数超限时，不要自行砍掉有用内容。** 向用户说明情况，再商量移到叶子/归档，还是调整 `workspace.json` 的 `limits`。
- **不要绕过 `workspace-kit` 手改生成物或事件文件。** 改源头（AGENT/交接/叶子/决策），再 `generate`。
- **不要把旧 `ledger.json` 当活账本。** `deep_one` 的旧脚本已是包装器，新工作区不需要它。
- **不要把标准当执法。** `verify` 问的是底线，内容写什么由工作区实际情况决定。
- `workspace-kit` 目前没有 `ws bump`；版本维护用工作区现有的工具（若有 `tools/bump.cjs`）或按 `维护手册.md` 操作。

## 五、维护这份 skill

改真源 `feiyugang/skills/feiyugang-workspace/` 后，把整个目录（`SKILL.md`、`check.mjs`、`bootstrap.mjs`）同步到 DSH 用户 skill 目录 `%USERPROFILE%\.dsh\skills\feiyugang-workspace\`；DSH 启动时自动扫描，不用改配置。
