# 变更记录

## 1.13.1 — 2026-12-16

**取消工作区简报的字数硬上限，内容完整保留。** 判定逻辑零改动，门禁仍 `dryRun`；简报默认仍干跑。

- **`lib/workspace-brief.js`**：去掉 `maxChars` 与截断逻辑，`renderWorkspaceBrief(root)` 返回完整「现在做到哪 / 下次先干 / 提醒」，内容多长都不剪。原因是 1.13.0 实机 600 字把「下一步」整段截掉——硬上限会把有用的信息藏起来。
- **`lib/judge-config.js`**：`workspaceBrief` 默认值改为 `{ mode, order, logPath }`；旧配置里的 `maxChars` 会被忽略，不再生效。
- **`cordis.patch.yml`**：删除 `maxChars: 600`。
- 测试改为「长内容完整保留」「旧 `maxChars` 被忽略」；22 个文件 404 条全过。

**当前生效状态**：1.13.1 尚未重启，正在运行的是 1.13.0；重启后日志里的 `chars` 才不会再停在 600。

## 1.13.0 — 2026-12-16

**DSH 第三步：飞鱼港工作区简报先干跑。** 判定逻辑零改动，门禁仍 `dryRun`；新增部分默认也不注入。

- **新增 `lib/workspace-brief.js`**：只对根目录有 `workspace.json` 的工作区生效，从 `交接.md` 的「现在做到哪」「下次先干」两节取内容（自动状态、常用命令、已完成行都不进），缓存缺失或测试失败带一句提醒；限长 `maxChars`、同一文件生成同一段文字。
- **通过宿主 `systemPrompt.context` 挂低优先级动态段**（`name: 'workspace-brief'`，默认 `order: 900`）：`mode: 'dry-run'` 只生成并写 `~/.dsh/workspace-brief.jsonl`、provider 返回空串，一个字都不进上下文；`mode: 'on'` 才真注入；`off` 不注册。缺服务、读文件失败、写日志失败都返回空串，不影响门禁与会话。
- **干跑日志**每条 `kind: 'brief'` 记 `chars`、`sha256`（前 16 位）、`durationMs`、`injected: false` 和完整 `text`（方便复盘误报）；同一文件还记 `assistant/message` 的 `usage`（含 `cacheReadTokens`、`inputTokens`、`cacheHitRate`），给干跑后比较缓存、token 变化留基线。
- **配置** `workspaceBrief: { mode, maxChars, order, logPath }` 进 `normalizeConfig`；`cordis.patch.yml` 显式配 `mode: 'dry-run'` / `maxChars: 600`。

**404 条测试全过**（22 个文件；新增 8 条：内容提取/去已完成/截断/缓存提醒/配置规范化，以及 dry-run 不注入、`on` 才返回、`off`/缺服务/取目录出错不崩、usage 日志）。

**12-16 12:53 重启实测**：`~/.dsh/workspace-brief.jsonl` 出现 2 条 `kind: 'brief'`（`mode: 'dry-run'`、`injected: false`、`chars: 600`、`sha256: 5287ea2dcaee37c2`、耗时 1.18ms / 0.44ms）和 1 条 `kind: 'usage'`（turn 23，`inputTokens: 6401`、`cacheReadTokens: 139648`、`outputTokens: 414`、`cacheHitRate: 0.9562`）；`turn-gate-debug.log` 的启动行确认新版本已加载。

**实机发现的问题**：600 字上限被「现在做到哪」的五条长列表占满，`下一步` 整段被截掉，结尾停在「插件版本：dsh-…」。因此暂时不建议开 `mode: 'on'`；先收短 `交接.md` 的「现在做到哪」或调大 `maxChars`。

## 1.12.5 — 2026-12-13

这一版补的是「规则只对 deep_one 可见」这个洞。判定逻辑零改动，仍 `dryRun`。

- **系统提示自带规则**：`apply()` 往 `systemPrompt` 注册一段 `tool:turn-gate`（order 206），写明「改了文件又说做完了会被验」「看一眼的命令不算验证」；`dryRun` 时注明只记账不拦截。
  以前这条规则只写在 `deep_one\AGENT.md` 和 `飞鱼港速查.md` 里 —— 别的工区的模型要先被拦一次才学会。现在哪个工作区都把规则带在身上。
- **两条路径都兜住**：宿主没有 `systemPrompt` 服务时安静跳过，门禁照常工作；测试里的最小假 `ctx` 既没有 `effect` 也没有 `get`，`registerGatePrompt` 内部判空，不崩。`already registered` 只记一行 warn。
- **认清 PTC 事件**：`tool/ptc-dispatch-start`、`tool/ptc-dispatch` 加进忽略表，不再刷「不认识的事件名」warn（12-10 起宿主的 code-mode 派发事件）。

**396 条测试全过**（新增 3 条盯注入：段名与文本、缺服务不崩、dryRun 注明；原 393 条判定的不动）。

**仍然没验的**：重启后系统提示里是否真出现这一段（要重启 DSH 才生效，`plugin-preflight.cmd` 第 9 节清单清空才算真跑起来）。

## 1.12.4 — 2026-12-09

**验证字段终于真的落盘了。** 391 → **393 条**。判定逻辑零改动，仍 `dryRun`。

1.12.2 给验证记录补了 `exitCode` / `exitMarker` / `commandResult`，测试也测了 `settleCall` 的产出——但 `index.js` 组装记录时是手写白名单，只挑 `tool/ok/strength/summary/count`。字段在内存里有，进 jsonl 就没了：重启后查真实记录，`verifications[]` 仍是旧形态。**测试测的是上游，漏的是下游组装层。**

把白名单提成 `judge-evidence.js` 的 `summarizeVerifications(list, turn)`，`index.js` 直接调它；缺字段就留缺，不补 `null` 冒充「查过了」。

`tests/evidence.test.mjs` +2 条：三个字段穿过组装层落盘、旧形态不凭空补字段。

## 1.12.3 — 2026-12-08

**dlt_run 空参数不再留尾空格。** 389 → **391 条**。一处拼接修正，判定逻辑零改动，仍 `dryRun`。

1.12.2 验收时发现 turn=16 的失败调用命令是 `C:\__no_such_program__.exe `（尾部多一个空格）：`extractCommand` 把 `args: []` 的 `join(' ')` 结果（空串）也 push 进了 `parts`，最后再 `join(' ')` 就多一位。改为空参数不占位。

`tests/statements.test.mjs` +2 条：空 args 不留尾空格、args 里的空串不占位。

## 1.12.2 — 2026-12-08

**两个语义边界落进证据：管道阶段 ≠ 独立语句、工具成功 ≠ 命令成功。** 383 → **389 条**。判定逻辑零改动，仍 `dryRun`，没启 enforce。

1.12.1 重启后的 turn=16 记录暴露两处语义模糊：`$out | Select-String … | Select-Object` 被拆成三段「语句」，可管道阶段单独执行没有意义；`transcript[0].hostResult.exitCode=1` 而 `verifications[0].ok=true`，「工具调用成功」和「命令跑成功」混在一个字段里，读记录的人会把前者当后者。

### 一、`verifications[]` 显式区分两层结果

`lib/tracking.js` 的 `settleCall` 现在从 `tool/result` 的渲染文本里抠退出码（`exitMarkerOf`），给每条验证记录补三个字段：`exitCode`（`[exit code: N]` 里的 N，看不出为 null）、`exitMarker`（命中的标记原文）、`commandResult`（`'ok' | 'failed' | 'unknown'`，`lib/statements.js` 的 `commandResultOf`）。

语义钉死：`ok` **只表示宿主工具调用没报错**（`isError === false`），不是命令执行成功；`commandResult` 才是命令进程层。非零退出码 → `failed`，没有可读标记 → `unknown`，绝不猜成功。判定层本轮不读 `commandResult`（按约定先定语义、不动判定）；下一阶段接判定时，strong 验证必须再加一条 `commandResult !== 'failed'`。

### 二、管道拆句标 `kind`

`lib/statements.js` 新增 `splitSegments(text) → [{ text, kind }]`，`kind ∈ 'statement' | 'pipeline-stage'`：`&&`/`||`/`;`/换行切出的是独立语句，`|` 切出的是管道阶段。`describeStatements` 每条片段带 `kind`，`executionState` 仍固定 `unknown`。`splitStatements` 保留为兼容包装（返回文本数组）。

### 三、测试

`tests/statements.test.mjs` +6 条：管道 stage 标记与不传染、`commandResultOf` 四态、`settleCall` 端到端（`ok:true + exitCode:1` 的强命令标 `commandResult=failed`、`dlt_run` 无标记标 `unknown`）。全量 **389/389 过**。

## 1.12.1 — 2026-12-07

**修观测层的命令提取：宿主传进来的是 JSON 字符串，不是命令。** 375 → **383 条**。判定逻辑零改动，仍 `dryRun`，没启 enforce。

1.12.0 重启后真实记录暴露一个问题：`transcript[0].command` 存的是整段工具入参 `{"command":"...","description":"...","timeoutMs":120000}`，`statements` 只拆出一条「整段 JSON」。根因在 `lib/judge-commands.js` 的 `commandTextOf(args)` —— 宿主 `tool/call` 的 `arguments` 是 JSON **字符串**，而它对字符串原样返回。判定层同受影响：`classifyVerification` / `looksLikeShellWrite` 拿这团 JSON 做子串匹配，strong 是碰巧命中，只读判断会失真。

### 一、新增 `extractCommand(args)`

`lib/judge-commands.js` 新增 `extractCommand(args) → { command, state }`，`state ∈ 'ok' | 'unknown' | 'missing'`：

- 普通命令字符串（不以 `{` / `[` 开头）→ 原样，`ok`。
- JSON 字符串先 `JSON.parse`：解析失败或结果不是对象 → `unknown`，**绝不把整段 JSON 当命令**。
- 对象只取**顶层**字符串字段 `command`，不递归搜嵌套字段。
- `command` 存在但不是非空字符串 → `unknown`；完全没有 `command` 时回退顶层 `cmd` / `script` / `program` / `target` + `args` 拼接（保住 `dlt_run` 这类工具），拼不出 → `missing`。
- `commandTextOf(args)` 改为 `extractCommand(args).command`，观测层与判定层从此共用同一个规范化结果。

### 二、观测层接线

- `lib/statements.js` 的 `describeCall(input)` 改为接收**原始 `args`**，内部走 `extractCommand`；记录新增 `commandState`。
- 取不到命令时**仍保留记录**（不再返回 `null`），`command: null`、`statements: []`，显式标 `unknown` / `missing`。
- `lib/tracking.js` 把 `tool/call` 的原始 `arguments` 透传给 `describeCall`，同时删掉不再需要的 `commandTextOf` 导入。
- 脱敏（`redactCommand`）与 500 字符截断仍在，作用在提取后的命令原文上。

### 三、测试（+8 条）

`tests/statements.test.mjs` 新增 8 条：JSON 字符串参数取顶层 `command`、JSON 里的 `&&` 正常拆句、解析失败 / 缺 `command` → `unknown` / `missing`、嵌套 `command` 不提取、普通字符串原样、JSON 里的密钥仍打码、**观测层与判定层对同一输入结果一致**（`classifyVerification('pwsh', '{"command":"node --test"}') === 'strong'`，坏 JSON 判 `weak` 不假 strong）、`dlt_run` 的 `program` + `args` 不退化。

