# 飞鱼港 · Feiyugang

> 给 DeepSeek Harness 装一道闸：**模型说「完成了」，先拿证据来过关。**

模型跑长任务，前半程老实，后半程开始漂：

- 说「已修复」「搞定了」，可这一回合它一条命令都没跑 —— 只是读了几个文件、改了代码。
- 会话重启后忘了当初要干嘛，绕着原地打转。
- 上一轮答应了「下一步去查」，下一轮不提了，任务悄悄地烂在角落。

这不是模型在故意偷懒，是**没人验收**。轮次一关就算完，说明白点：摸鱼划水没有成本。

飞鱼港管验收。名字取自渔港 —— 船进港要查验，鱼获合不合格不是船长自己说了算。

## 五个包

| 包 | 干什么 | 测试 |
|---|---|---|
| **[dsh-turn-gate](packages/dsh-turn-gate)** | 完成门禁 + 每轮证据 + 维护日志注入 + 文档归属核验 + 新会话报文档长度 + 收工对版本号。**主推**，治长任务漂移 | 396 |
| **[dsh-tool-scope](packages/dsh-tool-scope)** | 按会话目录把工具收窄成 code / doc / all 三档 | 132 |
| **[dsh-html-fence](packages/dsh-html-fence)** | 把标了 `html` 的代码块渲染成沙箱里的活网页：图表、卡片、滑块都在对话里 | 39 |
| **[dsh-light-tool](packages/dsh-light-tool)** | DLT 工具链：每轮花费与余额、PDF·Word·Excel 读写、编译环境表、直接执行程序 | 94 |
| **[dsh-agent-md](packages/dsh-agent-md)** | 用 `AGENT.md` 给会话装人格与规矩（来源 wwsmiler1-bit/dsh-agent-md，只做镜像） | 38 |

五个包都能单独装、单独用。合起来是一套：门禁管「敢不敢说完成」，工具收窄管「有没有多余的手」，网页渲染管「说得清不清楚」，人格管「说话像不像个人」。

> `dsh-bookkeeping`（对话式记账，来自 JohnXu22786/bookkeeping）与本项目无关，已移出这个镜像。

## 通用工作区底座（workspace-kit）

仓库里的 [`workspace-kit/`](workspace-kit/README.md) 不是 DSH 插件，而是给普通项目用的工作区底座：一个 `workspace.json`、自动生成的知识/决策索引与交接状态块、不可变事件流水，以及 `verify` / `doctor` 体检。目标是让规则短、交接短、一条事实只写一处，任何项目不装 DSH 也能用。

当前版本 `0.2.0`，已有 21 条自动测试（`cd workspace-kit && node --test tests/*.test.mjs`）；支持事件按月份归档、失效决策归档（只移动不删除）。已接入 `deep_one`：旧命令 `verify.mjs`、`bump.cjs`、`board.mjs`、`workspace-report.mjs` 改为薄包装，旧账已迁成带 legacy 来源的事件，DSH 专用检查放在 `tools/ws-modules/` 适配器里。其它工作区由配套 skill `feiyugang-workspace` 的 `bootstrap.mjs` 引导接入；维护与升级见 [`workspace-kit/维护手册.md`](workspace-kit/维护手册.md)。

## dsh-turn-gate：它到底怎么拦

轮次真正关闭前，插件查三件事：

1. **它在宣称完成吗** —— 只看这一回合最后一段话。命中「完成 / 搞定 / 修好 / 收工 / 通过」这类词才算；
   带疑问（`吗` `要不要`）、否定（`没完成` `跑不通`）、将来（`接下来` `如果`）的整句都不算。
2. **这回合真验过吗** —— 只认命令类工具（`pwsh` / `dlt_run` / `dlt_build`，可自己加）。
   读文件、改文件**不算验证**；跑了但报错的命令也不算。
3. **同一个回合打回过没有** —— 打回过就放过。没有这条，它每说一次「完成了」就被打回一次，死循环。

三条都过，才用 `agent.steer()` 塞一句话进它下一步的收件箱。轮次因此不关，模型得再走一步：
要么补上验证命令并把输出贴出来，要么改口说清哪部分没验。

另外两件顺带治的：

- **每轮记一条证据**（`~/.dsh/turn-gate.jsonl`）：这一轮改了哪些文件、跑了哪些验证、结论是 PASS / UNVERIFIED。
  事后复盘「它当时说完成，到底验了没有」，翻这个文件就行。
- **项目维护日志**（项目根放一份 `ledger.json`）：每轮把「目标 / 不能碰的规矩 / 最近几条改动」注入回来。
  治会话重启后忘了自己是谁。任务规划归任务计划，这里只记事实。

