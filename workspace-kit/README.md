# 飞鱼港 · 通用工作区底座（workspace-kit）

> 给任何项目一套能自己核对的工作区：短规则、短交接、一条事实只写一处。当前版本 `0.2.0`，已在 `deep_one` 落地：旧日常脚本改为薄包装，旧账迁成带 legacy 来源的事件，DSH 专用检查在 `tools/ws-modules/` 适配器里。其它工作区由 `skills/feiyugang-workspace/bootstrap.mjs` 引导接入。

## 它管什么

- **一个静态配置** `workspace.json`：预设、启用的模块、目录路径和限额。配置坏了报出文件和行号，`verify` / `doctor` 仍尽量做只读检查。
- **生成物**：知识索引、决策 active 索引、交接自动状态块，以及 `.workspace/cache/` 下的生成清单、工作区状态基线和测试快照。生成物带所有权记录，手改过的会先备份到 `_archive_backup/ws-kit/` 再重建。
- **不可变事件**：`events/<流水>/<YYYY-MM>/<时间戳>-<随机>.json`，一条事实一个文件，写完不改。流水与类型固定对应，`tests.run` 会同时写测试快照。
- **体检**：`verify` 检查链接、字数上限、成员、配置与生成物；`doctor` 检查漏整理、过期知识、过期交接/测试、坏事件、漏校验等。

## 命令

在工作区根目录执行（Node 22+，纯标准库，无第三方依赖）：

```bash
node tools/workspace-kit/ws.mjs init <目录> --preset <minimal|code|doc|all> --name "项目名"
node tools/workspace-kit/ws.mjs generate [--adopt]
node tools/workspace-kit/ws.mjs verify [--now <ISO时间或日期>] [--json]
node tools/workspace-kit/ws.mjs doctor [--json]
node tools/workspace-kit/ws.mjs event add <流水> <类型> '<JSON内容>' [--actor 名字]
node tools/workspace-kit/ws.mjs event list [--stream <流水>]
node tools/workspace-kit/ws.mjs archive [--before YYYY-MM] [--no-events] [--no-decisions]
node tools/workspace-kit/ws.mjs status [--json]
```

- 流水：`tests` / `verify` / `handoff` / `version` / `repair` / `notes`
- 事件类型：`tests.run` / `verify.run` / `handoff.update` / `version.change` / `repair` / `note`
- 退出码：`0` 正常；`1` 校验失败、冲突或提醒；`2` 用法、配置或环境错误。
- 运行目录不在工作区根时加 `--root <目录>`；通用参数还有 `--now`、`--json`、`--help`、`--version`。
- `archive` 只移动不删除：默认把 `--now` 所在月份之前的事件文件移到 `_archive_backup/ws-kit/events/`，把 `superseded` / `archived` 的决策移到 `decisions/_archive/`，并刷新决策索引；目标已存在时整批不动，重复执行不会重复移动。

## 预设

| 预设 | 初始化什么 |
|---|---|
| `minimal` | `AGENT.md`、`交接.md`；启用 core、links、limits（检查入口、链接、字数） |
| `code` | 在 minimal 基础上启用 knowledge、decisions 模块，并建对应目录 |
| `doc` | 与 code 相同，交接上限放宽（3000 字符） |
| `all` | 与 code 相同，决策条数/字符上限比 code 略宽 |

事件和状态命令属于核心功能，各预设都可使用；`events/` 目录在第一次写事件时自动创建。

初始化只往空目录或没有同名入口文件的目录写；不会覆盖已有工作区。

## 一次典型流程

```bash
# 1. 初始化并生成索引
node tools/workspace-kit/ws.mjs init my-work --preset code --name "我的项目"
cd my-work
node tools/workspace-kit/ws.mjs generate

# 2. 改完叶子/决策/交接后重新生成，再静态核对
node tools/workspace-kit/ws.mjs generate
node tools/workspace-kit/ws.mjs verify

# 3. 记一条真实测试结果（会写测试快照）
node tools/workspace-kit/ws.mjs event add tests tests.run '{"exit":0,"passed":19,"failed":0}'

# 4. 收工前体检
node tools/workspace-kit/ws.mjs doctor
```

## 自定义模块

在 `workspace.json` 的 `modules` 里加入相对路径（如 `tools/mods/abc.mjs`），模块默认导出：

```js
export default {
  id: 'abc',
  apiVersion: 1,
  requires: ['git'], // 可选：providers 里没提供时跳过并提醒
  generate(ctx) { return { writes: [{ path: 'generated/abc.txt', content: '...' }] }; },
  check(ctx) { return { findings: [] }; },
};
```

自定义模块抛错、未知模块或接口不对时只报那一项，不拖垮内置检查；它的生成物同样登记所有权、手改前先备份。

## 跑测试

```bash
node --test tests/*.test.mjs
```

Windows 沙箱里子进程 `spawn` 可能报 `EPERM`，测试需要完整权限运行。当前 21 条测试覆盖：四种预设初始化、生成/手改备份/冲突与 `--adopt`、自动状态块保 BOM/CRLF、受限 frontmatter、链接与字数上限、doctor 全链路、配置错误定位、12 个并发事件写入、测试快照失效、故障模块隔离、自定义模块与 provider、自定义路径/嵌套工作区、120 篇叶子规模冒烟，以及事件月底轮转和失效决策归档。

## 现在到哪 / 边界

- `deep_one` 已接入：`verify.mjs`、`bump.cjs`、`board.mjs`、`workspace-report.mjs` 是调用本底座的薄包装；旧 `ledger.json` 只读存档，166 条旧账已迁成 `legacy` 来源的事件。旧 `tools/new-workspace.mjs` 未改，仍走旧铺法。
- `ws bump` 还没做，`deep_one` 的版本维护仍由 `tools/bump.cjs` 包装器写 `version.change` / `tests.run` 事件。
- DSH 会话适配器还在推进：第一、二阶段已做；第三阶段（prompt 钩子先干跑记录，不拦截）尚未开工。
- 项目自定义模块目前按相对路径加载；模板与限额细节以 `presets/*.json` 和 `lib/config.mjs` 为准。
- 测试数只有真实跑过 `tests.run` 才写快照，不会拿旧数字充数；`verify` 静态对账与 `test-all` 真跑测试保持两份结果。