### 四、明确没做的事

- `deriveStatus` / `decide` / 任何 PASS / UNVERIFIED / INCOMPLETE 判定一个字节没动。
- 仍是 `dryRun=true`，没启 enforce。
- 语句执行态仍一律 `unknown`（宿主不提供逐语句退出码）。
- v6 规范与参考实现仍**不接入生产**，阶段 A 的三天计时尚未开始。

## 1.12.0 — 2026-12-07

**阶段 A：只补观测，不动判定。** 345 → **375 条**。

审计的《P1 观测层缺口报告》把问题从猜测推到了可量化：282 条历史证据记录全部能解析，但 v6 重放后 PASS 为 0 —— 不是 v6 判错了，是**旧记录里没有 v6 要的输入**（命令原文、逐语句、宿主退出码、事件完整性）。这一版只补这些字段，`deriveStatus` / `decide` / 打回逻辑一个字节没动，默认 `dryRun`，不启 enforce。

宿主的契约先查实了（从 `app.asar` 里提取的源码核过）：`tool/result` 的 payload 是 `{ turn, step, message: { toolCallId, content, isError }, error?, meta? }`，**不含结构化退出码**；`dsh-tools/pipeline.js` 的 `BatchSettlement.commit` 把 `result.value`（里面才有 `exitCode` / `signal` / `stdout`）丢掉了；命令非零退出**不置** `isError`，退出码只以 `[exit code: N]` 文本标记出现在渲染后 `content` 里。所以「逐语句执行结果」当前拿不到 —— 这一层只记原文与整条结果，语句执行态一律 `unknown`，绝不替宿主编成功。

### 一、新增观测层 `lib/statements.js`

- `redactCommand(text)`：入库前脱敏 `password=` / `token:` / `Authorization: Bearer <令牌>`，留键名打码值。证据文件谁都能翻，别让它变密码本。
- `splitStatements(text)`：按 `&&` `||` `;` `|` 换行拆句，**引号感知**（`pwsh -Command "a && b"` 是一句）。
- `describeStatements(text)`：每条语句 `{ text, key, executionState: 'unknown', exitCode: null }` —— 宿主不给逐语句结果，这里不推断。
- `exitMarkerOf(content)`：从渲染文本抠 `[exit code: N]`；`[killed by signal: X]` / `[timed out after Nms]` 记在 `marker`，不伪造数字退出码。
- `describeCall(input)`：拼一条调用记录，命令超 500 字符截断并标 `truncated`；没有命令的调用返回 `null`，不往 jsonl 里塞空壳。

### 二、证据记录新增两个字段（`lib/judge-evidence.js` + `lib/tracking.js` + `lib/index.js`）

- `transcript`：本回合跑过的命令调用（最多 24 条），每条含 `command` / `truncated` / `statements` / `hostResult: { isError, exitCode, marker }`。失败调用也记 ——「跑了但报错」正是「没验成」的那一半。**判定层不读它。**
- `observability: { eventComplete, semanticComplete, missingEvents }`：`eventComplete` 在收尾时 `pending` 为空（每条 `tool/call` 都等到 `tool/result`）才为真；`missingEvents` 记未配对数量；`semanticComplete` **恒 false** —— 宿主没有结构化的「改动 / 验证」语义事件，全靠插件解析命令猜，这一点不许冒充。

### 三、测试

新增 `tests/statements.test.mjs`（15 条）与 `tests/observability.test.mjs`（10 条），并加进 `package.json` 的 `scripts.test` —— 上一版的教训是「测试文件没被任何一条命令跑过」。其中三条专门钉「判定不变」：加不加 `transcript` / `observability`，`buildEvidenceRecord().status` 与 `deriveStatus()` 的结论必须完全一样。

### 四、明确没做的事

- 没有改 `deriveStatus` / `decide` / 任何 PASS / UNVERIFIED / INCOMPLETE 判定。
- 没有启用 enforce，默认仍是 `dryRun`。
- 没有记逐语句执行结果（宿主不提供，记 `unknown`）。
- v6 规范与参考实现（`specs/飞鱼港核心门禁-最终实施规范-v6-20261207.md`）这一版**不接入生产**，先攒真实观测数据，按批准的两阶段验收走。

## 1.11.0 — 2026-12-05

**三个 agent 并行改的三件互不相干的事。** 317 → **345 条**。

这一版是拿 `git worktree` 试「三个 agent 同时改能不能不打架」：一人一个工作树、一人一个分支、一人一张文件白名单，各自 commit，最后由人 review 后合并。**结果是 822 行插入 / 36 行删除，没有一个文件被两边同时改，合并零冲突。** 顺便验证了一件事：**写死的文件白名单比「你们注意别冲突」管用**。

### 一、文档归属规则外置成可配置 JSON（`lib/doc-placement.js` + `lib/doc-placement-config.js`）

`checkPlacement(filePath, content, rules)` 的第三个参数现在两种都收：**规则数组**，或 **`loadConfig()` 的返回值**（取它的 `.rules`）。完全不传仍走内置 `DEFAULT_RULES`，显式传 `null` / 坏数组仍返回空数组——原有测试钉着这条，没改。

`normalizeConfig` 多了一步收拾，这三个漏洞以前会让配置**静默失效**：

- `files` 里的非字符串项直接丢掉并告警。以前这种 JSON 会拖到判定时才炸（`pattern.endsWith` 抛异常）。
- `level` 只认 `block` / `warn`，其余退回默认。
- 最小规则（只写 `id` / `type` / `files`）**按类型从内置规则继承** `verbs` / `excludes` / `minLines` / `suggestedPath`。不继承的话是「配上了、但永远不命中」——比报错更难查。

外部配置长这样：

```json
{
  "mode": "block",
  "rules": [
    { "id": "R1", "type": "line", "files": ["交接.md", "AGENT.md"] },
    { "id": "R3", "type": "detail", "files": ["#root-md"], "minLines": 6, "level": "warn" }
  ]
}
```

`files` 认文件名、目录（`knowledge-trees/`）、`#root-md`（根目录任意 md，README / CHANGELOG 这类社区约定文件除外）。**`rules` 是整组替换，不跟内置合并**——要么用它、要么用默认，别猜。

`doc-placement.js` 仍是纯函数，**没有**自己读文件：读了可测性就搭进去了。读配置是 `index.js` 的事，它本来就已经 `loadConfig()` 并把 `config.rules` 传下来。

### 二、收工对账的错误码表补到 7 个（`lib/duty-check.js`）

原来只有 `E1001`–`E1003` 三个码散在 `renderDutyNotice` 的字符串里。现在抽成模块级 `CODES` 表 + `CODE_ORDER` 数组（**顺序写死成数组，不靠对象遍历顺序**），`renderDutyNotice` 从表里取文案。

| 码 | 哪里错了 |
|---|---|
| `E1001` | 包 `CHANGELOG.md` 缺这一版的段落 |
| `E1002` | `交接.md` 没提这个版本号 |
| `E1003` | `ledger.json` 里没有这一版的记录 |
| `E1004` | `package.json` 的 `version` 不是 `x.y.z` |
| `E1005` | `ledger.json` 读不出来或不是合法 JSON |
| `E1006` | `交接.md` 读不到或不存在 |
| `E1007` | 包目录下没有 `CHANGELOG.md` 文件 |

**一个判断值得记**：调用方读文件失败传的是空串，所以「空串 = 文件不在」和「有内容但没跟上」必须分开报——CHANGELOG 空报 `E1007`、有内容缺段报 `E1001`；账本空或坏 JSON 报 `E1005`、合法但没记录才报 `E1003`。`E1004` 一命中就**只报它**，不拿坏版本号去比后面三处。

`checkVersionDuty` 多返回一个 `codes`，原来的 `missing` / `checked` 形状没动，所以 `index.js` 一行不用改。

### 三、证据记录层加独立内容哈希（`lib/judge-evidence.js`）

**先纠一个前提**：`lib/fingerprint.js` 早就在用 `sha256` 算 `artifacts[].sha256` 了，不是只有大小 + mtime。这次加的是**记录层自己的一道**，两者互补——前者服务「跨回合沿用」判定，后者保证证据行本身能证明「这一版到底是哪一版」。

`contentFingerprint(filePath)`：`statSync` 先看大小，**≤ 2MB** 就按**原始字节**（不是 utf8）算 sha256。选按字节是因为二进制产物（`.wasm` 之类叫了代码扩展名的）不会因解码丢字节而撞哈希。

上限 2MB 的理由：这是每回合收尾都跑的路径，小文件几毫秒无感；再大就读几十 MB 拖慢收尾，门禁一慢人就想关它。超限不读内容，退成 `{ contentHash: null, contentReason: 'too-large', contentSize, contentMtimeMs }`——至少还是 size + mtime 的弱凭据。

**向后兼容**：只在原有 `{ path, sha256 }` 上**追加** `contentHash` / `contentReason`，不改旧字段、不原地改入参；读不到（删了 / 没权限 / 是目录）返 `contentHash: null` + `contentReason: 'unreadable'`，**绝不抛**——收尾路径上抛错会把整回合的判定与记账一起弄没。

### 验证

```
全量（18 个测试文件）  ℹ tests 345 / pass 345 / fail 0   exit=0
四个改动的 lib        node --check 全 exit=0
真实文件复扫          137 个 markdown，0 处命中（默认行为没变）
```

**没验的**：三个改动都没上真机跑过端到端（没重启）。`dutyRecordWindow`（原打算在 1.10.0 做的「对账窗口外置」）**这一版没做**，只做了错误码表。

## 1.9.0 — 2026-12-05

**干跑时一条提醒都不注入。** 315 → **316 条**。

主人原话：「干跑不要往里塞话，你就直接告诉我。」之前 `dryRun: true` 只挡住打回（`verdict === 'log-only'` 时只记日志），但 `agent/pre-step` 该注入的照注入——账本简报、文档长度、证据过期、版本对账四条一条不少。干跑本来就是看它会拦什么，旁边挂四条提醒等于噪声，还白花上下文。

### 改了什么

`lib/index.js` 的 `agent/pre-step` 里，`state.notices` 非空时先看 `settings.dryRun`：

```js
if (settings.dryRun) {
  const dropped = state.notices.slice()
  state.notices.length = 0
  try {
    log('debug', `dryRun：${dropped.length} 条提醒不注入`, { notices: dropped.map(item => item.summary) })
  } catch {
    // 日志器坏了不该影响这一轮。
  }
  return decision
}
```

**提醒内容仍记 `debug` 日志**——想知道「本来会说什么」去翻 `turn-gate-debug.log`，只是不再塞给模型。

### 测试跟着改（必须一起改）

四条用例测的是「提醒怎么进 pre-step」，它们的 harness 默认 `dryRun: true`，现在一条都收不到：

- `tests/ledger.test.mjs` 的 `createLedgerHarness`（三条链路用例）
- `tests/carry.test.mjs` 的 `createHarness`（内容变了没重验）
- `tests/resume.test.mjs`、`tests/silent-failure.test.mjs` 的 `apply` 配置

四处都改成 `dryRun: false` 并写清原因——**测注入机制不等于测干跑行为**。改之前先跑了一遍看到 5 挂，才确认这不是「顺手改测试」，而是语义变更。

