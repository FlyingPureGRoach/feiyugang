# Changelog — dsh-bookkeeping（本地维护版）

本文件记录 dsh-bookkeeping 自收编以来的全部改动。版本号规则：`<上游版本>-local.<递增序号>`，
自 **1.0.0** 起改为「本地维护定版直接用 `1.x.y`」，`-local.N` 后缀不再使用。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

---

## 1.0.3 — 2026-12-03

**传 null 进来时会抛原生 TypeError，调用方接不住。**

`add(null)` 第一句就是 `input.amountText`，`setBudget(null)` 第一句是 `input.month` —— 两个都在解引用之前没检查，于是抛的是 `Cannot read properties of null`，不是 `LedgerError`。

上层按 `LedgerError` 兜的那层接不住，用户看到的是「程序崩了」而不是「你漏填了金额」。

两个方法开头加了 `inputGuard(input)`：`null`、`undefined`、数字、字符串、数组一律抛 `LedgerError`。

**这两条测试是先看着它红过一遍的** —— 摘掉守卫跑，两条都红；装回去，63 条全绿。没先看着红一次的测试，等于没写。

另外这个包只有 `dist\` 没有 `src\`（`files` 里只发 `dist/src`，也没有 `tsconfig.json`），改 `dist\` 就是改真身。记一笔免得下次找源码白找。

## 1.0.2 — 2026-12-03

**修两个「输入没给对就乱套」的毛病：空类别被写成字符串 `'null'`，金额解析抛的错类型不对。**

- **`normalizeCategory(null)` 返回字符串 `'null'`**：原来是先 `String(name)` 再 trim，`null` 就变成四个字符的 `'null'`，
  账目里凭空多出一个名叫 `'null'` 的类别 —— 看着像人填的，其实是 bug。
  现在 `null` / `undefined` 直接归到本包既有的未分类约定 `DEFAULT_CATEGORY`（`'其他'`）。
  空串、纯空白、只有控制字符仍按原样抛 `LedgerError`：给了空值不等于没给值，
  静默归「其他」会把 `addRule('x', '')` 这种调用建成错规则。
- **`parseAmount(null)` 抛原生 `TypeError`**：`null.trim()` 报的是
  `TypeError: Cannot read properties of null (reading 'trim')`，而本包约定业务错误一律抛 `LedgerError`，
  上层按 `error.name` 分流的地方会走错分支。现在非字符串输入（`null` / `undefined` / 数字 / 对象 / 数组 / 布尔）
  一律抛 `LedgerError`，消息写明「要的是金额字符串，你给的是 null」这类内容。
  同文件的 `normalizeCurrency` 一并加了拦截（原来遇到数字、对象照抛 `TypeError`）；
  `dateutil.js` 的 `parseDate` 按它自己的契约（解析不了就返回 `null`）处理，不再抛 `TypeError`。
- **测试 60 → 61**：`normalizeCategory(null)`、`parseAmount(null)`、`parseDate(null)` 这三条原有断言
  把 bug 当成预期行为钉住了，已改成断言正确行为；`normalizeCurrency` 非字符串另补一条。现在 61 条全绿。

## 1.0.1 — 2026-12-03

**这个包装了两天，一直没有任何测试。这次补上 60 条，并把指向不存在文件的测试脚本修好。**

- **`scripts.test` 是坏的**：原来写 `tsc && node --test "dist/test/*.test.js"`，
  可包里只有 `dist/`、没有 `src/`，那个 glob 一个文件都匹配不到 —— 跑起来只会误导人。
  改成 `node --test --test-isolation=none tests/*.test.mjs`。
- **新增 5 个测试文件共 60 条**：`tests/money.test.mjs`（21 条）、`tests/dateutil.test.mjs`、
  `tests/categories.test.mjs`、`tests/ledger.test.mjs`、`tests/format_export.test.mjs`。
  覆盖金额解析（含负数、千分位、非法输入）、日期归一（含相对说法、跨月）、
  分类归一、记账本读写与损坏容错、格式化与导出。
- **测不了的写清楚了**：`index.js` 在 `link:` 挂载下解析不到 `@deepseek-ai/schemastery`，
  所以入口与 cordis 接线这一段没有覆盖；`dist/` 里那份是编译产物，和 `scripts/` 不同步的地方也没测。

**顺手发现、但按边界没有改的**（只记下来）：
- `normalizeCategory(null)` 返回字符串 `'null'` 而不是空值；
- `parseAmount(null)` 这类会抛原生 `TypeError`，而 `tools.js` 期望的是 `LedgerError`，
  上层按错误类型分流的地方会走错分支。

## 1.0.0 — 2026-12-01

**定版。代码零改动，只补文档。**

**变更类型**：文档与版本号（无功能变更，无破坏性变更）
**破坏性变更**：无。版本号 `1.0.0-local.2` → `1.0.0`，去掉的是**本地封装标记**，
数字与上游最后一版 `1.0.0` 一致（不是跳版本，也不是降级）。

### 改动

- `package.json`：`version` 改为 `1.0.0`；`files` 补上 `CHANGELOG.md`（此前漏了，
  打出来的包里没有变更记录）。
- `README.md` / `README.zh.md`：各补「怎么验证它生效了」一节 —— 这个包**没有可运行的自动化测试**
  （`tests/` 不存在，`dist/test/` 也没有），原来的 `npm test` 跑起来是空的，所以改成给
  三步人工验证 + CLI 自检。
- `README.md` / `README.zh.md`：`Limitations` / `限制` 补三条**实际会踩到的**：
  `better-sqlite3` 是原生模块且必须**自包含**在包目录（`link:` 挂载时 realpath 会跳过 profile 的
  `node_modules`）、`npm run build` 需要 devDependencies 里的 `tsc`、`engines` 要求
  Node `^22.19.0 || >=24`。
- `README.md` / `README.zh.md`：配置节补一句本机现状 —— `dataDir` 实际指向
  `E:\work\dsh_data\bookkeeping\`，不是默认的 `~/.dsh-bookkeeping`。

### 验证方式

本包**没有可运行的自动化测试**。验证按 README「怎么验证它生效了」：
新开会话看 9 个 `bookkeeping_*` 工具在不在 → `bookkeeping_report(kind="monthly")` 看
`ledger.db` 能不能读写 → CLI 跑 `dsh-bookkeeping` 看同一份账本。

### 未改动

`dist/src/*.js`（9 个文件）、`cordis.patch.yml`、`src/*.ts` **一个字节都没动**，
与 `1.0.0-local.2` 完全一致。

---

## [1.0.0-local.2] — 2026-10-19

**变更类型**：运行环境适配（不改插件代码）
**破坏性变更**：无

### 背景

profile 的依赖改用 `link:` 协议后，`node_modules\dsh-bookkeeping` 是指向工作区的 junction。Node 对 junction 做 **realpath**，模块被视为从 E 盘真实路径加载，于是只从 E 盘逐级向上找 `node_modules`。pnpm 装在 profile 里的 `better-sqlite3` 对插件**不可见**：

```
ERR_MODULE_NOT_FOUND | Cannot find package 'better-sqlite3'
  imported from E:\work\demo\plugins\bookkeeping\dist\src\store.js
```

后果：插件加载失败、9 个工具全部消失，但宿主本身正常启动（没有 crash 日志）。同理，kb-rag 不受影响是因为它除宿主包外没有第三方依赖。

### 修复

把 `better-sqlite3@13.0.3`（68 文件 / 26.04 MB）从 `C:\Users\user\.dsh\profiles\desktop\node_modules\better-sqlite3` 全量复制到 `dsh_plugins\bookkeeping\node_modules\better-sqlite3`，让包在 E 盘真实路径下**自包含**。

### 具体改动

| 位置 | 改动 |
|---|---|
| `package.json` | `version`：`1.0.0-local.1` → `1.0.0-local.2`（依赖声明不变） |
| `node_modules\better-sqlite3\` | 新增：26.04 MB / 68 文件，与 profile 副本逐字节一致 |

### 为什么不用 junction 回指 profile

- workspace-write 下创建跨卷 junction 被拒（`New-Item : Access is denied`）；
- 即便建得成，pnpm 重算时 profile 的 `better-sqlite3` 可能被回收（现在没有任何包在 profile 里声明它），链接会断。

自包含副本与 pnpm 完全解耦，重算不影响。

### 维护注意

- 升级 `better-sqlite3` 时必须同步本目录，否则版本与声明漂移；`plugin-preflight.ps1` 第 3 节会校验可达性与主版本。
- `deps/`（9.78 MB）与 `src/`（0.11 MB）是编译原料，运行时不需要，保留是为了将来 Node 大版本升级要 rebuild 时不必重新下载。
- `prebuilds/` 内含 8 个平台预编译二进制（win32-x64 等），当前只用到 `win32-x64.node`。

### 验证方式

1. `.probe-resolve.mjs`：E 盘真实路径 import `store.js` → `OK`
2. `plugin-preflight.ps1` 第 3 节：`[ OK ] dsh-bookkeeping -> better-sqlite3 13.0.3（声明 ^13.0.3）`

### 关联记录

- 知识树：[knowledge-trees/dsh-plugins/local-dev.md](../../knowledge-trees/dsh-plugins/local-dev.md)
- 体检脚本：`plugin-preflight.ps1` 第 3 节（新增）

---

## [1.0.0-local.1] — 2026-10-18

**变更类型**：依赖声明修复（工程修复，非功能变更）
**破坏性变更**：无

### 收编

上游仓库 `github.com/JohnXu22786/bookkeeping` 已归档，npm 上 `dsh-bookkeeping@1.0.0` 为最后一个发布版本，不再有维护者响应 issue。本版本从 npm registry 收编至本地工作区 `E:\work\demo\plugins\bookkeeping\`，后续由我们自己维护。

### 修复

原 `package.json` 把两个宿主包误写在 `dependencies` 里，导致 pnpm 在 profile 里以**直接依赖**方式安装 `@deepseek-ai/dsh-tools@0.1.0-rc.8`。该副本在 `node_modules` 顶层遮蔽官方 `0.2.1-rc.2`，而 rc.8 的 `lib/index.js:4` 有 `import { CallId } from "@deepseek-ai/dsh-llm"`，0.2.1-rc.2 已不再导出 `CallId` → `SyntaxError: The requested module '@deepseek-ai/dsh-llm' does not provide an export named 'CallId'` → `tools` 服务无人提供 → 依赖它的 required 插件（含 `agent-loop`）全部卡死 → 宿主启动失败退出。

把这两个包从 `dependencies` 移到 `peerDependencies` 并标记 optional 后，pnpm 不会再替本插件安装任何 `@deepseek-ai/*`，**覆盖官方新版宿主的隐患从此不存在**。

### 具体改动

`package.json`：

| 字段 | 改动前 | 改动后 |
|---|---|---|
| `version` | `1.0.0` | `1.0.0-local.1` |
| `dependencies.@deepseek-ai/dsh-tools` | `^0.1.0-rc.6` | 移出 |
| `dependencies.@deepseek-ai/schemastery` | `^3.18.1` | 移出 |
| `peerDependencies.@deepseek-ai/dsh-tools` | — | `>=0.1.0-rc.6`（optional） |
| `peerDependencies.@deepseek-ai/schemastery` | — | `^3.18.1`（optional） |
| `dependencies.better-sqlite3` | `^13.0.3` | `^13.0.3`（保持不变） |

代码文件（`dist/src/*.js`、`cordis.patch.yml`、`README*.md`）**未做任何修改**，与 npm 发布版逐字节一致。

### API 兼容性

`defineTool` 在宿主 `0.2.1-rc.2` 的 `@deepseek-ai/dsh-tools` 中仍然导出。本插件用到的 9 个工具名、参数 schema、返回结构均未变化：

`bookkeeping_add` / `bookkeeping_list` / `bookkeeping_categorize` / `bookkeeping_categories` / `bookkeeping_report` / `bookkeeping_export` / `bookkeeping_budget` / `bookkeeping_rules` / `bookkeeping_remove`

### 验证方式

1. 重启 DSH 桌面端；
2. 工具列表中确认上述 9 个工具存在；
3. 调用 `bookkeeping_report` 确认 `E:\work\dsh_data\bookkeeping\ledger.db` 可正常读写。

### 关联记录

- 知识树：[knowledge-trees/dsh-plugins/local-dev.md](../../knowledge-trees/dsh-plugins/local-dev.md)（【升级维护铁律】小节）
- 收编说明：[README.md](./README.md)
