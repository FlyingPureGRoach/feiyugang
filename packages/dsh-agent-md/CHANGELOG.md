# 变更记录

## 1.0.1 — 2026-12-06

**补上 `scripts.test`。** 运行代码零改动，只让四个测试文件能被一条命令串起来跑。

- `package.json` 新增 `scripts.test`：`tests/client.test.js`、`tests/empty-home.test.js`、
  `tests/persona.test.js`、`tests/render.test.js` 四个**逐个串行**跑（`&&` 连接）。
- **为什么串行而不是一次传四个文件**：四个文件都在顶部把 `process.env.DSH_HOME` 指到自己的
  临时目录，而 `--test-isolation=none` 会让它们跑在同一个进程里 —— 后 import 的那个会把前面的
  沙箱覆盖掉，于是一次传四个文件时 `persona.test.js` 的「DSH 工作区表里的目录必须在清单里」
  必挂（实测 38 条里挂 2 条）。串行后每个文件独立进程，**38 条全过**。
- **为什么不能去掉 `--test-isolation=none` 走默认隔离**：本机沙箱下默认隔离要 spawn 子进程，
  直接被拒（`Error: spawn EPERM errno: -4048`），四个文件全挂。所以只能在「串行 + none」这条路上走。
- README 的测试段同步成 38 条。
- **没验的**：`pnpm test` / `npm test` 在本机跑不了 —— `node` 不在 `PATH` 上（脚本内部都以
  绝对路径调用）。这份 `scripts.test` 是给装了 node 的人用的声明，本机验证走的是
  `node --test --test-isolation=none <单个文件>` 逐文件跑。

## 1.0.0 — 2026-12-01

**定版。** 行为与 0.2.0 一致，代码零改动；把「怎么配、怎么验、哪里靠不住」补齐到能对外交付。

- 版本号 `0.2.0` → `1.0.0`。
- 新建本文件（此前没有 CHANGELOG）。
- README 新增「配置项」整节：4 个键（`enabled` / `includeGlobal` / `projectPersonaEnabled` /
  `localNames`）的默认值、含义、落盘位置与手改办法。原来这 4 个开关只在正文各处散着提过。
- README 新增「怎么验证它生效了」整节：把测试实跑结果、注入记录、自检指示灯、`/state`
  握手串成一条「从代码到线上」的证据链。原来「开发与自检」只有跑法没有结果。
- README 新增「已知限制」一节，把原「已知边界」与各处推断收成一张表，并补一条**实测发现**：
  4 个测试文件在 `--test-isolation=none` 下**合并跑会互相污染**（同进程共享 `DSH_HOME`），
  必须逐文件跑才是 38/38。**只记录，未改代码。**
- `package.json` 的 `files` 补上 `CHANGELOG.md`。
- 测试 38 项全过（逐文件跑），无代码改动。

## 0.2.0 — 2026-10-05

修掉「人格明明写了却好像没生效」的四处真问题，并补两道防线。

- `listProjects()` 只回 `exists` 不回正文 → 设置页项目编辑框永远是空的，用户一按保存就把
  项目人格写空。现回正文 + `bytes` + `updatedAt`。
- 顶部横幅只看项目人格 → 只写全局人格的用户被告知「尚未写入任何人格」。现全局与项目一起算，
  并专门点破「两个开关都关」这种配置错误。
- 项目下拉只有登记过的目录 → 现列**本机所有工作区**（`workspace.json` + `sessions/` 目录名 +
  插件登记表三源合并），还能手填路径或调系统选择器挑任意目录。
- 客户端把一个 `useMemo` 写在两处「早返回」之后 → 首帧少调一个 hook、第二帧多调一个，
  真实 React 抛 `Rendered more hooks than during the previous render`，整个「人格」页白屏
  （假 React 测试替身不检查这个，所以测试全绿也照崩）。现挪回早返回之前。
- 新增两道防线：渲染路径的 **hook 调用数一致性断言** + 注册处的**错误边界**（渲染异常显示成
  红字加原始错误消息，不再白屏）。

（`/api/agent-md/pick` 系统「选择文件夹」与「本页已连接宿主」指示灯的确切引入版本**没有逐项
核对**，按 README 现状列在这里，可能早于 0.2.0。）

## 0.1.0 — 0.x 阶段未记录

最初版本：`AGENT.md` 三层文件（项目内 `AGENT.md` → `<DSH_HOME>/agents/projects/<slug>.md` →
`<DSH_HOME>/AGENT.md`）、`systemPrompt.context()` 注入、设置页「人格」可视化编辑。

- 0.1.0 的具体改动内容**没有留下记录**，此条按代码现状与 README 反推，仅供追溯。