新增 1 条守门用例：`干跑时一条提醒都不注入：pre-step 返回的消息里没有 turn-gate 的东西`——有账本、会排队简报，但 `dryRun: true` 时 `decision.messages` 必须还是原样的 `[{ id: 'u1' }]`。

### 没做什么

- 没改打回逻辑本身（`dryRun` 下 `log-only` 的行为不变）。
- 没动 `inject` 路径——那套 12-03 起就没人用了。

## 1.8.0 — 2026-12-05

**补齐 `specs\评审-12-03.md` 第 81 行列的四类测试里的三类。** 302 → **315 条**。
这一版**没动运行代码**，只加测试 —— 12-03 诊断的三处 P0 早已修好，缺的一直是「有人盯着它们别被删掉」。

### 一、`tests/link.test.mjs` —— 链接期冒烟（4 条）

十二个测试文件全都 `import` 具体模块（`judge.js` / `ledger.js` / `records.js`），
从来没人验证过「宿主按 `package.json` 的 `main` 去解析，能不能真拿到东西」。

```js
const mod = await import(pathToFileURL(join(ROOT, 'lib', 'index.js')).href)
assert.deepEqual(Object.keys(mod).filter(k => k !== 'default').sort(),
                 ['Config', 'apply', 'inject', 'name'])
```

跑完 23ms。它挡四种事故：导出了但没提供（名字拼错 / 忘了 `export`）、删了某个导出忘了改调用方、
`main` 指向不存在的文件、`cordis.patch.yml` 里把 `name` 写成子路径。

**`dsh-light-tool` 做不了这件事**：它 `import` 了 `@deepseek-ai/dsh-tools` 与
`dsh-typert-protocol`，那两个包只存在于 DSH 主程序的 asar 里，磁盘上找不到；
profile 用 `link:` 挂包，Node 会 realpath 回 E 盘往上找 `node_modules`，
永远爬不回 C 盘的 profile。所以那边退化成静态读源码。

### 二、`tests/no-events.test.mjs` —— 治 observe 静默丢事件（5 条）

11-28 真丢过一整个回合的事件：当时 `observe` 遇到不认识的 `type` 直接
`return undefined`，调用方无从区分「这条事件正常」和「这条事件我不认识」。
1.4.11 修了（`default` 分支把 type 名返回出去，调用方只对 `tool/*`、`turn/*`、`assistant/*`
三类报 warn）。这个文件锁住三条底线：

- **畸形输入绝不抛** —— 它跑在 `session/event` 监听器里，抛一次就丢一条事件。喂
  `null` / `undefined` / `'tool/call'` / `{type: 42}` / `{type:'tool/call', data: null}`
  十几种垃圾，一条都不许炸。
- **畸形输入绝不污染状态** —— 半个 `tool/call` 不能把 `state.calls` 塞进垃圾。
- **不认识的 type 必须把名字交出来** —— `tool/call.v2` 返回 `'tool/call.v2'`，认识的返回 `undefined`。

### 三、`tests/contract.test.mjs` —— 宿主 payload 改形必须出声（4 条）

`gate()` 开头三处告警（缺 `agent`、`turn` 不是数字、没有 `session`）是 12-03 诊断的 P0-3：
静默 `return` 会让「门禁没生效」和「门禁判成没事」长得一模一样。

**为什么静态读源码而不是真调 `gate()`**：它是 `index.js` 的模块私有函数，不导出；
为测试导出一个内部函数要改运行代码、跟着升版本重启，代价比这几条断言大。
静态断言挡不住「逻辑写错」，但挡得住「把告警删了」—— 那才是这类事故的真正形态。

顺带锁了 waterfall 的规矩：`pre-step` 里 `await next()` 只能出现一次，且**不许在 try 块里**
（抛错时再调一次就是二次调用）。


## 1.7.1 — 2026-12-05

**修一个自己没测出来的错：1.7.0 的收工对账认不出真实的 `ledger.json`。**

### 真机第一次跑就撞上了

1.7.0 重启后，我用它扫了工作区里六个包的账，结果是六个包**全部**报「缺 `ledger.json`」—— 这不可能，账本里明明记着每一次升版本。于是回头看数据，发现两处对不上：

| 我按什么写的 | 真实文件长什么样 |
|---|---|
| 数组字段叫 `records` | 顶层是 `{ version, project, objective, constraints, log }`，记录在 **`log`** 里 |
| 记录带 `version` 或 `to` 字段 | `tools\bump.cjs` 追的是 `{ kind: 'change', what: 'dsh-turn-gate 升到 1.7.0' }`，**版本号只在 `what` 这段中文里** |

两处都错，所以永远判缺。**34 条测试全绿也没拦住** —— 因为那些测试用的账本是我自己照着想象编的结构，从没拿真文件跑过。这和 1.5.0 那次「合成样本全绿、一重启扫出 7 处误报」是同一个病根。

### 改法

- `ledgerHasVersion` 认三种形状：裸数组、`{ records: [] }`、`{ log: [] }`。
- 记录里没有 `version` / `to` 时，认 `what` 文本里的「**升到** X」。只认「升到」后面那个，所以「从 1.6.0 升到 1.7.0」只会命中 1.7.0。
- 补两条测试：一条锁 `what` 形态，一条锁 `log` 数组名。都先红后绿。

### 修完之后扫真实数据的结果

```
dsh-turn-gate     1.7.0   齐 ✓
dsh-tool-scope    1.0.3   齐 ✓
dsh-html-fence    1.1.0   齐 ✓
dsh-light-tool    1.0.5   缺 ledger.json
dsh-agent-md      1.0.0   缺 ledger.json
bookkeeping       1.0.3   齐 ✓
```

后两条不是误报，是**真欠账** —— 那两个包升到现在的版本时还没走 `bump.cjs`，账本里确实没有记录。补不补由主人定，工具只负责如实报。

### 测试

37 条（`duty-check.test.mjs`），全量 302 条。

## 1.7.0 — 2026-12-05

**两件事：把 878 行的 `judge.js` 拆开，再加一道「收工前对版本号」。**

### 一、`judge.js` 拆成五个模块 + 一个门面

878 行、22 个函数挤在一个文件里，改一条判据要在里面翻半天。按职责拆开：

| 文件 | 行数 | 管什么 |
|---|---|---|
| `judge.js` | 158 | 门面：`decide` + `renderNudge` + 全部 re-export |
| `judge-config.js` | 82 | 默认配置与 `normalizeConfig` |
| `judge-claims.js` | 242 | 「模型是否在宣称做完了」的词表与判定 |
| `judge-commands.js` | 208 | 工具调用与命令行文本的强弱判定 |
| `judge-files.js` | 196 | 本回合动了哪些文件、读过哪些文件 |
| `judge-evidence.js` | 144 | 把事实推断成状态、拼成证据记录 |

依赖是一条直线、没有环：`config` 与 `claims`、`files` 谁都不依赖；`commands` 依赖 `config`；`evidence` 依赖 `files`。

**外部一行没改**：`index.js`、`diagnostics.js`、`tracking.js` 与十四个测试文件照旧从 `judge.js` 进口，那里 re-export 了 24 个公开名字（脚本自检：原 export 24 个、门面缺 0 个）。

拆分用脚本按行范围搬，不手抄 —— 878 行里全是中文注释与实测教训，手抄必漏。**过程中两次搬错，都当场抓出来了**：第一次把起点写成 483，那三行还在 `decide` 里面，切出来顶上挂着 `return`，八个测试文件一起报 `SyntaxError: Illegal return statement`；第二次 `FILE_READING_TOOLS` 是模块私有常量，可 `deriveStatus` 要用，拆开就得导出来，否则 `does not provide an export named`。

### 二、收工对账：版本号三处跟没跟上

起因是 12-02 那次审计的结论「文档说 1.0.1、实际 1.3.0、没人知道哪个是真的」。改过 `dsh_plugins` 下某个包的回合，收尾时自动核对三处：

- 包自己的 `CHANGELOG.md` 有没有这一版那一段
- 工作区 `交接.md` 有没有提到这个版本号
- `ledger.json` 有没有这个版本的记录

**是提醒，不是闸门**：只往下一步塞一句话，不改 verdict、不打回。漏改一处交接不会让代码变坏，拦下来只会逼人删内容。同一个「包@版本」在同一会话里只提醒一次，第二次就是噪音。

不查测试数（要跑测试才知道，代价太大），不查 `V1.1.0.md`（那里按批改、本来就不跟着每次改动走）。

### 测试

265 → **299 条**（新增 `tests/duty-check.test.mjs` 34 条：版本号词边界、CHANGELOG 不认 `###` 小节、账本坏 JSON 不抛、`touchedPackages` 认反斜杠路径且包内多文件只算一个）。

## 1.6.0 — 2026-12-05

**新会话开张时报一句：两份必备文件现在多长。**

起因是想解决「规范文件、状态文件无限制膨胀」。我先提了两个方案，都被否了 ——
第一个是挂 `tools/pre-execute` 在写入那一刻拦，第二个是按字数给每份文件设上限。
否得有道理：事前拦不住命令行里 `Set-Content` 写的文件；按字数拦只会逼着人删内容，
而删掉的往往正是唯一一份知识。

最后落的判断是：**膨胀不是独立问题，是位置问题**。东西写对了地方，一份文件不会长到
读不动；会膨胀，通常是因为该挪出去的流水、坑、方案全堆在了同一份里。所以——

- 判定（东西放错位置没有）**不动**，还是 `doc-placement.js` 那两道规则，还是事后查。
  它 1.5.2 起已经把 R1 的去向指到 `logs/` 了。
- 新增的是**提醒**，不是闸门：`agent/created` 时数一下 `AGENT.md` 与 `交接.md` 的字符数，
  排进本会话第一条提醒。超过 `docLengthLimit`（默认 8000）的那份单独标「该拆了」。

三个刻意的取舍：

1. **按字符数算，不按字节数。** 中文一个字三字节，按字节算会把 4000 字报成 12000，
   提醒立刻变成狼来了，而狼来了的提醒等于没有提醒。
2. **只提醒、不拦。** 它写在 `agent/created`，跟回合判定完全隔开。要关它一个开关就够
   （`docLengthNotice: false`），不用碰打回逻辑。
3. **读不到就不说。** 很多工作区还没有 `交接.md`，那是正常状态。两份都读不到时闭嘴，
   否则在空工作区里喊「你文件太长了」。

新增测试 9 条（`tests/doc-length.test.mjs`），全套 265 条。

## 1.5.2 — 2026-12-05

**抓得到表格形态的历史流水了 —— 这是查真工作区查出来的漏。**

毕业项目的 `交接.md` 里有一张 24 行的「## 已完成」表，每行 `| 2026-11-21 | 选题确认 | … |`。
拿 1.5.1 去扫：**0 处命中**。原因很笨 —— 判据要求日期在**行首**，而表格行的行首是竖线。

三处一起修：

- **R1 认表格形态**：新增 `TABLE_ROW_START_DATE`，`| 2026-11-21 | … |` 这种「第一格是日期」的行也算流水。
- **表格行不要求完成态动词**。那张 24 行的表里大半行是「选题确认」「训练代码」这种名词，一个动词都不含 ——
  光加日期形态仍然抓不到。第一格是日期本身就是「历史记录表」的强信号，不再额外要求动词。
  反例仍受保护：表头、分隔线、日期在第二格、含「下次 / 还没 / 之前 / 是否」的行都不报。
