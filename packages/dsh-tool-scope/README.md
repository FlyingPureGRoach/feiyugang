# dsh-tool-scope

按**会话的工作目录**收窄模型能看见的工具范围。规则写在配置里，不用改代码。

比如：让 `E:\work\demo` 下的会话看不到 `tts_speak` / `office_read` 这些用不上的工具；让 `docs\` 下的会话只能读不能写。

## 它做的事

DSH 里收窄工具只有一个正当手段 —— `ctx.tools.restrict()`：在某个 agent 的上下文上调用，**只影响那一个 agent**，只减不增。本插件就是它的配置化包装：

1. 监听 `agent/created`
2. 取该 agent 的工作目录（`ctx.workingDirectory.get(agent.session)`）
3. 跟 `config.rules` 里的 `cwd` 比对
4. 命中就把限制挂在 `agent.ctx` 上

没命中、拿不到工作目录、`restrict` 抛错 —— 一律**静默跳过**。插件本身的任何故障都不该让会话变坏：没挂上就等于没装。

## 怎么用（日常）

不用改任何文件。第一次进某个新目录干活时，会话会弹一次问：

> 这个目录还没配工具规则，留哪些？
> - **写代码**：只留代码、命令、文件类；砍掉记账、语音、文献库、Office 等
> - **写文档**：只留文字、命令、文件类；砍掉电脑操控、编译、插件管理
> - **全开**：别动

选完写进 `C:\Users\user\.dsh\tool-scope.json`，**当场生效，不用重启**。以后进这个目录不再问。

那份 json 长这样，主人随时能改：

```json
{
  "version": 1,
  "dirs": {
    "E:\\work\\demo": { "preset": "code", "decidedAt": "2026-12-01T13:40:00+08:00" }
  }
}
```

改 `preset` 就换档：`code` / `doc` / `all`。删掉一条 = 那个目录下次会重新问。整个删掉 = 全部重来。文件写坏了也不怕，插件会当它不存在（回到全开）。

### 三档各砍什么

档位里写的是**前缀**，运行时对着真实工具表展开。写错前缀只会少砍几个，不会让整条规则作废 —— 这是 0.2.0 最重要的改动（0.1.0 要手抄 46 个精确名，写错一个就整条翻车、反而全放开）。

| 档 | 砍掉的前缀 |
|---|---|
| `code` | `bookkeeping_` `tts_` `openmaic_` `schedule_` `team_task_` `office_` |
| `doc` | `mcp__wincu__` `dlt_` `plugin_manager` `exit_plan_mode` `team_task` `schedule_` |
| `all` | 无 |

## 配置（手写静态规则，可选）

`config` 一共四个键，前三个都有默认值（不写就是默认）；日常用不到它们，全交给弹问和记忆文件就行：

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `rules` | 数组 | `[]` | 手写静态规则，见下。**静态规则优先于记忆文件**，命中就用它，不再问。 |
| `storePath` | string | `C:\Users\user\.dsh\tool-scope.json` | 记忆文件路径。弹问选完的档位写这里，也是你手动改档位的地方。留空或非字符串退回默认。 |
| `askOnNewDirectory` | boolean | `true` | `false` = 一票否决，永不过问（新目录一律全开）。 |
| `askEverySession` | boolean | `true` | 每个新会话第一次开工都问一次（同目录再开新会话也问）。`false` 时只在目录没记过时才问。同一个会话里只问一次。 |

`askEverySession` 是 2026-12-01 定的规矩：不同目录、同目录再开新会话都问一遍，因为「上次的选择」未必还是这次的意图。嫌烦就把它设 `false`。

`rules` 是一个数组，每个元素一条规则：

```yaml
- insert:
    - id: tool-scope
      name: dsh-tool-scope
      config:
        rules:
          # 整个工作区：拿掉用不上的场景专用工具
          - cwd: 'E:\work\demo'
            deny:
              - tts_speak
              - openmaic_generate
              - office_read
              - office_write_xlsx

          # 只读目录：只留三个只读工具
          - cwd: 'E:\work\demo\docs'
            allow:
              - read
              - glob
              - grep
