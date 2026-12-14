# Changelog

## 1.0.7 — 2026-12-14

**1214：计费别名补全、高峰判定认法定节假日、落盘日志补级别。**

### 一、`deepseek-flash` 升级到 DeepSeek-V4.1-Flash-1214

官网口径：调用名仍是 `deepseek-flash`，计费表仍是 flash / v4-pro 两列，价格不变
（flash 空闲/高峰：缓存命中 0.02/0.04、未命中 1/2、输出 4/8 元/百万 tokens）。
`MODEL_ALIASES` 补 `deepseek-v4.1-flash-1214`、`deepseek-v4.1-flash` → `deepseek-flash`；
旧名 `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` 仍映射到 Flash（官网说请求由 1214 提供服务并按 Flash 计费）。

### 二、高峰判定认中国法定节假日

- `peakBand` 加入 2026、2027 年国务院办公厅放假安排：周一至周五遇法定节假日全天按空闲；周末及法定节假日全天空闲（含调休上班的周末，按官网「包括周末」口径）。
- 超出表覆盖年份（如 2030）时 `priceUsage` 给一条 warning，不悄悄按普通工作日算。每年 11 月前后国务院发下一年的安排，届时补表。
- `peakRule` 文案同步成官网口径「周一至周五（不含中国法定节假日）」。

### 三、修复落盘日志缺级别前缀

`lib/index.js` 里找不到 `dsh-token-meter` 的降级日志原先 `appendFileSync(` 单独一行，级别 `[warn]` 在下一行，被 `silent-failure.test.mjs` 判红。改成先拼带 `[warn]` 的 `logLine` 再写盘。

测试：`core.test.mjs` 补 3 条（2026/2027 节假日 10 个边界、1214 别名按 Flash 计费、未收录年份 warning），core 28 过 / 0 挂 / 7 跳过；light-tool 自动测试 7 个文件全过、94 项（2026-12-14 本机实测）。

## 1.0.6 — 2026-12-05

**补上一直缺的两件：`scripts.test` 是空的、链接期没人看过。** 运行代码一行没改。

### 一、`package.json` 补 `scripts.test`

```json
"test": "node --test --test-isolation=none tests/*.test.mjs"
```

原先这个字段**根本不存在**，所以 `pnpm test` 在这个包上是空跑 —— 七个测试文件写了却从没被一条命令串起来过。
用 glob 而不是逐个列文件名：Windows 的 `cmd` 不展开通配符，但 Node 21+ 的 `--test`
自己会展开带引号的 pattern，两边都对。

### 二、`tests/link.test.mjs`（4 条）

`dsh-turn-gate` 的同类文件是真 `import()` 入口、断言导出名齐全。**这个包做不到**：

```js
import z from '@deepseek-ai/schemastery'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineTool } from '@deepseek-ai/dsh-tools'
```

后两个被打进 DSH 主程序的 asar、磁盘上根本没有；第一个只在 profile 的 `node_modules` 里。
profile 用 `link:` 挂本包，Node 会 realpath 回 E 盘再往上找 `node_modules`，
永远爬不回 C 盘的 profile ⇒ `import()` 必报 `ERR_MODULE_NOT_FOUND`。
（三个依赖在 `package.json` 里都是 optional 的 peer，方向没错，是运行环境的形状决定了解析不到。）

所以退而求其次、静态读源码。挡得住评审列的两类 —— 「导出了但没提供」「删了导出忘改调用方」；
挡不住求值期的 `ReferenceError`，那要靠真跑。

1. `export { ... }` 行里 `Config` / `apply` / `inject` / `name` 一个不缺，且有 `export default {`
2. `function apply(...)` 存在，且体内真的调了 `service.applyRuntime()`
3. `package.json` 的 `main` 与每个 `exports` 目标都指向真实存在的文件
4. `cordis.patch.yml` 里 `name` 是裸包名、与 `package.json` 的 `name` 一致

第 4 条写的时候踩了一次：这个包的 patch 写的是 `name: 'dsh-light-tool'`（**带单引号**），
turn-gate 那个不带。YAML 两种都合法，正则 `/name:\s*(\S+)/` 会把引号吃进来 —— 断言先红了，加一行
`replace(/^['"]|['"]$/g, '')` 才对。两个包都补了这行。

### 三、`tests/host.test.mjs` 移进 `tests/manual/`