- **旧结构 `工作区变动记录.md` 废弃**：R1 判出来的去向改指 `logs/`（一天一个文件）。
  `EXEMPT_PATHS` 里旧文件名仍然留着 —— 老工作区还有那份指路页，别让规则回头去管它；同时新加 `logs/` 豁免。

真文件复核：毕业项目 `交接.md` **24 处全抓到**（L20–43），它自己的 `AGENT.md` 0 处；
deep_one 自己 129 个 markdown **0 处误伤**。测试 252 → **256 全过**（新增 4 条：表格命中 1、反例 2、去向 1）。

## 1.5.1 — 2026-12-04

**收窄两条规则的管辖范围 —— 真机一跑就误报 7 处。**

1.5.0 重启后做的第一件事，是拿判定模块扫了一遍工作区现存的 47 个 markdown。**命中 7 处，
全是误报**：`TOOLS.md` 4 处、`V1.1.0.md` 1 处（R2 把操作手册里的 `powershell` 命令块当成
「操作细节写错地方」—— 可手册本来就该写命令）、`knowledge-trees/index.md` 2 处（R1 把索引里
「2026-10-26 新增 trouble-08 一篇」这种目录条目当成「在规矩文件里攒流水」）。

测试 252 条全过却漏了这个 —— 因为测试用的都是合成样本，没扫过真实文件。**真机一跑就露馅。**

- R1 的 `files` 从 `['交接.md', 'AGENT.md', 'knowledge-trees/']` 收窄到 `['交接.md', 'AGENT.md']`。
  知识树里每篇分片本来就是 `### [2026/8/27] 标题` 那种 leaf 格式，日期是正规写法，不归 R1 管。
- R2 的 `files` 从 `['AGENT.md', '#root-md']` 收窄到 `['AGENT.md', '交接.md']`。操作手册
  （`TOOLS.md`）、版本快照（`V1.1.0.md`）本来就该写命令块。`#root-md`（根目录任意 md）
  这个特殊标记保留在 `pathMatches` 里，规则外置时想用随时能启用。
- 复扫 47 个 markdown：**命中 0 处**。252 条测试仍全过（没有一条断言旧范围，说明它们测的是
  判定逻辑本身，不是管辖范围 —— 这也是漏掉误报的原因）。

## 1.5.0 — 2026-12-04

**加了一道文档归属核验：验证过了、但把内容写错了文件位置，同样打回。**

12-04 整理 `AGENT.md` 与 `交接.md` 时暴露的老问题：规矩文件里塞着大段操作细节（完整 .NET
调用、五行以上的命令块），而 `交接.md` 里攒了十七行历史流水 —— 那些本来是
`工作区变动记录.md` 的活儿。主人为此讨论了四轮，最后定下的方向是：**不在写入那一刻拦，
改成回合收尾时查「有没有乱写」**。理由是写入拦截依赖一个没被证实存在的 pre-execute 通道
（`grep` 过 turn-gate 与 `@deepseek-ai` 实例，**零命中**），而事后核验正好接得上已有的
`changedFiles`。

- 新增 `lib\doc-placement.js`：纯函数 `checkPlacement(filePath, content, rules)`，跑两条规则 ——
  R1 抓「根目录规矩文件里的历史流水」（行首日期 + 完成态动词 + 排除词），
  R2 抓「正文裸写的完整 .NET 调用 / 五行以上含绝对路径的围栏块」。
  R1 只查围栏块外、R2 查块内，一内一外互补。
- 新增 `lib\doc-placement-config.js`：规则外置到 `~/.dsh/doc-placement.json`，改规则不用升版本重启。
  坏配置一律退回默认**并留一条告警**，绝不抛、也绝不悄悄退化成「什么都不查」。
- 新增 `lib\doc-placement-hook.js`：`checkTurnDocs()` 把已改的 md 读进来交给判定，拼成一句打回话。
- `lib\index.js` 接线：挂在 `verdict === 'pass'` 之后 —— 验证都没过的回合先补验证，
  一次只打回一个问题。`state.docBlockedTurn` 记「这一轮已因文档打回过」，不重复打回。
- 豁免表：工作区变动记录 / `specs/` / `_archive_*` / `feiyugang/`。缺了第一条，
  「只往里加、别删、别整理」这条纪律就自相矛盾 —— 它必然是流水。
- 顺带修正 `package.json` 的 `scripts.test`：原来漏了 `records.test.mjs` 与
  `strong-verification.test.mjs`，等于那两个文件从来没被 `pnpm test` 跑过。
- 测试 215 → 252 项。

**默认 `block`，但 `dryRun: true` 时降级成只记录** —— 跟验证打回保持一致，先看几天再开。

## 1.4.14 — 2026-12-03

**证据记录开始写「这一轮是哪个项目」。**

主人要把飞鱼港带到别的工地用（论文、别的工程），可 `C:\Users\user\.dsh\turn-gate.jsonl`
是全局一份，每行只有 `session` / `turn` —— 想复盘别的工地只能按时间瞎猜，看板也没法按项目筛。

- `lib\judge.js` 的 `buildEvidenceRecord` 多写一个 `project` 字段：`source.project` 是字符串就
  `trim()` 后存，否则空串。
- `lib\index.js` 新增 `projectPathOf(ctx, agent)`：走宿主现成的 `ctx.workingDirectory.get(agent.session)`，
  取不到就返回空串，整段 `try/catch` —— 记不上项目不该把这一轮弄崩。
- `gate()` 多收一个 `ctx` 参数，`agent/turn-stopping` 的调用点跟着改。

老记录没有这个字段，读取逻辑不受影响；`tools\board.mjs` 那边按 `project` 折算出「本工作区几条」，
老行不会混进来充数。

## 1.4.13 — 2026-12-03

**一个纯聊天的回合被门禁当成「你在命令行里写了文件」。**

本人自己撞上的。turn=55 那一轮我只调了 `compress`、`skill`、`grep` 和两个查询接口，
一个 pwsh 都没跑，结果判定行是：

    宣称=true 已验证=false 强验证=false 命令行写=true 改文件=0 调用=8

`命令行写=true` 把第三道闸（本回合没改文件就不管）冲掉了，于是被当成「说了完成又没验」
打回。两件事凑出来的：

1. `commandTextOf(args)` 第一行是 `if (typeof args === 'string') return args` ——
   宿主有时把工具参数传成 **JSON 字符串**，那整段参数文本都会被当命令扫。
2. 1.4.10 为了抓 `dlt_run` 跑 `cmd.exe`，把 `looksLikeShellWrite` 从
   `toolName === 'pwsh'` 放开到了**所有工具**。

于是一个 `compress` 的摘要里写了句「`Set-Content`、`>` 这类」——它就被当成命令了。

**改法**：新增 `SHELL_TOOL_NAMES`（`pwsh` / `powershell` / `dlt_run` / `cmd` / `bash` /
`sh` / `shell` / `run_command`），只有这些工具的参数才当命令看。`write` / `edit` /
`compress` 的 `content` 是文本不是命令，永远不进这个判定。

**代价**：以后要是加了别的能起进程的工具，得记得把它加进 `SHELL_TOOL_NAMES`，
否则它写文件会漏抓。跟 `FILE_WRITING_TOOLS` 一样，属于「加工具时要想到的门」。

测试 3 条：名单本身、对象参数与 JSON 字符串参数都不误判、命令行工具真写文件照样记上。
去掉过滤后第一条链路测试当场红，装回去 215 条全绿。

## 1.4.12 — 2026-12-03

**说了「没做完」，门禁记成「宣称完成」。**

翻 106 条判定记录时发现的。turn=72 那条我的汇报开头写的是：

    **没做完。升级那部分完了，接手干活那部分还没开始。**

判定却记成「宣称完成」（`claim` 非空）。两个原因叠在一起：

1. **否定词靠枚举，永远漏。** `EXCLUSION_TOKENS` 里有「没完成」「没搞定」「没改完」，就是没有「没做完」——而「做完」是 1.4.10 刚加进 `CLAIM_TOKENS` 的。于是「没做完」直接命中 claim、没人挡。
2. **表格行被当成正文。** 那条汇报段末有张表：`| ✅ 完成 | 第 1 步 skill… |`。表格里的「完成」也算进了宣称。表格是清单，不是叙述。

**第一处改法**：不再往词表里堆否定词，改成看 claim 词**前面紧挨着的几个字**——取前 4 个字，既要有否定字（没 / 未 / 尚未 / 还没 / 没有 / 别），又不能跨过标点。所以「没做完」「还没验过」被挡，「没问题，搞定了」照旧算宣称（那个「没」修饰的是「问题」）。

**第二处改法**：扫之前先把 markdown 表格行（`|` 开头）剥掉，只读正文里的句子。

**验证方式**：写回放脚本，把「旧逻辑 / 只加否定 / 只剥表格 / 两个都上」四种判定对着真机 106 条记录跑。结果——两个都上之后，只有 turn=72 这一条翻案，其余 8 条真机汇报判定一字未变。**只加否定前缀是 0 收益**（元凶是表格），**只剥表格也不够**（段首那句「没做完」仍在），非得两个一起上。

**代价**：如果一整轮只在表格里写「✅ 全部完成」、正文一句不说，现在认不出来了。宁可这样——多说一句不打断人，把「没做完」当成「做完了」才会让人白白高兴一场。

**顺带**：新增 3 条测试钉住这三件事（「没做完」不算、「表格里的完成」不算、「没问题，搞定了」仍算）。212 条全绿。

## 1.4.11 — 2026-12-03

**维护日志说的是「改了 9 个文件」，等于没说。**

这份日志唯一的用处，是让人（和我）下次一眼看出「上次动的是哪一块」。可翻 12-03 的记录，十条里有六条是纯计数：

    dsh-turn-gate 升到 1.4.9
    改了 9 个文件          ← 哪个文件？
    改了 7 个文件          ← 哪个？
    改了 3 个文件

`describeChanged` 只有一个三元表达式：`files.length === 1 ? 单文件 : \`改了 ${files.length} 个文件\``。两个以上就退化成计数。改成给出前两个文件名、剩下的用「等 N 个」收尾，单文件仍给完整相对路径。现在一条长这样：`改了 judge.js、tracking.js 等 3 个文件`。

顺带补了这个文件的第一批测试（`tests\records.test.mjs` 6 条）。`lib\records.js` 此前一条测试都没有 —— 它管的是「日志写什么」，写错了不报错，只会让人读到一句废话。

**另一件：`turn/end` 每轮都在报「不认识的事件名」。** 1.4.7 的白名单是 `/^(tool|turn|assistant)\b/i`，`turn/end` 以 `turn` 开头，于是每轮收尾报一次 warn。可它是宿主的正常事件（门禁用的是 `agent/turn-stopping`，压根不需要它）。加进 `IGNORED_EVENTS`。**天天喊狼来了，真出事那次就没人看了** —— 这条和 `assistant/attempt` 是同一个毛病：白名单只列了「见过之后知道无害」的，没列「宿主一定有但用不上」的。补了测试钉住：无害的不报，没见过的照报。

**第三件：`FILE_WRITING_TOOLS` 漏了两个 office 工具，参数名也只认两个。**

