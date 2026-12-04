# 更新日志

本仓库的发版记录。每个包的详细改动在各包自己的 `CHANGELOG.md` 里。

## v1.5.2 — 2026-12-05

**turn-gate 1.5.2：抓得到表格形态的历史流水**

查一个真实工作区（毕业项目）时发现的漏：它的 `交接.md` 里有一张 24 行的「## 已完成」表，
每行 `| 2026-11-21 | 选题确认 | … |`。拿 1.5.1 去扫 —— **0 处命中**，因为判据要求日期在行首，
而表格行的行首是竖线。

- R1 新增表格形态：第一格是日期的行也算流水。
- 表格行**不要求**完成态动词 —— 那张表里大半行是名词（「选题确认」「训练代码」），
  光加日期形态仍然抓不到。第一格是日期本身就是强信号。
- 旧结构 `工作区变动记录.md` 废弃，R1 判出来的去向改指 `logs/`（一天一个文件）。

真文件复核：毕业项目 `交接.md` 24 处全抓到，deep_one 自己 129 个 markdown 0 处误伤。
测试 252 → 256 全过。
## v1.5.1 — 2026-12-04

**turn-gate 1.5.1：收窄文档归属核验的管辖范围**

1.5.0 上线当天就发现误报 —— 重启后拿新规则扫工作区真实的 47 个 markdown，7 处被误判成「内容放错位置」：

| 文件 | 误报数 | 内容 |
|---|---|---|
| `TOOLS.md` | 4 | 操作手册里的 shell 代码块被判成「操作细节该挪去知识树」 |
| `V1.1.0.md` | 1 | 同上 |
| `knowledge-trees/index.md` | 2 | 索引条目里的日期被判成「在交接里攒流水」 |

修法：把两条规则的管辖范围都收窄到 `AGENT.md` 与 `交接.md` 两份。复扫 0 命中，252 条测试仍全过。

**为什么 252 条测试全绿还漏了**：那些测试用的都是合成样本，从没扫过真实文件。这条教训写进了 README —— 合成样本全绿不代表真文件不误报。

**配套**

- 新增 `tools/check-test-manifest.mjs`：拿 `tests/` 里实际有几个测试文件，比 `package.json` 的 `scripts.test` 点了几个。漏一个就是假绿灯 —— `pnpm test` 照样绿，那几条根本没跑。
- `tools/scrub-paths.mjs` 支持 `--root`，能扫任意工作区，判定逻辑仍只从本仓库取一份。
- 新增 `skills/feiyugang-workspace/`：DSH skill，管「工作区该怎么摆文件」—— 两个必有（`AGENT.md`、`交接.md`）+ 四个按需（`knowledge-trees/`、`工作区变动记录.md`、`specs/`、`tools/`）。带只读体检脚本 `check.mjs`，退出码 0 齐 / 1 缺 / 2 用错。
- 新增 `tools/new-workspace.mjs`：一条命令给空白目录铺工作区骨架（`AGENT.md` + `任务树.md` + `.gitignore`），并把工具档位记进 `<DSH_HOME>/tool-scope.json`。路径取 `$DSH_HOME` 或当前用户家目录，不写死用户名。

飞鱼港管「说完成要交证据」，这个 skill 管「工作区本身长什么样」—— 一件事一个工具，别指望一道闸全包。

## v1.5.0 — 2026-12-04

**turn-gate 1.5.0：加第四道闸 —— 文档归属核验**

前三道闸管的是「有没有验证」，这道管「内容写没写对地方」：一条事实写错文件就报，比如把历史流水写进 `交接.md`、把操作细节写进 `AGENT.md`。

新增三个模块：

- `lib/doc-placement.js` —— 纯函数判定，`checkPlacement(filePath, content, rules)`。规则两条：R1 管「攒流水」，R2 管「操作细节 / 命令块」。豁免 `工作区变动记录.md`、`specs/**`、`_archive_*`、`feiyugang/**`。
- `lib/doc-placement-config.js` —— 规则可外置到 `~/.dsh/doc-placement.json`，`mode` 支持 `off` / `warn` / `block`（默认 block）。配置读坏了会退回默认并留告警，**不允许悄悄变成什么都不查**。
- `lib/doc-placement-hook.js` —— 回合末接线，同一轮最多打回一次，文案给准确去处。

测试 215 → 252。

## v0.1.0 — 2026-12-04

首次开源。五个包 + 脱敏 + 顶层 README / LICENSE / `.gitignore` / `.gitattributes`。

- `dsh-turn-gate` 1.4.14、`dsh-tool-scope` 1.0.3、`dsh-bookkeeping` 1.0.3、`dsh-light-tool` 1.0.5、`dsh-agent-md` 1.0.0。
- 脱敏：本机路径、用户名、临时日志全部换成中性占位（21 个文件 75 处），并配了 `tools/scrub-paths.mjs` 自查工具。