细节、配置项、已知限制都写在 [包内 README](packages/dsh-turn-gate/README.md)，包括它**不擅长什么**。

## 一个诚实的提醒

判定是**词表启发式，不是理解**。所以：

- 老实说「改完了，这只是文档，不用跑命令」的回合，可能会被误判一次。
- `dryRun` **默认开启**：开箱只记日志、不真拦。先在日志里看一周，觉得准了，再把 `cordis.patch.yml` 里的 `dryRun: false` 取消注释。
- 刻意放过两类：会话恢复后的第一个回合（内存状态是空的）、纯汇报。**宁可漏拦，不误拦**。

不想被误拦就把 `verificationTools` 配成你自己的验证命令，或者直接关掉。

## 安装

### 只要完成门禁（大多数人要的就是这一个）

`dsh-turn-gate` 零运行时依赖，不装别的东西也能单独跑：

```bash
git clone --depth 1 https://github.com/FlyingPureGRoach/feiyugang.git
```

编辑 DSH profile 的 `package.json`（通常在 `~/.dsh/profiles/<profile 名>/package.json`），加一行：

```json
{
  "dependencies": {
    "dsh-turn-gate": "link:/你的绝对路径/feiyugang/packages/dsh-turn-gate"
  }
}
```

在 profile 目录执行 `pnpm install`，重启 DSH。插件靠包内的 `cordis.patch.yml` 自动挂载，配置项也在那个文件里改。

另外四个包就摆在仓库里没被引用，**等于没装**。

想顺带把工具档位也收窄（按会话把工具砍成 code / doc / all 三档），再加一行：

```json
"dsh-tool-scope": "link:/你的绝对路径/feiyugang/packages/dsh-tool-scope"
```

### 五个全装

仓库根是 npm workspaces，整包装也只要一次 `pnpm install`。把要的包逐个加成 `link:` 依赖即可 —— 五个都是这个形式，没有互相依赖。装完重启 DSH。

> 装完如果 DSH 起不来，检查 profile 的 `node_modules/@deepseek-ai/` 下是不是只留了
> `cosmokit` 和 `schemastery` —— 多出来的宿主包副本会被误解析，导致崩溃。

## 跑测试

五个包都是零构建的纯 JS，拉下来直接跑（需要 Node 22+）：

```bash
node --test --test-isolation=none packages/dsh-turn-gate/tests/*.test.mjs
node --test packages/dsh-tool-scope/tests/*.test.mjs
node --test packages/dsh-html-fence/tests/*.test.mjs
node --test packages/dsh-agent-md/tests/*.test.js
node --test --test-isolation=none packages/dsh-light-tool/tests/*.test.mjs
```

沙箱环境里 `node --test` 会因 spawn 子进程被拒而报 `EPERM`，这种情况加 `--test-isolation=none` 单进程跑。

## 工作区底座与配套 skill（feiyugang-workspace）

飞鱼港管「说完成要交证据」。**工作区本身该长什么样**是另一件事，由 skill 管：工作区代理进入一个项目时，按 `skills/feiyugang-workspace/` 的指引检查是否接入 `workspace-kit`；没接入就用 `bootstrap.mjs` 把底座放进当前工作区，再按同一套命令维护。

skill 目录只放两份入口脚本，底座源码在 `workspace-kit/`：

| 文件 | 作用 |
|---|---|
| `skills/feiyugang-workspace/SKILL.md` | 工作区代理的入口说明：接入、体检、日常维护、产出位置 |
| `skills/feiyugang-workspace/bootstrap.mjs` | 给空工作区初始化，或给老工作区只新增底座与配置，不覆盖旧文件 |
| `skills/feiyugang-workspace/check.mjs` | 只读体检：看底座是否接入、入口文件与 git 是否齐 |
| `workspace-kit/` | 底座真源：`ws.mjs`、`lib/`、`presets/`、`README.md`、`维护手册.md` |

**文件名必须是单数 `AGENT.md`。** DSH 的 agent-md 插件只认 `localNames: ['AGENT.md']`，社区惯用的 `AGENTS.md`（复数）写了也进不了上下文。工作区入口仍是 `AGENT.md` 与 `交接.md`，另外由 `workspace-kit` 管知识叶子、决策、事件流水与自动生成的索引/状态块；一个事实只写一处，旧 `ledger.json` 只作历史档案。

### skill 装法

把 `skills/feiyugang-workspace/` 整个目录拷到用户 skill 目录：

```powershell
# Windows: %USERPROFILE%\.dsh\skills\feiyugang-workspace\
# macOS/Linux: ~/.dsh/skills/feiyugang-workspace/
```