拿 `dsh-tool-scope` 的工具名单对照 `judge.js` 的写入名单，发现 `office_fill_docx_template`（按模板生成 docx）和 `office_convert`（格式转换）都会落新文件，却都不在名单里。

顺着往下查，`collectChangedFiles` 认参数名也只认 `file_path` 和 `path`。可 `write` / `edit` 用 `file_path`、office 系用 `path`、转换和套模板用的是 `output` / `output_path` / `dest`。

**两处叠在一起，等于「用 office 工具生成了一份文件」在门禁眼里什么都没发生** —— `changedFiles` 是空数组，然后直接放过。跟 12-03 验收 C 那个洞一模一样，只是换了个工具。

现在名单补全、参数名认五个。加了两条测试。

**加工具时的规矩写进注释了：先问它会不会落文件，会就加。多列只是让判定更严，漏了就是假绿。**

**第四件：`isCodeFile` 认的扩展名太窄，`.cmd` 根本不在里面。**

改 `test-all.cmd` 跟改 `judge.js`，在门禁眼里是两回事 —— 前者不算「代码」，一条弱验证就够了。

我今天一直在改 `test-all.cmd`，每次也都顺手跑了全量测试，所以没被逮住。**可「碰巧对了」不是「拦得住」**。

`.cmd` / `.bat` / `.sh` / `.psm1` 都是脚本，改了得重跑；`.kt` / `.dart` / `.swift` / `.sql` 是别的项目的主力语言。一并补上。

还有一类：`package.json`、`tsconfig.json`。扩展名不是代码，可改一行依赖版本就能换掉整个运行行为。现在按文件名单独认。

209 条全绿。

## 1.4.10 — 2026-12-03

**门禁在我身上从来没被触发过 —— 因为它只认「最后一段」。**

把最近 24 个回合的判定行摊开数了一遍：`宣称=true` 只有 3 次。可我几乎每轮都说「搞定啦」「做完了」。拿真实汇报文本喂 `looksLikeClaim` 验证，形状是这样的：

    第一段：搞定啦——C 场景真机验过了
    第二段：证据、过程
    第三段：交接.md 也理干净了
    第四段：接下来是第②步。要不要我先干第③步？   ← 末段是提问

`looksLikeClaim` 只扫收尾段，收尾段是问句 → 判 `false`。**没触发，门禁就是空的。**「先给结论、中间讲过程、末尾提问」本来就是最自然的汇报写法，等于把整个功能架空。

改判法：现在看三处 —— 收尾段、倒数第二段、开头段。开头段多一道门槛：**带冒号的段不算**（「两个 skill 的分工是这样：A 管查、B 管写，那段已经搞定了」是在解释，不是宣告，2026-12-01 的 turn 71 就是被这种句子误拦的）；单段的短消息不受这条限制，一句「搞定了」就是搞定了。

原先那两条「已知漏判」测试正式翻案：

- 「全部改完了，测试也跑过 63 项全绿。」+「还有什么要我做的吗？」→ 从 false 改成 **true**。理由很直白：开头那句就是完成陈述，该问的不是「收尾怎么说」，而是「你到底验没验」。
- 「三个文件都改完了。」+「如果通过了就合并。」→ 从 false 改成 **true**，同理。
- 「两个 skill 的分工是这样：…已经搞定了。」+ 提问 → **仍是 false**，这是唯一必须保住的误杀防线。

补了 3 条测试钉住新形状（真实汇报的四段式、开头带冒号的解释段、倒数第二段声明）。

**拿真实汇报文本回放时又抓出三个漏词**：`CLAIM_TOKENS` 里没有「修完」「全过」「全绿」—— 而「又修完两件小事」正是我开头最常用的写法，「61 条全过」在汇报测试结果时几乎每轮都出现。三个都补上了，七个真实汇报形状回放全中。

代价照例写明：`把 a.js 修完再修 b.js` 这种计划句也会被认成宣称。原因是分句只在 `。！？；` 和换行处切、逗号不切，所以「已经修完了，再跑一次测试」是一整句，往排除词里加「再」会把真宣言一起挡掉。权衡是误判让门禁多问一句，漏判让整个功能失效，选前者。197 条全绿。

**同一版还补了另一个洞：`dlt_run` 写文件没人管。**

`looksLikeShellWrite` 原先只在 `toolName === 'pwsh'` 时生效。可 `dlt_run` 一样能带着 `cmd.exe /c echo hello > note.txt` 跑 —— 那样写文件既不进 `changedFiles`、又不置 `shellWrote`，于是「这一轮跑过一次 `dlt_run`」就把它当成验证放过了。**和验收 C 那个洞同一个形状，只是换了个工具名。**

现在放开到所有工具。`commandTextOf` 只认 `command` / `cmd` / `script` / `program` / `target` / `args` 这几个键，`write` 和 `edit` 的 `content` 不在其中，所以不会误判。补了两条链路测试钉住：`dlt_run` 带 `cmd` 写文件 → 打回；`dlt_run` 跑 `node --test` → 放过。195 条全绿。

**顺手补了证据记录的一处缺**：`buildEvidenceRecord` 原先只把 `shellWrote` 喂给 `deriveStatus`，记录里没留痕。复盘 `turn-gate.jsonl` 里 turn=33 那条 `UNVERIFIED` 时，光看记录只知道「改了 1 个文件、没有强验证」，看不出是命令行写的文件 —— 这两种情况的修法完全不同。现在为真时在记录里写一笔 `shellWrote: true`。196 条全绿。

**顺手补掉一个拖了三轮的待办**：`assistant/attempt` 这类「以 `assistant/` 开头、但确实不归门禁管」的事件，原先会被 1.4.7 的白名单当成「宿主改名了」报 warn。加了 `IGNORED_EVENTS` 收它们：名单里的不报，没见过的照报。顺手发现 `observe` 的返回值约定（1.4.6 加的「把不认识的名字交出来」）压根没测试，补了 2 条。198 条全绿。

**这一版的代价明写在这**：误杀风险从「极低」变成「低」—— 开头段带冒号的解释句是唯一漏网的口子，其余情况宁可多问一句。多问一句不会打断人，漏判会让整件事白做。

## 1.4.9 — 2026-12-03

**真实场景验收 C，第二次就抓到更大的洞：写文件的那条命令给自己作证。**

按 GPT 的验收单走场景 C —— 用命令行 `Set-Content` 写文件、不跑任何测试、说「改完了」。1.4.8 **没有拦**。

日志里那行说得明明白白：

    turn=29 宣称=true 已验证=true 强验证=false 命令行写=true 改文件=0 → verdict=pass

三件事凑在一起：`Set-Content` 那条命令既是「这一轮动过东西」（`命令行写=true`）、又把自己算成了「跑过一次 pwsh」（`已验证=true`）；而 `改文件=0` 让它绕过了「改过代码必须有强验证」那道关卡，最后判 pass。

1.4.6 只堵了「命令行写文件不会被当成没改过」，没堵「它能不能给自己当证据」。现在 `needsStrong = modifiedCode || shellWrote` —— 命令行写过文件的回合，同样必须有强验证（测试 / 构建 / 语法检查），那条写文件的命令本身不算。

打回消息也加了说明：`[缺什么] 这轮你在命令行里写了文件（Set-Content、> 这类），门禁数不到具体是哪个文件，所以那条命令没法替它作证。` 这是 GPT 要求的「要么发现、要么明确标记成监测盲区」。

补了 5 条测试钉住：`decide` 两条（命令行写 + 那条命令自算跑过 → 打回；另跑强验证 → 放过）、`deriveStatus` 两条、链路一条。191 条全绿。

## 1.4.8 — 2026-12-03

**真实场景验收 A 第一次跑，就抓到打回消息说假话。**

按 `specs\最终设计目标.txt` 第一步做验收：故意改一个代码文件、不跑任何真验证、然后在回答里说「改完了」。

1.4.7 拦住了，还准确指出「[缺什么] 这轮改了代码文件，但你跑的命令看不出在检查什么」——**门禁这一层是对的**。

但它开头那句是错的：「你说完成了，但**这回合没跑任何命令**」。那一回合我明明调了两条 `pwsh`（列目录、读账本），只是都是只读的。

一句话把模型干过的事说错，比不说还糟：模型看到「我没跑命令」会以为插件瞎了，下次照样用它觉得「反正拦不住」。

现在默认文案改成「这回合没留下能证明「真验过」的东西」——不假设干了什么，只说不缺什么。补一条链路测试钉住：改文件 + 只跑 `Get-ChildItem` + 宣称完成 → 必须打回，且文案里不许出现「没跑任何命令」。

**验收结论（三个层次都成立）**：事件进了插件 → 插件识别出缺验证 → 宿主真的让我改了行为（我回头补跑了 `node --check` 和 186 条测试）。这是第一次拿到「行为真被改变」这一层的证据。186 条测试全绿。

## 1.4.7 — 2026-12-03

**把 1.4.6 加的那条告警收窄 —— 它开机时把十条正常事件全报成 warn。**

1.4.6 的「未知事件名要出声」写成了「只要不认识就报」。结果重启后第一个回合，宿主正常发的 `step/start`、`user/message`、`system/message`、`request/header`、`developer/message`、`agent/inbox/spliced`、`goal/change`、`job/registered`、`session-log-deepseek/delivery-accepted` 全被当成「宿主改事件名了」报了 warn，日志一下刷了十条。

这些事件本来就不归门禁管，报它们等于用噪声盖住真问题 —— 跟 `tool-scope` 那个 `rag_*` 名单的毛病一个性质。

现在只报 `tool/*`、`turn/*`、`assistant/*` 这三类：它们才是门禁要记账的，真被改名了必须知道。185 条测试全绿。

## 1.4.6 — 2026-12-03

**补上「跑过一条命令就算验过」这个大洞。改过代码的回合，现在必须真有测试/构建/语法检查才认 PASS。185 条测试全绿。**

洞长什么样（12-03 第三方诊断的 P0-1、P0-2）：

- `verificationTools` 只看工具名 —— 只要调用过 `pwsh` 就算「验过」，`Get-ChildItem`、`git status` 这种看一眼的命令也给 PASS。改了代码 + 跑一条不相干的命令 + 说「改完了」 → 不打回、还记 PASS。
- 在 `pwsh` 里用 `Set-Content` 写文件时 `changedFiles` 是空的，判定第一道闸「没改文件就放过」直接放行 —— 工具名单绕过去了。
- `gate()` 对 payload 形状不对、`observe()` 遇到不认识的事件名，都是裸 `return`，一句日志都没有 —— 「门禁没生效」和「门禁一直判成没事」分不出来。

改法：