```

工具名要写**真实名字**。常用的一批：`pwsh` `read` `write` `edit` `glob` `grep` `todo_write` `web_search` `web_fetch`；场景专用的一批：`tts_speak` `openmaic_generate` `openmaic_render` `office_read` `office_write_docx` `bookkeeping_add`。MCP 工具的名字带前缀，写全名，例如 `mcp__wincu__windows_computer_use_click`。

### 规则语义

| 情况 | 结果 |
|---|---|
| 规则 `cwd` 是会话目录本身 | 命中 |
| 规则 `cwd` 是会话目录的**父目录** | 命中（覆盖整棵子树） |
| 规则 `cwd` 比会话目录更细（会话在更上层） | 不命中 |
| 大小写不同、`\` 与 `/` 混用、多写尾斜杠 | 不影响比对，仍命中 |
| 前缀像但不是一个目录（`deep_one_other` vs `deep_one`） | 不命中 |
| 多条规则同时命中 | **只取第一条**（写在前面的赢） |
| 没命中任何规则 | 什么都不做 |

`allow` 和 `deny` **必须二选一**：两个都给、或两个都给空数组 —— 这条规则作废并静默丢弃，不影响其它规则。

### allow 与 deny 的区别

- `deny`：把列出的工具拿掉，其余全部保留。
- `allow`：**只剩**列出的工具，其余全部拿掉。

所以 `allow` 要写全「我要让它能用的东西」，漏一个就没了。

## 安装（本插件**已装进 desktop profile**）

现状（2026-12-01）：`C:\Users\user\.dsh\profiles\desktop\package.json` 里 `dependencies` 有
`"dsh-tool-scope": "link:E:/work/demo/dsh_plugins/dsh-tool-scope"`，
`dsh.profile.bundles` 里有 `"dsh-tool-scope"`。`link:` 挂的就是这个源码目录，**改这边等于改线上**。

要装到别的 profile，走同样三步：

1. 那个 profile 的 `package.json` 的 `dependencies` 里加一行：
   `"dsh-tool-scope": "link:E:\\work\\demo\\dsh_plugins\\dsh-tool-scope"`
2. 同文件 `dsh.profile.bundles` 数组里加一项 `"dsh-tool-scope"`
3. 重启 DSH

改完 `package.json` 记得看 `node_modules\@deepseek-ai\` —— 那里只该有 `cosmokit` 和 `schemastery`，多出别的就按工作区铁律处理。

## 测试

纯逻辑不 import 任何宿主包（`lib/rules.js`、`lib/config.js`、`lib/store.js`、`lib/presets.js`、
`lib/schema-check.js`），所以能脱离 DSH 直接测。132 个测试文件：

| 文件 | 测什么 | 项数 |
|---|---|---|
| `tests/rules.test.mjs` | 路径归一化、覆盖判定、规则编译、命中查找 | 36 |
| `tests/integration.test.mjs` | 编出来的过滤器 + 假宿主跑通「建会话 → 命中 → 挂限制」 | 21 |
| `tests/store.test.mjs` | 记忆文件读写、坏文件降级、档位记忆 | 20 |
| `tests/presets.test.mjs` | 三档前缀展开、规则与三档的配合 | 19 |
| `tests/schema.test.mjs` | `output.schema` 自检（抄宿主的校验规则，0.9.0 加） | 9 |

```powershell
$node = "C:\apps\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
# 逐个文件跑（沙箱里裸 node --test 会 spawn EPERM）：
& $node --test --test-isolation=none tests/rules.test.mjs
& $node --test --test-isolation=none tests/integration.test.mjs
& $node --test --test-isolation=none tests/store.test.mjs
& $node --test --test-isolation=none tests/presets.test.mjs
& $node --test --test-isolation=none tests/schema.test.mjs
```

**必须带 `--test-isolation=none`**。裸 `node --test` 会为每个测试文件派生子进程，而本机沙箱禁止子进程管道 stdio，会直接报 `Error: spawn EPERM`。

**2026-12-01 实测：107 项全过**（36 + 23 + 20 + 19 + 9，0 失败）。

`lib/index.js`（监听事件、调 `restrict` 的胶水层）**没有自动化测试** —— 它需要一个真实宿主上下文。验证方式见下一节。

## 怎么验证它生效了

三处证据，按「装了没有 → 挂上没有 → 拦没拦住」的顺序看：

**1. 插件加载了没有** —— 插件一启动就往
`C:\Users\user\.dsh\tool-scope-debug.log` 写一行分隔线与摘要：

```powershell
Get-Content "C:\Users\user\.dsh\tool-scope-debug.log" -Tail 10
```

正常会看到 `=== 本次启动 ===`、`记忆文件 …：已记 N 个目录，M 条静态规则`。
**这一行没有 = 插件没加载**，看 profile 的 `dsh.profile.bundles` 与 `node_modules`。

**2. 限制挂上了没有** —— 同一份日志里找：

- `记忆档位 写代码 @ E:\…：本会话收窄 42 个工具` = 挂上了，数字是砍掉的工具数；
- `给 agent 挂限制全部失败（原因）` = 没挂上，按全量工具跑；
- `问新目录 … 时没问成` = 弹问失败（见「已知限制」第 1 条）。

**3. 真能在会话里换档** —— 直接对模型说「这个会话换成写文档」，它调 `tool_scope` 工具，
返回 `ok: true` 与当前档位。这条链能走通，说明插件与宿主两端都通。
换档只改当前会话，不动 `tool-scope.json` 一个字。

**4. 记忆文件对不对** —— `C:\Users\user\.dsh\tool-scope.json` 里每个目录一条
`{ preset, decidedAt }`。弹问成功过 = 这里会多一条。手改这个文件不影响已开的会话（只影响之后新建的）。

## 副作用（动手前先看这段）

1. **模型看不见被移除的工具。** 它会说「我没有这个工具」，这是它诚实，不是幻觉。别把它当成 bug 去修。
2. **`allow` 里写错工具名，反而变成全放开。** `restrict` 遇到未知名字会抛错，抛错被本插件吞掉，于是这条规则一条限制都没挂上。写名字前核对一遍。同理，`allow` 里只要有一个名字是错的，整条规则全部失效。
3. **只管得动「继承来的工具」。** `restrict` 是作用域过滤器，agent 自己在 scope 里注册的工具未必在它的管辖内。被 `restrict` 移走的工具不会因此无法执行，只是不再出现在工具列表里。
4. **只对之后创建的 agent 生效。** 插件加载时已经活着的会话不会被回溯处理。
5. **会话中途换目录（`cd`）不会重算。** 只在 agent 创建那一刻判一次。
6. 全程不打印日志。没生效时，没有任何提示，只能自己核对配置。

## 怎么恢复（把工具还回来）

删掉那条规则，或者把 `rules` 清成 `[]`，然后重启 DSH。本插件没有任何持久化状态，删掉规则 = 完全恢复原样。

临时只想放开一个工具：把 `deny` 列表里那一项删掉；如果是 `allow` 模式，把那个工具名加进去。

## 未确认

写这份插件时**没能**百分百确认的地方，如实列在这里：

1. **`ctx.workingDirectory.get(session)` 在「会话还没记录工作目录」时返回什么**（`undefined`？空串？还是抛错），没有逐行核实源码。已知它是同步方法、在 `terminal-controller` 里的用法是 `workingDirectory.get(agent.session)`。插件靠 `try/catch` + 空串返回空串兜底，所以无论哪种情况都只是「跳过」，不会崩。附带一点：`inject: ['workingDirectory']` 这个**服务名**是从调用点 `ctx.workingDirectory.get()` 反推的，没有回头核对服务注册处的名字。如果名字不对，插件会因为 `inject` 不满足而**永不激活**，而且同样没有任何提示。
2. **`restrict` 抛出的具体错误文本没有实测到。** 只从官方文档知道「空过滤器、未知工具名、scope 本地名、保留的 transport 名会抛错」。本插件把所有异常一并静默吞掉 —— 好处是绝不影响会话，代价是**写错的工具名不会有任何提示**，规则静默失效。
3. **`restrict` 与 agent 自有 scope 注册的确切边界没有实测。** 文档说它「对继承内容生效，不影响 scoped registrations 与 PTC transport」。所以某些工具（尤其是 preset 自带、在 agent scope 里注册的）可能根本移不动，即使写进了 `deny`。这一点需要装上后实测。
4. **多条规则命中时取第一条**，是我选的语义，不是官方规定。理由是：多条 `allow` 叠加取交集（`restrict` 本身的行为）会让可见工具越来越窄且难以预期，「先命中先算」更好推理。若你更想要交集语义，得改 `lib/rules.js` 的 `findMatch`。
5. **路径比对一律小写归一**，假设 Windows 文件系统大小写不敏感。这在 NTFS 上成立；如果以后放到大小写敏感的系统（Linux 容器、WSL 挂载的 ext4），两个只差大小写的目录会被误判为同一个。
6. **`agent/created` 的 payload 结构**取自 `runtime-types.ts:291` 的类型声明（`{ agent, source, signal? }`）。插件只碰 `payload.agent`，其余字段没验证过。
7. **没验证过与其它 `restrict` 使用者的叠加效果。** 如果别的插件也调 `restrict`，按文档是取交集 —— 也就是说本插件只会让范围更窄，不会放宽别人的限制。但没实测。
8. **`cordis.patch.yml` 里的 `config` 与 profile 层同一条目的 `config` 谁优先，没验证。** 本插件没有 UI 开关（不像 dsh-light-tool 有 `switch.json` 会反过来覆盖 patch），所以 patch 应当是唯一配置来源，按 patch 改就行。但如果你在 profile 的 bundle 层另外覆盖过 `tool-scope` 这一条，改 patch 可能不生效 —— 排查时先把两处都看一眼。改完 `.yml` 要不要重新 `dsh plugin add` 也没实测过；按 link: 插件的惯例，重启即生效。
9. **官方建议「把 disposer 按 agent 存进 Map」，我改成了「每个 agent 各注册一个 `ctx.effect`」。** 语义等价（插件卸载时同样能摘掉），但没有实测插件重载过程中会不会留下解不掉的限制。

## 已知限制

想把「这插件不行的地方」一次看全就看这里；细节在上面各节，不重复。

| 限制 | 影响 |
|---|---|
| ~~子代理会话里弹问必然失败~~（**1.0.1 已修**，见下） | 子代理按全量工具跑；只记一行、不再重试也不再打堆栈 |
| `allow` 里有任一工具名写错 | 整条规则失效，**反而全放开**（`restrict` 抛错被吞） |
| 只认「继承来的工具」 | preset 自带、在 agent scope 里注册的工具可能移不动 |
| 只在 agent 创建那一刻判一次 | 会话中途 `cd` 换目录不重算 |
| 全程只写调试日志、不给用户提示 | 没生效时从界面看不出区别，只能翻 `tool-scope-debug.log` |
| 路径比对一律小写归一 | 大小写敏感的盘（Linux/WSL ext4）上会误判同一个目录 |
| 多条规则命中只取第一条 | 不是交集语义；要交集得改 `lib/rules.js` 的 `findMatch` |
| `ctx.workingDirectory.get()` 的边界返回值、`inject` 服务名 | 没逐行核实，靠 `try/catch` 兜底 |

### 实测发现的真问题：子代理（subagent）里弹问必失败

2026-12-01 13:40 的日志（`C:\Users\user\.dsh\tool-scope-debug.log`）里有这一串：

```
问新目录 E:\work\demo 时没问成，本会话按全量工具跑:
UserQuestionError: human interaction is unavailable while the calling agent
is owned by another live agent; include the unresolved question or decision
in the child agent's final result
    at Proxy.assertLiveRoot (…/dsh-user-questions/lib/index.js:542:58)
    at askOnce (…/dsh-tool-scope/lib/index.js:240:38)
    at resolveSession (…/dsh-tool-scope/lib/index.js:192:14)