拷完（或重启 DSH）自动扫到，不用改任何配置。

### 工作区接入

进入工作区先体检（只读）：

```powershell
node "<DSH_HOME>/skills/feiyugang-workspace/check.mjs" "<工作区目录>"
```

还没接入 `workspace-kit` 时，用 `bootstrap.mjs`（`--kit` 指向飞鱼港仓库的 `workspace-kit/`，或设环境变量 `FEIYUGANG_KIT`）：

```powershell
node "<DSH_HOME>/skills/feiyugang-workspace/bootstrap.mjs" "<工作区目录>" --preset code --name "<项目名>" --kit "<飞鱼港仓库>/workspace-kit"
```

- 空工作区：走 `ws init` 铺 `AGENT.md`、`交接.md`、`workspace.json` 并生成索引。
- 老工作区：只新增 `tools/workspace-kit/` 和 `workspace.json`，不改已有 `AGENT.md` / `交接.md` / 索引；随后尝试 `generate` / `verify`，缺自动块、旧索引冲突、字数超限按 `SKILL.md` 的指引只补不删。
- `--preset`：`minimal`（最小）/ `code`（代码，默认）/ `doc`（文档，交接上限放宽）/ `all`（全都要）。

接入后日常命令：

```powershell
node tools/workspace-kit/ws.mjs generate   # 叶子/决策/交接改后重建索引与自动状态块
node tools/workspace-kit/ws.mjs verify     # 静态核对
node tools/workspace-kit/ws.mjs doctor     # 收工体检
node tools/workspace-kit/ws.mjs event add tests tests.run '{"exit":0,"passed":12,"failed":0}'
```

完整说明见 [skills/feiyugang-workspace/SKILL.md](skills/feiyugang-workspace/SKILL.md)。

## 脱敏自查

`tools/scrub-paths.mjs` 用来找出仓库里残留的本机绝对路径和用户名：

```bash
node tools/scrub-paths.mjs            # 只报告，一个字节都不改（默认）
node tools/scrub-paths.mjs --write    # 真的换成中性占位
node tools/scrub-paths.mjs --verbose  # 连每一处命中都打出来
```

真实路径不写死在脚本里，运行时从 `homedir()` 和当前目录推导（也能用 `--workspace` / `--home` 手动指定），所以脚本本身可以安全公开。在本仓库里跑，结果应该是「✓ 干净」。

为什么留这么个东西：这份仓库是从一台具体机器的开发目录里分出来的，手动脱敏一次容易漏。它既是自查工具，也是同步闸门 —— 以后从工作目录搬新代码进来，跑一遍就知道有没有又把自己的 `C:\Users\你的名字` 带进去。

## 仓库结构

```
feiyugang/
├── packages/
│   ├── dsh-turn-gate/     完成门禁（主推）
│   ├── dsh-tool-scope/    工具档位
│   ├── dsh-html-fence/    对话里的活网页
│   ├── dsh-light-tool/    DLT 工具链
│   └── dsh-agent-md/      AGENT.md 人格（来源 wwsmiler1-bit）
├── skills/
│   └── feiyugang-workspace/  工作区底座引导（配套 skill）
│       ├── SKILL.md          接入、体检、日常维护指引
│       ├── bootstrap.mjs     新/老工作区接入 workspace-kit
│       └── check.mjs         只读体检
├── workspace-kit/          通用工作区底座（0.2.0）
│   ├── ws.mjs              命令行入口
│   ├── lib/ presets/       引擎、模块、预设
│   ├── README.md           用法
│   └── 维护手册.md          维护与升级
├── tools/
│   ├── new-workspace.mjs    旧版骨架脚本（deep_one 仍保留）
│   └── scrub-paths.mjs      脱敏自查（找残留的本机路径）
├── CHANGELOG.md
├── LICENSE
└── package.json           工作区根（npm workspaces）
```

每个包自成一体：自己的 `package.json`、`cordis.patch.yml`、`CHANGELOG.md`、测试。

## 许可与来源

整体 MIT。其中两个包是收编 / 移植来的，版权与来源照原样保留：

| 包 | 来源 | 版权 |
|---|---|---|
| `dsh-light-tool` | fork 自 DLT（DeepSeek Light Tool） | Copyright (c) 2026 L2959159224@Outlook.com |
| `dsh-agent-md` | 上游人格配置插件（wwsmiler1-bit/dsh-agent-md） | Copyright (c) 2026 smile |

`dsh-turn-gate`、`dsh-tool-scope`、`dsh-html-fence` 是本仓库原创。