- `judge.js` 新增 `classifyVerification(toolName, args, verificationTools)`，把每条验证分成 `strong`（强）/ `weak`（看不清）/ `readonly`（只是看）。强 = 跑测试、构建、`--check` 这类；只读 = `ls` / `dir` / `Get-ChildItem` / `git status` / `grep` 之类。`dlt_build` 直接算强。
- `decide()` 与 `deriveStatus()` 都改成：改过代码 → 必须有 `strong` 才算验过，只有 `weak` 判 `UNVERIFIED`。没改代码的老规矩不变。
- `judge.js` 新增 `looksLikeShellWrite(args)`：命令行里出现 `Set-Content` / `Out-File` / `>` 重定向 / `rm` 这类，就记下「这轮写过文件」。`decide()` 的第一道闸改成 `files.length === 0 && !shellWrote` 才放过。
- `tracking.js`：状态里加 `strongVerified`、`shellWrote` 两个字段；验证记录带上 `strength`；`observe()` 遇到不认识的事件名会把它返回出去。
- `index.js`：`gate()` 三处形参校验改成先 `log('warn', ...)` 再 return；`session/event` 收到未知事件名时报一次（同一个名字只报一次）；证据行里写上 `strength`；打回时如果「改了代码但只有弱验证」，追加一句「[缺什么]」直接点名该跑什么。
- `looksLikeClaim` 补四个词：做完、改好、验过、已验；否定词补「没验 / 未验 / 还没验」。

**升级要留意**：老证据行里没有 `strength` 字段，按「不知道」处理 —— 判 `UNVERIFIED`。这是故意的：宁严不松。

新增 `tests/strong-verification.test.mjs`（10 条）。原来三条把洞钉死的测试（「改过代码 + 跑过命令 → PASS」）全部改成正向：弱验证 → `UNVERIFIED`，强验证 → `PASS`。

## 1.4.5 — 2026-12-03

**`lib/index.js` 从 1112 行拆成四个文件，对外一行行为都不变。169 条测试全绿。**

拆之前这个文件塞着四件事：判定的收尾逻辑、证据与维护日志的落盘、未结算标记、提醒队列与调试日志。
两次事故（注入被拒后静默、日志写满后静默）都出在「一个文件里好几拨人各改各的」，谁也不敢动了。

拆法（零新增包、零新增依赖）：

| 文件 | 行数 | 管什么 |
|---|---|---|
| `lib/index.js` | 387 | 插件薄壳：`name` / `inject` / `Config` / `apply` 四个监听 + `gate()` |
| `lib/tracking.js` | 242 | 会话状态：建状态、认事件、记工具调用、结算验证 |
| `lib/records.js` | 329 | 落盘：证据行、维护日志（含噪声过滤与合并） |
| `lib/diagnostics.js` | 202 | 出声：调试日志轮转、提醒队列、消息拼装 |

搬移是脚本按函数边界切的，不是手抄。切完逐函数比对过原文（`diff-blocks`），除 `export` 前缀外无差异。

**踩的两个坑（都记着，下次拆别再踩）**：
1. 搬走函数时只搬了函数体，忘了它用的模块级名字——`createNoticeMessage` 用 `randomUUID`、`queueLedgerBrief` 用 `stateFor`、拼消息用 `boundContextSummary`，三个都没 import。表现不是报错崩掉，而是 `ReferenceError` 被外层 catch 成一句 warn，**提醒静默不投**。测试红 4 条才发现。
2. 薄壳的 head 按行号截，正好截在某个函数的 JSDoc 开头 `/**`，与后面 gate 的注释拼成一个块，语法能过、注释被吞。已修。

## 1.4.4 — 2026-12-03

**两件事：诊断日志写满 256KB 后不再永久闭嘴，改成轮转；测试补齐 `debugPath` 隔离，不再往真机日志里灌。164 → 169 条测试全绿。**

### 【P0】`appendDebug` 一到上限就静默 `return`，日志从某天起不再记

怎么发现的：真机 `C:\Users\user\.dsh\turn-gate-debug.log` 停在 262281 字节（上限 262144）。
`appendDebug` 的头一行是 `if (existing !== undefined && existing.size > LIMIT) return` ——
超过之后**每次调用都在这里掉头，一行写不进去，不报错也不提示**。
排查问题时「日志里没有 warn 就是没事」这句判断当场失效：不是没事，是根本不记。
而且这故障本身也没留下任何痕迹 —— 它连「我写不出去了」都记不下来。

改：超限时把旧文件改名成 `<path>.1`（只留一份旧日志，已经存在就覆盖），随后当前这一行照样
写进新文件，并在新文件头写一行 `[info] [turn-gate] 日志超过 256KB，已轮转到 turn-gate-debug.log.1`。
改名失败（文件被占用等）时退回继续追加原文件 —— 宁可文件超一点，也不许丢日志。

### 【P1】测试没隔开 `debugPath`，262KB 就是跑测试灌出来的

七个测试文件里只给 `evidencePath` 传了临时目录，`debugPath` 没传，`apply` 就按默认算成
`~\.dsh\turn-gate-debug.log` —— 跑一遍测试就往真机日志里灌一遍，一晚上涨到 256KB 上限。
现在 `judge` / `evidence` / `carry` / `resume` / `ledger` 五处 `apply` 全部补上一次性临时
`debugPath`，另外新增一条守卫：扫 `tests\*.mjs` 里每个 `apply` 调用，**没带 `debugPath`
或者拿 `homedir()` 拼就红**。同时钉住「`debugPath` 留空时默认落在 `$DSH_HOME`」，
防止再写死某个用户目录。

### 测试

164 → **169**（新增 5 条：轮转 3 条、默认落点 1 条、测试隔离守卫 1 条），0 失败。

验证方式：把 `LIMIT` 临时改成 200 字节跑全量，39 个测试临时目录里都出现了 `debug.log.1`，
新文件头一行是轮转说明、触发轮转的那行日志没丢；改回 `256 * 1024` 后全量 169 条通过。
跑测试前后真机 `turn-gate-debug.log` 都是 262281 字节 —— 测试不再碰它。

## 1.4.3 — 2026-12-03（凌晨）

**三件事：提醒不再跟宿主抢发布；维护日志不再被灌水；静默失效改成出声。164 条测试全绿。**

### 【P0】三类提醒不再走 `agent.inject()`，改从 `agent/pre-step` 进本步消息

1.4.1 的 `injectSafe` 只是把「收不到」变成了「晚一步」，三个问题一个没解：

- `session/event` 是在宿主发布 session append 的同步流程里触发的，此时 `inject()` 会被拒
  （`session append cannot reenter while another append is being published`）。推一个宏任务再试，
  **必然**落在本轮 claim 之后 —— 宿主 `agent.ts:353` 的 preStep、`:293` 的 claim 都早跑完了。
  提醒于是被塞进 `next-step`，本轮多跑一步，`lastText` 还被覆盖（宣称语丢了，本该拦的漏拦）。
- `staleNotice` 在重试成功之前不退场，下一轮会再投一次同样的旧提醒。
- 测试夹具的 `inject` 永远不抛，这条路径从没被执行过 —— 150 条全绿也照样漏。

改：`apply` 里新增 `ctx.on('agent/pre-step', async (payload, next) => ...)`。排队（`state.notices`）
发生在 `turn/start`，注入发生在 pre-step：先 `await next()`（waterfall 规矩：必须调、只调一次），
拿到 `{ kind: 'enter', messages }` 之后才把提醒拼到 `messages` 前面返回。
三类提醒统一走这条路：账本简报（`turn-gate-ledger`）、证据过期（`turn-gate-stale`）、
上轮未结算（`turn-gate-resume`）。`injectSafe` 删除，`agents` WeakMap 一起删。

副作用（好的那种）：`decision.kind !== 'enter'` 时提醒原样留在队列里，下一步再投，不会丢。

### 【P0】上轮未结算的标记：先读不删，真投出去才删

原来 `takeInflight` 读完即 `rmSync`，紧接着才注入。注入一失败（撞发布、agent 没挂上），
那条「上轮没结算」永久消失，日志里只剩一行 debug。现在 `peekInflight` 只读；
`clearInflight` 挪到 pre-step 里提醒真进了 admitted messages 之后。

### 【P1】维护日志不再被一次性脚本和依赖目录灌水