```

- **原因**：宿主不允许「被别人拥有的 agent」（子代理）发起 human interaction。
  `askEverySession` 默认 `true`，所以子代理每次开工都会尝试问一次，然后必失败。
- **后果一**：子代理会话拿不到档位，**按全量工具跑** —— 该收窄的没收窄，但它照常干活。
- **后果二**：每次尝试往日志写一段 20 行左右的堆栈；同一秒内能看到重复多条（`Session.commit`
  观察者与 `Timeout` 两路都会调 `resolveSession`），会把真实日志冲散。
- **不崩**：插件把异常兜住了，会话行为正常。
- **1.0.1 已修**：认得出这类错误（`human interaction is unavailable` /
  `not available while the calling agent is owned` / `DELEGATED_CALLER` / `CALLER_NOT_LIVE`）
  就一次把问询次数拉满，只写一行「子代理里不能弹问，跳过弹问，本会话按全量工具跑」，
  **不打堆栈**；同一个原因每个会话只记一次。主会话（用户直接开的那个）弹问行为没动。

## 文件

| 文件 | 作用 |
|---|---|
| `lib/index.js` | 胶水层：导出 `name` / `inject` / `Config` / `apply`，监听 `agent/created`、调 `restrict`、提供 `tool_scope` 工具 |
| `lib/rules.js` | 纯逻辑：路径归一化、覆盖判定、规则编译、命中查找、过滤器构造 |
| `lib/config.js` | 配置规范化（4 个键的默认值与降级）+ `Config` 声明 |
| `lib/store.js` | 记忆文件（`tool-scope.json`）读写与坏文件降级 |
| `lib/presets.js` | 三档（`code` / `doc` / `all`）的前缀清单与展开 |
| `lib/schema-check.js` | 照抄宿主的 `output.schema` 校验规则，本地先炸 |
| `tests/*.test.mjs` | 5 个文件 107 项（见「测试」） |
| `cordis.patch.yml` | bundle 补丁层，把插件插进 profile 条目列表 |
| `README.md` / `CHANGELOG.md` | 本文件与变更记录 |