那个文件 20011 字节，是上游写来验「宿主真加载这个插件」的，**同样 import 那三个包，从磁盘跑不了**。
它一直躺在那儿、谁 `pnpm test` 都会撞上。移到 `tests/manual/`（只移动、不删除），
glob 不再匹配它，要手工跑时路径还在。


## 1.0.5 — 2026-12-03

**撤回 1.0.4 的公共底座接入。** 底座三个小件（找家目录 8 行、写日志 12 行、报错降级 8 行）
加起来不到 30 行，为它多一个包、多一个「`pnpm install` 就把 `dsh_plugins\node_modules` 清掉、
接入它的包一起 import 失败」的风险，不划算。

- `lib/core.js`：`dshHome()` 改回包内自己算（`$DSH_HOME` 非空用它，否则 `homedir()/.dsh`），删掉 `@local/port-common` 的 import。
- `lib/index.js:469` `deriveTurnUsage()`：落盘那行改回包内 `appendFileSync` + 超 256KB 轮转成 `dlt.log.1`，仍然带 `[warn]` 级别（`silent-failure.test.mjs` 第 4 条守的就是这个）。
- `lib/index.js:1438` `boot().catch`：降级顺序（warn → info → console.warn）改回包内三行判断。
- `_archive_backup\port-common-20261203\` 保留了底座源码与 12 条测试，哪天真有两个包要共用三个以上小件再取回来。
- 测试数不变（95 实测）；单元测试 4 个文件全过。

## 1.0.4 — 2026-12-03（已由 1.0.5 撤回）

**接入飞鱼港公共底座 `@local/port-common`，把两处「各家自己拼」收进公共包。**

- 新增对 `@local/port-common` 的引用。它放在 `dsh_plugins\node_modules\@local\port-common`，
  **不在任何 `package.json` 的依赖图里**，靠 Node 逐级向上找 `node_modules` 解析到。
  三个接入点：
  - `lib/core.js:23-25`：原本自己拼 `$DSH_HOME` / `~/.dsh` 的 `dshHome()` 改成调
    `resolveDshHome()`，判断顺序原样搬过去，行为不变。
  - `lib/index.js:469` `deriveTurnUsage()`：四条找 `dsh-token-meter` 的路全失败时，
    改用 `appendLogLine` 往 `dlt.log` 落一行 `[warn]` —— 原来只走宿主 logger，
    翻不到的时候什么都不剩（1.0.3 那条 warn 的落点补上了）。
  - `lib/index.js:1438` `boot().catch`：`ctx.logger?.warn?.(...)` 换成 `failLoud(ctx.logger, ...)`，
    降级顺序（warn → info → console.warn）统一到公共包一处。
- 为什么要这么改：六个自建插件各写各的家目录探测与日志，同一件事有 4-6 份实现。
  这一版先收最短的两处，验证「`link:` 挂载的插件能用裸包名 import」这条底座路走得通。
- 测试数不变（95 实测，环境自测随本机装了什么浮动）。

## 1.0.3 — 2026-12-03

**补上一处会悄悄不工作的地方，其余静默失败补理由。**

- `lib/index.js:462` `deriveTurnUsage()`：四条找 `dsh-token-meter` 的路全失败时，
  原来什么都不说（每轮用量折叠功能就此消失，用户只会觉得「这里怎么没数字了」）。
  现在 `warn` 一次：`找不到 dsh-token-meter，每轮用量折叠不可用`。
- 其余 22 处静默 `catch`（`lib/index.js` 6 处、`lib/core.js` 4 处、`lib/switch.js` 4 处、
  `lib/client.js` 8 处）逐条补注释写明「为什么可以不出声」，**行为一行没改**。
- 本包不落盘日志，所以「落盘日志带级别」这条不适用；logger 本来就是对象形状，tool-scope 那个
  恒为 false 的 bug 本包没有。
- 新增 `tests/silent-failure.test.mjs` 4 条。另做了变异验证：把新加的注释与 `warn` 抹掉，
  2 条立刻变红；恢复后 4 条全绿 —— 证明这几条测试不是摆设。

## 1.0.2 — 2026-12-02（深夜）

**第三方评审指出：1.0.1 的「本地化」有两个洞，换了机器照样看不出来。**

**【P0】「不可用」判成了「可用」。**
`describeEnvironments` 里 `available: paths.length === 0 ? true` —— 没有 program 算可用。
实测把 python312 的 program 删掉，返回 `available: true`、`missing: []`，模型会以为那台机器有 Python。
改：`available: paths.length > 0 && paths.every(p => safeExists(p))`；
`missing: paths.length === 0 ? ['program 未配置'] : paths.filter(p => !safeExists(p))`。

**【P1】假兜底。**
`python312.program` 有个 `LOCALAPPDATA` 为空时的退路 `join(PF, 'Python312', 'python.exe')` ——
这个路径现实中不存在，永远走不到，但一旦走到就会把一句假路径当「缺什么」喂给模型。
改：退路改成 `null`（宁可说「没配」，也不给假路径）。

**【测试】判据不再由被测代码出题。**
`tests/core.test.mjs` 原来的 `envAvailable()` 直接读 `describeEnvironments().available` ——
被测代码自己出题、自己判卷，`VS18` 拼错或环境表漏 id 在任何机器上都会**变成 skip 然后全绿**。
新增 4 条「环境表结构」测试，与本机装了什么无关：

- VS 系路径必须从 VS 根拼出来（7 个 id，不许出现 `\Microsoft Visual Studio\` 之后的绝对盘符）
- 环境表里不许写死原作者的用户名（只查 `core.ENVIRONMENTS` 的默认值，不查展开结果）
- 宣告可用的环境，路径必须真的在盘上（`existsSync`）
- 解析不出路径的环境必须说清缺什么

实测 `tests/core.test.mjs`：**21 → 25 条**（pass=25 / fail=0 / skip=7）。
`tests/env-paths.test.mjs` 保持 10 pass / 2 skip。

> 已知未修（评审 P1，这版不动）：12 个环境只有「带扩展名」的浅检查；`doc-engine` 测的解释器
> 不是插件实际用的那个，且找不到就 `process.exit(0)`；`runEngine` 兜不住 `spawn` 同步抛错。

## 1.0.1 — 2026-12-02

**彻底本地化：换台机器不再需要改源码或改测试。** 行为零改动，只把「这台机器长什么样」从代码里搬出去。

- `lib/core.js`：`PF` / `PF86` / `SYSROOT` / `LOCALAPPDATA` 四个环境变量派生常量提到文件顶部统一出处；
  `VS18` 改成 `join(PF, 'Microsoft Visual Studio', '18', 'Community')`；
  `python312` 的默认 program 不再写死原作者家目录，改成 `join(LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe')`
  （`LOCALAPPDATA` 取不到时退回 `%ProgramFiles%\Python312`）。实测 `resolveEnvironment('python312')`
  仍优先用 DSH 自带 runtime 的 Python，18 个环境 id 不变。
- `tests/core.test.mjs`：`lib/core.js` 的导入早就是按 `import.meta.url` 相对定位（1.0.0 记的那条已不存在）；
  token-meter 改成按 `$DSH_HOME/profiles/*/node_modules/@deepseek-ai/dsh-token-meter` 逐个探，
  找不到就明说跳过；**新增 `[skip]` 机制**——VS / Office 真编译、真转换那 7 条先问环境表，
  本机没装就记 `[skip]` 并写明缺哪条路径，不再算失败；`describeEnvironments` 那条从「至少 10 个可用」
  改成「不可用的必须报得出缺哪条路径」（原来那个下限只反映作者机器装得全）。
- `tests/doc-engine.test.mjs`：Python 解释器候选不再写死用户目录，改成
  `join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.EXE')`
  与 `python312` 解析结果两条路；`ENGINE` 走 `import.meta.url` 相对定位。
- `tests/env-paths.test.mjs`：同样加 `[skip]`；「每个环境都解析到真实路径」改成
  「要么解析到真实路径，要么如实说出缺什么」；「清除覆盖后全部可用」改成「与基线逐项一致」。
- `tests/switch.test.mjs` / `tests/host.test.mjs`：注释里的示例路径不再指别人家目录。
- `README`：挂载步骤改成开头三个变量（`$dsh` / `$prof` / `$src`）+ 全段用变量；测试命令改相对路径；
  实测表按 12-02 真实结果重写（doc-engine 22 / core 21+7skip / env-paths 10+2skip / switch 7 / client-load 31 / host 跑不了）；
  「已知限制」里那条「4 个测试文件不可移植」换成真实原因（`host` 要的宿主包不在这套 asar 安装的 `node_modules` 里）。

**实测（2026-12-02 本机）**：`doc-engine` 22/0、`core` 21/0（7 跳过）、`env-paths` 10/0（2 跳过）、
`switch` 7/0、`client-load` 31 项断言全过；`host` 因缺宿主包跑不了。
`C:\Users\` 这类写死路径在源码与测试里已清零（`CHANGELOG` 历史条目与本条说明除外）。

## 1.0.0 — 2026-12-01

**把本地 fork 收成 1.0.0 定版。** 行为零改动，只补文档与测试现状。

- 版本号 `1.3.0-local.1` → `1.0.0`（`-local.N` 是本地封装的标记，定版时去掉）。
- README「测试」节补上**本机实跑**一栏：6 个测试文件里 `switch` 7/7、`client-load` 31 项断言
  全过；`core` / `doc-engine` / `env-paths` / `host` 四个文件**在本机跑不起来**，原因是它们
  的 `import` / 路径常量硬编码了原作者家目录 `C:\Users\L2959`（如 `core.test.mjs:6` 直接
  `import('file:///C:/Users/L2959/.dsh/plugins/dlt/lib/core.js')`），本机没有这个目录。
  **只记录，未改测试代码**（改它属于改代码）。
- README 新增「已知限制」一节：4 个测试文件不可移植、测试 #3 必须从 profile 目录跑、
  沙箱里跑真编译会 `spawn EPERM`、Office COM 只碰自建实例、水印会嵌 CJK 字体等。
- README「文件」节补上此前漏列的 `tests/client-load.test.mjs`。

## 1.3.0-local.1 — 本地封装（2026-10-29）

从 https://github.com/LLYlab/DLT 拉 v1.3.0 源码，收编为工作区本地包，profile 用 `link:` 挂载。

- **依赖写法改正**：`@deepseek-ai/dsh-tools` / `dsh-typert-protocol` / `schemastery` 从 `dependencies` 挪到 `peerDependencies`（全部 optional，靠宿主兜底解析）。原写法每次 `pnpm install` 都会把 `@deepseek-ai/dsh-tools@0.2.0-rc.2` hoist 到 profile 顶层，顶掉宿主自带的高版本副本 —— 这是启动崩溃的老病根。
- **合入崩溃修复**：`lib/core.js` 用流式收集器 `createStreamCollector()` 取代 `stdout += d` 的无上限累积，修掉 `RangeError: Invalid string length` 把宿主带崩的问题（详见 `knowledge-trees/dsh-plugins/trouble-08-*篇`）。
- **精简模块**：`cordis.patch.yml` 首次默认只开 `cost`（每轮成本小签）/ `environment`（dlt_env）/ `run`（dlt_run、dlt_build）；关掉 `balance` / `documents` / `preview` / `draft`。
- 以后改代码直接改这里，市场更新不再覆盖。

## v1.3.0 — 草图（draft）；被 DET 全面接管时整体停摆

- **依赖对齐 DSH 0.2**：`@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-typert-protocol` 由 `^0.1.7-rc.2` 抬到 `^0.2.0-rc.2`。caret 在 0.x 上锁次版本，`^0.1.7-rc.2` 根本不含 0.2，不抬的话干净环境解析不到、插件管理也会判成不兼容；`@deepseek-ai/schemastery` 保持 `^3.18.1`（0.2 带的是 3.18.4，落在范围内）。代码本身无需适配 —— 0.2.0-rc.2 下 6 个测试文件全绿（core 28 / doc-engine 22 / host 29 / env-paths 12 / switch 7 / client-load），升级后的真实宿主里工具、端点、客户端槽也已实测可用。
- **新增第 7 个模块「草图导入」（`draft`）**：输入框「+」旁边多了一个小铅笔按钮（挂 `conversation.input.left`），点开是一块画布 —— 选颜色/线宽、撤销、清空，画完点「导入」：
  - 当前会话的模型**声明了图片输入**（`inputModalities` 含 `image`）→ 草图作为**图片附件**挂进输入框（`conversation.createDrafts` + `shell.addAttachments`），随消息一起发给视觉模型；
  - 否则（纯文本模型）→ 草图存成 PNG 并把**工作区相对路径**插进输入框文字（`.dsh-drafts/sketch-*.png`），切到视觉模型后模型可用 `read_image` 看它；
  - 判据由 Host 回答（新端点 **`draftSupport`**），客户端不猜 —— 免得「挂上去了、发送时才被宿主以 `MODEL_DOES_NOT_SUPPORT_IMAGES` 拒绝」。两条路都会先调新端点 **`draftSave`** 把 PNG 落成真实文件（PNG 魔数校验 + 默认 `<会话工作区>/.dsh-drafts`，没有工作区时退到 `<DSH_HOME>/dlt/drafts`），所以草图总有一份可复用的实体。
  - 画布 960×600（57.6 万像素，落在视觉模型的图片像素预算内）；弹窗用 portal 挂到 `body`，不受输入框 `overflow` 裁切。
- **被 DET 全面接管时 DLT 整体停摆（新增「DET 全量接管」这一档声明）**：DET 的 `subordinateGrants()` 现在会回 `grants.dlt === true`，含义是「DET 已经把 DLT 的全部功能（六个 `dlt_*` 工具 / 系统提示 / 成本小签 / 右栏预览 / 草图）搬进自己」，于是 DLT：
  - **宿主侧**：`dlt_env` / `dlt_run` / `dlt_build` / `dlt_doc_read` / `dlt_doc_write` / `dlt_doc_convert` 与系统提示段落**一个都不注册**（否则两边会撞同名工具）；
  - **客户端**：成本小签、余额卡、草图按钮、右栏预览，连同**「DLT 管理器」设置页入口**一起撤下 —— DET 的「设置 → DET 管理器 → DLT 集成」成为唯一入口；
  - 判断放在启动时 + 每 **5 秒**复核一次（`det.subordinate` 关掉、DET 总开关关掉、DET 卸载，任一条发生都会让 DLT 立刻恢复自管，不用重启也不用刷新）；
  - 注册同名工具失败时**只跳过那一件并登记冲突**（不把整个插件带崩），配合 DET 侧的重试，启动瞬间的撞名窗口能自愈。
- **新增回归测试 `tests/client-load.test.mjs`（31 条）**：客户端半区此前零覆盖。这套在假 ModuleLoader + 假 `require` + 假 ctx 下真跑 `factory` 与 `apply(ctx)`，逐个场景核对「此刻到底挂着什么」：全开五块界面都在；`detTakeover=true` 时连设置页入口都不挂；只关 `draft` 时其余照旧；总开关关闭时只留管理端点。
- 全量测试：doc-engine **22/22** · core **28/28** · host **18/29**（11 条失败全部是本机 pwsh 沙箱不给子进程管道的 `spawn EPERM`，与代码无关；经 `dlt_run` 起的外层进程里跑则全绿）· switch **7/7** · env-paths **12/12** · client-load **31/31**。

## v1.1.0 — 环境表路径不再写死（自动探测 + 可配置覆盖）

- **环境表路径改为「解析」而不是硬编码。** `resolveEnvironment()` 按 ① `config.environments` 的显式覆盖 → ② 自动探测 → ③ 内置默认值 的顺序落地。探测手段：**VS 安装根扫描**（认「根下有 `VC\Auxiliary\Build\vcvarsall.bat`」的那个，覆盖 VS2017–VS18 × Community/Professional/Enterprise/BuildTools/Preview）、`%ProgramFiles%` / `%ProgramFiles(x86)%` / `%SystemRoot%` / `%LOCALAPPDATA%` 展开、常见安装位置，以及 **PATH 查找**（按 `PATHEXT` 补扩展名）。于是换一台机器基本不用动源码。
- **新增配置项 `environments`**：`{ [环境 id]: { program?, vcvars?, arch?, label?, vsRoot? } }`。不填也能用，只在「这台机器探测不准」或「就想指定某一个环境」时才需要。
- **修掉一个必然会踩的坑**：VS 系的 `vcvars` / `program` 现在由**探测到的安装根推导**。原先表里写死指向 VS18 的那条路径，在装了 VS2022 的机器上会被原样拿去 `call` —— 探测到了新版本反而没用。另外**显式覆盖永远优先，即使那条路径并不存在**：这样报错会直接指出你给的那条路径，而不是被探测结果悄悄顶掉。
- **`dlt_env` 的可用性判断**改用同一套解析结果，覆盖之后如实标 `missing`，不掩盖。
- **新增回归测试 `tests/env-paths.test.mjs`（12 条）**：环境 id 集合稳定（18 个）；默认全部解析到真实存在的路径；覆盖 `program` / `vsRoot` / `arch` / `label` 均生效且 `describeEnvironments` 如实反映；覆盖一条不存在的「幽灵路径」不会被探测结果顶掉；清除覆盖后恢复 18/18 可用；非法配置值（`null` / 数组 / 字符串 / 数字）不炸；未知环境 id 仍报清晰错误。
- 全量测试：doc-engine **22/22** · core **28/28** · host **29/29** · switch **7/7** · env-paths **12/12**。

## v1.0.0 — 可安装的 bundle（manifest 完整化）

- **新增 `dsh.bundle.patch`**：`package.json` 的 `dsh` 节除 `client` 外，现在声明
  `bundle.patch → ./cordis.patch.yml`，并在仓库根补上了对应的 `cordis.patch.yml`。
  在此之前 DLT 只声明 `dsh.client`，而**单有 `dsh.client` 并不构成可安装的 bundle**：
  `dsh plugin add` 装不上，各插件收录库的静态校验也会直接判 `invalid`
  —— 中心 Registry 的 `rejected.json` 里 DLT 的理由正是
  `package.json does not declare a safe dsh.bundle.patch`。
- **一条命令安装**：`dsh plugin --profile web add dsh-light-tool` 或
  `dsh plugin --profile web add github:LLYlab/DLT`。装完自动并入当前 profile 的 bundle 层，
  **不再需要手工往 `cordis.patch.yml` 里插 `insert` 块**。
- **README**：补 GitHub 安装方式、钉 commit 的写法，以及「按 id 覆盖 config（整块替换）」的说明。
- `cordis.patch.yml` 里的 `config` 只作为**首次运行的默认值**；运行期开关仍以
  `<DSH_HOME>/dlt/switch.json` 为准（见 v0.2.0），patch 不会覆盖 UI 上的选择。
- **功能无变化**：六个模块与 v0.2.0 完全一致，本次是打包／安装契约的修复。

## v0.2.0 — 运行期总开关（设置 → DLT 管理器）

- **新增「DLT 管理器」设置页**：一个**总开关** + 六个**分模块开关**（每轮成本 / 账户余额 / 文档工具 / 右栏预览 / 环境表 / 执行与编译）。开关**即时生效、持久化、无需重启**。
- **总开关关闭**：卸下全部 6 个模型工具（`dlt_env` / `dlt_run` / `dlt_build` / `dlt_doc_read` / `dlt_doc_write` / `dlt_doc_convert`）与系统提示注入；界面上的成本小签、余额卡、右栏 `docx`/`xlsx`/`csv` 预览当场撤下；端点对调用返回 `{ok:false, disabled:true}`（`status` 仍可读，但不再联网抓定价）。
- **持久化**：状态写在 `<DSH_HOME>/dlt/switch.json`（纯 JSON，可手改；缺失或损坏时退回 `cordis.patch.yml` 的 `config` 默认值，并在设置页显示原因）。`config` 里的开关自此只作为**首次运行的默认值**，UI 上的选择不会被 patch 覆盖。
- **系统提示随开关生成**：关掉某模块后，提示里不再教模型调用已经关掉的工具。
- **测试**：新增 `tests/switch.test.mjs`（开关持久层，7 条）；`tests/host.test.mjs` 增加运行期开关 6 条（合计 29 条）。

## v0.1.0 — 首个版本

- 六个模块：**每轮人民币成本**（复用 `dsh-token-meter` 的 turn-usage 折叠，单价取官网定价页的峰值/错峰六档）、**DeepSeek 账户余额**（经凭据 seam 解析 key，key 只进请求头）、**PDF/Word/Excel/CSV 直接读写工具**（Python 引擎：pymupdf / pypdf / python-docx / openpyxl / pdf2docx / pywin32）、**右栏 docx/xlsx/csv 预览**、**硬编码编译运行环境表**（MSVC / MSBuild / cmake / ninja / Python / Node / git / dotnet / Office COM / Edge）、**直接执行与编译工具**（`dlt_run` / `dlt_build`）。
- 安全默认：所有写操作先备份（同目录 `.bak-YYYYmmdd-HHMMSS.<ext>`）；Office COM 用 `DispatchEx` 起**独立**进程，绝不依附用户正在使用的 Word / Excel。