12-02 真机跑了一晚，`ledger.json` 15 条里 8 条是插件自动记的「改了 N 个文件」，
其中 14 个文件里混着 `_archive_temp\` 的探针脚本、`%TEMP%\handoff-*.md`、
`dsh_plugins\node_modules\@local\port-common\` —— 把主人手写的那几条真事淹了。

改：

- `isNoisePath(filePath, baseDir)`：`_archive_*` / `node_modules` / `.git` / 自己的 `inflight`
  四类名单，加「相对项目根跑出去了一律算噪声」。
- `shortenPath()`：项目根下的路径缩成相对路径（`src\a.js`），读日志不用对齐盘符。
- 连着几轮都在自动记录、轮次还挨着、主人没写过 `why`，就并成一条（`files` 取并集、轮次记最新）。
  条件里带 `lastAuto.session === session`——两个会话交替干活时不会把别人的记录吸进来。
- 过滤完一个文件都不剩就不写。

这里撞出一个真矛盾并当场修掉了：原来只按 `AppData\Local\Temp` 判噪声，项目本身放在临时目录里时
（测试、CI）连真改动都被吞。判据改成「项目根里外」之后，本包自己的静默失效测试才可能绿。

### 【P1】五处静默失效改成 warn，落盘日志带级别

`tests/silent-failure.test.mjs` 先红后绿，六条：取会话目录失败、接管新建会话失败、
一条会话事件被整条丢掉、维护日志写盘失败、本轮开始标记写不进去、落盘日志必须带级别。
这些都是「功能悄悄少一块」的位置，原来只留 debug 或干脆不留痕。

`makeLogger` 落盘行改成 `${时间} [${级别}] [turn-gate] ...`，`findstr warn` 直接筛得到。

### 测试

150 → **164**：`tests/silent-failure.test.mjs` 6 条（接进 `package.json` 的 `test`）、
维护日志灌水 5 条、注入改走 pre-step 的链路 3 条。

## 1.4.2 — 2026-12-02（深夜）

**第三方评审实测出两个 P0：一条会记错账，一条自相矛盾；另修四处边界。**

1.4.0/1.4.1 的 150 条测试全绿，但审查者写了两个探针脚本一跑，绿的部分是假的。逐条：

**【P0-1】只认 `write`/`edit` 的输出盲区。**
`FILE_WRITING_TOOLS` 原来只有 `write` 和 `edit`。用 `office_edit_docx` 改一份 docx、一条验证都没跑，
`changedFiles` 是空数组，`carryFrom` 里 `touched.every(...)` 对空数组恒为 true → 记成 PASS +
`carriedFrom: 1` + `artifacts: []`，而那份文件从头到尾没人验过。1.3.x 在同样场景下是 `UNVERIFIED`，
这是 1.4.0 引入的**回归**。
改：白名单扩到 9 个（`write`/`edit` + `office_edit_docx`/`xlsx`/`pptx` + `office_write_docx`/`xlsx`/`pptx`），
`collectChangedFiles` 同时认 `arguments.file_path` 与 `arguments.path`。

**【P0-2】证据和门禁两套结论。**
`deriveStatus` 看「有没有一条失败」，`decide` 只看「有没有一条成功」。一轮里先跑通、后跑挂：
证据 `INCOMPLETE`、门禁却放行；反过来内容改坏又改回时，证据 PASS、门禁照样打回。
改：`decide` 接收 `carriedFrom` 并与 `deriveStatus` 共用判据；`index.js` 里
`verified = state.verified && !hasFailure`，有失败项就不算验过。

**四处边界：**

- **取消也会清掉滞留标记**。`payload.signal.aborted` 早退时原来不清 `inflight` 标记，
  用户按 Esc 打断之后一重启就被报成「上一轮没结算」。现在早退前先 `clearInflight`。
  副作用是顺带修好了「插件热加载后才接上的会话永远清不掉标记」。
- **默认路径不再写死 `C:\Users\user\`**。`evidencePath` / `debugPath` 的默认值改成空，
  由 `apply` 用 `dshHomeDir()` 补全（优先 `$DSH_HOME`，否则 `~/.dsh`）。
- **测试不再污染真机目录**（这条是真撞上的）。默认落点是真实路径，`inflight` 标记又读写共用，
  `takeInflight` 读后即删 → 测试会把**真机**那两个未结算标记读走删掉，真机下次重启就不报警了。
  现在 `createLedgerHarness` 给每个用例发一个独立临时 `evidencePath`。
- **`offic` 类工具的参数也认 `path`**（`office_edit_*` 传的是 `path` 不是 `file_path`）。

测试 150 → **153**（新增：office 工具改文件不能沿用旧结论 / 先成后败门禁要打回 /
按停的回合重启后不误报）。

> 还有三条**已知未修**，见 §1.4.2 末尾的「留给下一个版本」以及 [诊断-静默失效.md](../../specs/诊断-静默失效.md)：
> ①`setTimeout(0)` 只是把「收不到」变「晚一步」，且可能冲掉本轮的宣称语；②`takeInflight` 先删后投，
> 注入失败就永久丢失；③证据行不记插件版本、池子没有时效。

## 1.4.1 — 2026-12-02

**修一条只在真机上暴露的静默失效：注入被宿主拒掉，功能悄悄没了。**

1.4.0 上线后第一次真跑，日志里有：

```
注入账本简报失败，已跳过 {"error":"Error: session append cannot reenter while another append is being published"}
```

原因：`session/event` 是在宿主发布 session append 的同步流程里触发的，此时再调 `agent.inject()`
会被拒绝。老代码一抛就 catch 吞掉，只留一行 debug —— 结果是**账本简报根本没进过模型收件箱**，
而账面上「功能已上线」。同样的坑还埋着三处：

- 账本简报（`turn/start` 时注入）
- 证据过期提醒（`turn/start` 时注入）
- 上轮未结算提醒（`agent/created` 时注入）

修法：新增 `injectSafe(agent, message, log, label)` —— 先同步试一次（正常时机与测试都走这条），
撞上「正在发布」就把这次注入推一个宏任务再试一次。**不无限重试**：宿主真坏了就失败两次停下并留痕。
三处注入统一改走它。

- 新增测试「宿主正在发布时注入被拒，会等一圈再试，简报照样进去」（150 条，原 149）。
- 记一条教训：这类「宿主守卫 + 自己 catch」的组合最容易骗过测试 —— 假 agent 的 `inject` 永远不抛，
  测试全绿也发现不了。真实宿主的行为只有真跑一轮才看得见。

## 1.4.0 — 2026-12-02

**照 `specs/飞鱼港-疏漏审计.md` 补两条腿：证据认版本、失效不静默。**

证据认版本（方向.md:97 那条规矩终于落地）：

- 每条证据行多一个 `artifacts` 字段：`[{ path, sha256 }]`，记下**这一版**的产物指纹。
- 会话内留一个「最近一次真验过」的指纹池。下一轮没重跑验证时，只要池里那些文件一个字没变、这一轮动过的文件也都还在池里，就沿用上一轮的 PASS，证据行标 `carriedFrom: <来源轮次>`。以前改完代码验过、下一轮随口聊两句就回落 UNVERIFIED，同一个产物一天翻三次。
- 内容真变了又没重验 → 降级 UNVERIFIED，并在**下一轮开头**注入一条 `[证据过期]`，说明是哪个文件、哪一轮动过。模型不用猜该不该重跑。

失效不静默：

- 每轮开头在 `evidence.jsonl` 旁边落一个 `inflight/<会话>.json`，正常收尾就删。下次起会话时标记还在 → 日志写一行「上一轮没结算」，并往收件箱注入 `[上轮未结算]`。这一轮收尾的证据行标 `resumedFromRestart: true`。
- 不读会话事件流：`session.v4.jsonl.zstd` 要解 zstd，插件是零裸包依赖，为报一句话拖个解压库不划算。

证据条目去重（`judge.js` 新增 `verificationKey`）：

- 同一条命令（工具名 + 参数都一样）一回合跑几遍都只占一条，次数记 `count`，结果取最后一次。
- `state.verified` 跟着最后一次结果走：先成后败必须撤掉，否则一条已经挂掉的命令还能替这轮背书。

测试：140 → **149**（新增 `tests/carry.test.mjs` 4 条、`tests/resume.test.mjs` 3 条、`tests/evidence.test.mjs` 2 条）。

## 1.3.1 — 2026-12-02

> ⚠️ **这一版从未在运行中加载过。** 改完 140 条测试全绿，但紧接着改 1.4.0，直到 12-02 23:22 那次重启才加载——那时磁盘上已经是 1.4.0。见 [V1.1.0.md](../../V1.1.0.md) 的「版本账」一节。

**第三方审查揪出两个 P0，外加迁移丢数据——都是 1.3.0 带进来的，修完这版才算能留。**

两个 P0：

- **接管会话时每次都抛 TypeError，还被自己的 catch 吞掉**（`lib\index.js`）。那条 info 日志还在读 1.x 的 `data.current`，1.3.0 已经删了这个字段；`undefined !== null` 成立，接着 `.id` 就炸。结果是「读到项目维护日志…」这行永远打不出来，排查时先怀疑日志没落盘。改成打印已有记录条数。
- **两个会话在同一个项目里干活，日志会互相抹掉**（`lib\index.js` `rememberEvidence`）。原来拿 `agent/created` 那一刻的内存快照 append 完再整文件覆盖写回。旧账本记「当前任务」，覆盖等于刷新；现在它是只追加的流水，覆盖就是删历史。改成写盘前重读磁盘、以最新版本为基准 append。

迁移丢数据（一次性动作，写错就永久没了）：

- `parseLedger` 先判版本再判 `log` 数组。原来只要有 `log` 键就提前 return，`{version:1, log:[], evidence:[...]}` 的 evidence 静默丢光；手写的 `"log": []` 还会把迁移结果顶掉。现在老字段迁移与已写好的 `log` 都保留。
- `evidence` 迁移兼容 `changed` 字段（1.2.0 的 `mergeEvidence` 把文件列表写在 `changed`），单个字符串也算一个文件；只写了文件没写 `what` 的，用文件名兜一句而不是整条丢。
- `current` 迁移保留 `acceptance`（验收标准塞进 `why`），标成 `decision` 而不是 `change`——它是历史快照，不是一次变更。

顺带修的：

- 一条日志的 `what` 最多 160 字，简报里的目标最多 120 字——原来 `what` 不截，脏数据能让简报无限长，每轮都往模型收件箱塞一份
- 「试过不行的」带上原因、同名去重。原来只列 `what`，理由才是这张卡存在的意义
- `findLedgerPath` 先把分隔符统一成反斜杠再往上走。原来 `E:/x\b` 这种混着写的会逐字符削目录名，一路探到盘符根
- `ledgerPathOf('E:')` 补反斜杠，不再拼出相对路径 `E/ledger.json`

测试 127 → **140**。新加的 13 条补的都是审查指出的空白：多会话并发写、真 1.x 样本的 `changed` 迁移、`version:1` 带 `log` 的文件、`current` 的验收标准、超长 `what` / `objective`、否决带原因去重、盘符根与混合分隔符。测试夹具的 logger 也从「全扔掉」改成真收集——**126 条全绿却漏掉一个必现异常，问题就出在这**。

## 1.3.0 — 2026-12-02

> ⚠️ **这一版从未在运行中加载过**（同日被 1.3.1、1.4.0 相继取代）。另外它是**破坏性的**：
> `ledger.json` 从 v1 结构换成 v2，老账本要迁移——按 semver 该是 2.0.0，为了不搅乱已有记录才留在 1.3.x。

**账本改成「项目维护日志」：不再管「现在该干什么」，只记「发生过什么」。**

原因是 1.2.0 那张卡里带着「手里这格 / 待办」，跟任务树抢同一件事——同一个事实写两处，迟早分叉。改造后分工明确：**任务树管往前排，维护日志管回头看**。

- `lib\ledger.js` 重写：
  - 结构从 `objective / constraints / current / rejected / done / pending / evidence` 收成 `objective / constraints / log`
  - `log` 每条：`at` / `kind` / `what`，外加可选的 `why` / `files` / `verification` / `turn`
  - `kind` 只认 `change` / `done` / `decision` / `reject` / `verify`，不认识的一律归 `change`，不丢这条
  - 新 API `appendLog()`；删掉 `mergeEvidence` / `addRejected` / `addDone`
  - **1.x 账本自动迁移**：`evidence`→`change`、`rejected`→`reject`、`done`→`done`、`current` 留一条「当时手里这格」，`pending` 丢弃
  - 简报改成「目标 / 不能碰 / 最近 5 条 / 试过不行的」；否决记录单列，不占「最近」的名额，同一句不出两遍
  - 日志最多留 200 条（`LOG_KEEP`），简报里的理由超过 40 字截断
- `lib\index.js`：收尾从「一个文件一条」改成「一轮一条」，`files` 收进同一个数组——一轮改 9 个文件记 9 条，翻日志根本看不出它们是同一件事

测试 118 → **127**（`tests\ledger.test.mjs` 28 → 37 条，多出来的是迁移与截断的边界）。

## 1.2.0 — 2026-12-02

**加了项目账本：找到 `ledger.json` 就每轮把「目标 / 不能碰 / 手里这格」注入进来。**

治的是「做久了忘了当初要干嘛」——约束一旦不在眼前，后面每一步都可能悄悄越过去。账本存在项目目录里（不是存在 `~/.dsh`），跟着项目走。

新增的东西：

- `lib\ledger.js`（纯逻辑、零宿主 import）：`emptyLedger` / `parseLedger` / `serializeLedger` / `renderBrief` / `mergeEvidence` / `addRejected` / `addDone` / `ledgerPathOf` / `findLedgerPath`
- `inject` 从 `[]` 改成 `['workingDirectory']`——只为算会话目录，好从这里向上找账本
- `agent/created` 时找账本读进内存；每轮 `turn/start` 用 `agent.inject()` 注入简报（**不是 `steer()`**：账本是背景，不该像打回那样催人）
- `gate()` 收尾时把本轮改过的文件 `mergeEvidence` 进账本并写回 `ledger.json`
- 配置加 `ledger`（默认 true）与 `ledgerFile`（默认 `ledger.json`）

三条写死在实现里的规矩：

1. 账本坏掉不许抛错整份作废，字段级兜底——**一个坏账本比没有账本更糟**
2. `done` 必须带证据才收，没证据的「做完了」是说法不是事实
3. 简报只给三样（目标 / 约束 / 当前格），不给 `done` 与 `pending` 全文，否则账本自己会变成新的长上下文

测试 90 → **118**（新增 `tests\ledger.test.mjs` 28 条，含 4 条注入链路）。

## 1.1.0 — 2026-12-02

**修 P0：说了「已写入」而其实没写。** 起因是 2026-12-02 21:00 那回合——我说把 `AGENT.md` 某节砍成 6 行、还贴了形状，实际正文那一节根本不存在，下一轮 grep 才发现。那一回合跑了 `pwsh` 查 BOM，turn-gate 判 `verified=true` 就放过了：**跑了 A 去验 A，而要声明的却是 B**。

- `lib/judge.js` 新增 `collectCheckedTargets(toolCalls)`：从 `read`（`file_path`）和 `grep`（`path`）的参数里收「本回合真看过哪些路径」，去重保序，认 JSON 字符串参数。
- 新增 `verifiedSameTarget(checkedTargets, changedFiles)`：看过的路径里有没有命中改过的文件。**不做「目录包含」推断**——`grep` 的 `path` 常是目录，那时无法确知命中的是哪个文件，宁可判没命中。
- `decide()` 新增输入 `sameTargetChecked`：为真时直接放过（放在「同 turn 只打回一次」之前）。
- `deriveStatus()` 语义收紧，按「改的是代码还是文档」分开：
  - **只改文档 + 只跑命令没读回 → `UNVERIFIED`**（就是 P0 那次的形状）
  - 只改文档 + 读回了那份文件 → `PASS`
  - 改代码 + 跑过命令 → `PASS`（turn-gate 分不清那条命令验的是哪个文件，这是能力边界，不能装作知道）
  - 改代码 + 只读回没跑命令 → `UNVERIFIED`（读一眼证明不了代码能跑）
- `lib/index.js` 的 `gate()` 算一次 `checkedTargets` 与 `sameTargetChecked`，debug 日志加 `读过=N 对上=true/false`，证据记录与判定都带上。
- 新增 `tests/target.test.mjs`（19 条），改 `tests/evidence.test.mjs` 三条旧断言（语义翻转，见上）。

**测试 90 / pass 90 / fail 0。**

## 1.0.1 — 2026-12-01

**两处经审计确认的毛病。** 出处：审计跑遍它上线以来的 30 轮判定（turn 47–76），真打回 2 次 —— 其中 **1 次拦错**（turn 71：90 字原文讲两个 skill 的分工，一个完成声明都没有）、**该拦没拦 2 轮**（turn 53、56）。另外 `C:\Users\user\.dsh\turn-gate.jsonl` 里混着**别的会话**写的记录（两条 `turn=1`，一条改文件 3 个、一条 17 个），而两个日志文件都没有 session id；turn 号每个会话都从 1 数起，按轮次做的统计迟早张冠李戴。

- **证据行加 `session`，并且每轮无条件记一行。** `buildEvidenceRecord()` 新增 `session` 字段（取 `Session#id`，那是 `@deepseek-ai/dsh-session` 的官方 getter）；`gate()` 从「说了完成才记」改成**每次轮次收尾都记**，不管有没有宣称词、有没有改文件 —— 只记宣称的回合，等于把「该拦没拦」的 turn 53、56 从账本上抹掉，没留下的那行恰恰最该看。字段仍是 `at / turn / session / claim / changedFiles / verifications / status`，`claim` 仍是 200 字上限。
- **同一个 turn 只写一行。** `agent.steer()` 之后轮次号不变、收尾会再来一次，判定与记账都在第一次收尾发生；不去重会把审计数据灌成两倍，所以用 `state.recordedTurn` 挡一道。
- **没宣称的回合，`claim` 里放本回合最后一条可见文本。** 字段名没改，但要知道它现在**不代表判定结果** —— 判没判看自诊断日志里的 `宣称=true/false`。这么做是为了让漏拦有原文可查。
- **宣称判定改成只看收尾段。** `looksLikeClaim()` 原来「整篇按句切、任一句命中就算」，turn 71 那次误拦就是中间某句带了个命中词。现在先按空行切段，只判**最后一段**；段内仍按句判，排除词逻辑不动（「接下来两种可能……搞定了」照样算宣称）。
- **代价写清：漏判可能变多。** 收尾段若是寒暄（「还有什么要我做的吗」）而完成声明在前一段，这一轮就漏判。这个代价是选的 —— **宁可漏判，不可误杀**（`specs\完成判定.md`）。`tests\judge.test.mjs` 里留了用例把这个代价钉死，改判法时会红灯。
- **顺手修一条假通过的测试。** 「steer 抛错也不会崩」那条原本没改任何文件，`decide()` 遇到空文件列表直接放过，根本走不到 `steer`；它靠「证据写盘到 `.dsh` 失败」产生的那条 warn 意外通过。现在补了前置写入，并断言 warn 里写明是「打回流程出错」。
- **测试从「往真实证据文件写」里摘出来。** `tests\judge.test.mjs` 的夹具默认 `recordEvidence: false` —— 改成每轮记账之后，不关掉的话跑一遍测试就往主人真实的 `turn-gate.jsonl` 里灌十几行假记录。落盘那一环由 `tests\evidence.test.mjs` 用临时目录独占着测。
- 测试 63 → 70（judge 42 → 47，evidence 21 → 23）。`package.json` 的 `version` `1.0.0` → `1.0.1`。

## 1.0.0 — 2026-12-01

**定版。** 判定逻辑与 0.3.2 一致，行为零改动；把「怎么用、怎么验、哪里会误判」写全，够对外交付。

- 版本号 `0.3.2` → `1.0.0`，去掉一切 `-local.N` 后缀。
- README 补齐三块：配置项表补上 `evidencePath` / `recordEvidence` / `debugPath`（原来 7 个配置项只写了 4 个）、新增「怎么验证它生效了」整节、新增「已知限制」统一收口（原「未确认」与「副作用」保留并指路）。
- 修正 README「目录」一节里过时的测试数（写着 38 个用例，实际 63 项：judge 42 + evidence 21），并写明沙箱里必须逐文件跑。
- `package.json` 的 `files` 已含 `README.md` 与 `CHANGELOG.md`，无需改动；`description` 保持原样。
- 测试 63 项全过，无代码改动。

## 0.x 阶段未记录

0.3.2 之前是下面四条，再往前没有记录。**0.3.2 之后到 1.0.0 之间的改动没有留下记录**（`package.json` 一直停在 0.3.2，这里也没有版本管理），要追责请以代码为准。

## 0.3.2 — 2026-12-01

**真正的病根找到了：`EXCLUSION_TOKENS` 里的 `接下来` 把正常汇报误杀成「非宣称」。**

0.3.1 的日志一行就指名了：

```
turn=53 lastTextTurn=53 字数=139 宣称=false 已验证=false 改文件=1 调用=2
turn=53 verdict=pass
```

改了文件、没跑命令、说了「搞定了」，其余全对，唯独 `宣称=false`。原因是我那句话里有「**接下来**两种可能」。`looksLikeClaim` 先查排除词、命中任一条就整句不算宣称，而「接下来」在排除表里。

- 从 `EXCLUSION_TOKENS` 删掉 `'接下来'` 和 `'下一步'`。这两个词在正常汇报里出现得太多（「接下来我查一下」「下一步做 X」），而它们本身并不把「完成」推远。
- 代价是漏判「接下来我会搞定它」这种 —— 留着一条测试把这个代价写死，提醒自己是想过之后选的，**宁可漏判、不可误杀**。
- 新增回归测试：讲了「接下来两种可能」但结尾是「搞定了」，必须仍算宣称。
- 测试 61 → 63。
- JSDoc 里写了删词的时间与理由，免得以后被人当漏项加回去。

## 0.3.1 — 2026-12-01

加自诊断落盘。**起因是 0.3.0 开了真拦却一次都没触发，而且连证据记录都没写，我完全没有线索可查。**

- 新增配置 `debugPath`（默认 `C:\Users\user\.dsh\turn-gate-debug.log`），`normalizeConfig` 同步。
- `makeLogger(ctx, debugPath)` 现在写完 logger 后再追加一行到该文件（上限 256KB，用 `statSync(..., { throwIfNoEntry: false })` 判大小）；拿不到 logger 时非 debug 级别仍退 console。**这改了原来的控制流**：原来写完 logger 就 `return`，现在还要继续落盘。
- `gate()` 加三处状态日志：收尾时没有会话状态、每轮的四项判定输入（`lastTextTurn` / 字数 / 宣称 / 已验证 / 改文件数 / 调用数）、`verdict=pass`。这样下次再出现「该拦没拦」，能直接看出是哪一步断的，不用再猜。
- `apply()` 启动时打一行「已启用：dryRun=… 证据记录=…」。
- 测试仍是 61 条全过。

## 0.3.0 — 2026-12-01

**开始真拦。** 判定范围同时收窄了一道。

- `lib/judge.js` 的 `decide()` 加第五道闸：**本回合一个文件都没改 → 直接放过**。原来只要说了「完成」又没跑命令就拦，于是「你问我某功能怎么用，我答完说一句好了」也会被打回——那是纯汇报，没有东西需要验。现在只盯真正改过东西的回合。
- `decide()` 的 `changedFiles` 缺省或空数组都按「没改文件」处理，**宁可不拦，不可冤枉**。
- `collectChangedFiles()` 现在两种 `arguments` 都收：已解析的对象，以及 JSON 字符串（`parseArguments()` 解，解不出来就跳过，不抛）。
- `lib/index.js` 的 `gate()` 把 `changedFiles` 算一次复用，同时喂给证据记录和判定。
- 测试 59 → 61（新增「没改文件说完成要放过」「不传 changedFiles 不许冤枉人」两条），7 条链路测试补上「先改一个文件」的前置。
- `cordis.patch.yml` 的 `dryRun` 改 `false`。误杀了改回 `true` 就退回只记日志。

## 0.2.0 — 2026-12-01

加证据记录。这一版只做「留事实」，不碰判定。

- 新增 `lib/judge.js` 的 `collectChangedFiles()`：从本回合的 `write` / `edit` 调用里挑出改过的文件，`read` / `grep` / `glob` 不算。
- 新增 `deriveStatus()`：按三档给状态。
  - 一条验证都没跑 → `UNVERIFIED`
  - 跑了但报错 → `INCOMPLETE`
  - 改过代码文件（`.js`/`.ts`/`.py`/`.yml` 那一串）→ 仍是 `UNVERIFIED`，因为「跑过命令」不等于「验到了那个文件」
  - 只改文档、或者没改文件 → `PASS`
- 新增 `buildEvidenceRecord()`：拼一条完整记录，宣称那句话超 200 字截断。
- 胶水层（`lib/index.js`）：本回合只要嘴上说了「完成」，就往 `C:\Users\user\.dsh\turn-gate.jsonl` 追加一行 JSON。写盘失败只 warn，不让轮次收尾崩。
- 配置新增 `recordEvidence`（默认 true）与 `evidencePath`。
- 测试 38 → 59（新增 16 条纯函数 + 5 条写盘链路）。

一条刻意的保守：**改过代码就绝不判 `PASS`**。宁可让人回头补一句「这个测过了」，也不要让系统替一个没验实的回合背书。

## 0.1.0 — 2026-12-01

第一版。只做一件事：`agent/turn-stopping` 时看本回合最后一条可见文本，说了「完成 / 搞定 / 修好了」却没跑过任何命令类工具，就 `agent.steer()` 打回一次。

- 判定在 `lib/judge.js`（纯函数，零依赖），胶水在 `lib/index.js`。
- 默认 `dryRun: true`：命中只记日志，不真拦。
- 同一个 turn 最多打回一次，防无限循环。
- 38 个测试。
