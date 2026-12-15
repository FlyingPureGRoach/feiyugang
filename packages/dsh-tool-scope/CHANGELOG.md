# 变更记录

## 1.1.1 — 2026-12-13

**修 1.1.0 的挂载 bug：设置页那一页根本不出现。**

`lib\client.js` 调 `window.__ModuleLoader__.load({ id })` 时写的是 cordis entry 的 id `tool-scope`，而宿主的模块图行按 **package.json 包名**生成（`@deepseek-ai/dsh-client-modules` 里 `reconcilePackage()` → `graphRow(packageName, …)`）。id 对不上，这个 bundle 就不会被挂进页面 —— Host 侧一切正常（日志有「设置页端点已注册」），界面上什么都没有。

改成 `id: 'dsh-tool-scope'`，与 `dsh-light-tool` 的写法一致（它写的是包名 `dsh-light-tool`，不是 entry id `dlt`）。

判定/收窄逻辑一行没动，132 条测试仍全绿。

## 1.1.0 — 2026-12-13

**设置页多了一页「工具收窄」：把工具按使用频次排出来，想关哪个点哪个，不用再手改 json。**

主人 12-13 的原话是「在设置加一个交互界面，可以让我手动关闭大量工具，按照使用频次排序」。做法：

- **Host 侧**（`lib/index.js`）：新增 `tool-scope/list`、`tool-scope/setDisabled` 两个 typert 端点，浏览器端设置页直接读写 `.dsh\tool-scope.json` 的 `disabled` 名单；改完**不用重启**，下一轮 `turn/start` 重挂限制时带上新名单，兜底 guard 是每次工具调用现读内存，当下立刻拦。
- **禁用名单是全局层**（`lib/store.js`）：不分目录、叠加在「写代码 / 写文档 / 全开」档位之上；旧 json 没有这个字段就当空名单，档位记忆不受影响。上限 512 条、单个名字 ≤200 字，防手改文件拖慢每次调用。
- **频次只用来排序**（`lib/usage.js` 新文件）：逐行读 turn-gate 的证据日志，数 `transcript[].tool` / `calls[].tool` / `verifications[].tool`；读不到/坏行/路径配错一律当 0，按名字排 —— 频次绝不参与放行判定。路径可用 `config.usagePath` 或环境变量 `DSH_TOOL_SCOPE_USAGE_PATH` 覆盖。
- **`lib/client.js`**（新文件）：照 `dsh-light-tool` 的写法注册 `settings.section`（id `tool-scope`，位于设置页第 88 位），带搜索过滤、全选/全不选、只看已关、按频次/名字切换、保存提示。`package.json` 补 `exports["./client"]` 与 `dsh.client.platform: "web"`。
- **失败不外抛**：`@deepseek-ai/dsh-typert-protocol` 是可选依赖，拿不到 / 宿主没有 typert 服务 → 只少这一个页面，插件本体的收窄照常工作。

132 条测试全绿（新增 `tests/usage.test.mjs` 10 条、`tests/store.test.mjs` 的禁用名单 9 条）。

## 1.0.3 — 2026-12-03

**把名单里 10 个已经不存在的工具名删掉。不改的话，每开一个新会话就报一次错、然后降一档重试。**

`lib/presets.js` 的 `fallbackDeny` 里躺着 `rag_ask`、`rag_search`、`rag_ingest` 等 10 个 `rag_*` 名字。`dsh-kb-rag` 中午已经整包删掉，这些工具在宿主里不存在了 —— 于是 `tools.restrict()` 每次整条抛：

```
Error: tools.restrict() names unknown global tools "rag_ask", "rag_clear", ...
```

宿主日志里 12-03 一天报了 9 次，每次都跟着「试下一档」。工具还是能收窄（降档后成功），但每次开会话都白报一次错，而且真出问题时这些噪声会盖住真问题。

只删名字，别的没动。112 条测试全绿。

## 1.0.2 — 2026-12-03

**从装好那天起，它一行都没往宿主日志里写过。这次修掉了，顺便把「悄悄不工作」的几处改成出声。**

**根因**：`lib/index.js` 里判断宿主 logger 的写法是 `typeof ctx?.logger === 'function'`，
可 cordis 的 `ctx.logger` 是**对象**不是函数，这个条件恒为 `false` —— logger 永远是 `undefined`，
一路静默降级成「不写」。所以定位问题的第一现场（宿主日志）从来是空的，
查不到东西不代表没出事。

改：

- `lib/index.js:678` 新增 `resolveHostLogger()`：**对象优先**（有 `warn` / `info` / `debug`
  就 `logger.child('tool-scope')`），函数形状只作兼容。判据不再依赖「必须是函数」这个错前提。
- `lib/index.js:719` 新增 `emit()` 统一出口：先落盘，再按级别转给宿主 logger，宿主缺该级别就退到 `log.info`。
- `lib/index.js:630` `formatLogLine()` / `:643` `writeDebugLine()`：落盘从「ISO 时间 + 两空格 + 正文」
  改成 `[tool-scope] [WARN] 正文`，换行折成 `⏎`（一条事件一行，`findstr WARN` 直接筛）；
  路径可用环境变量 `DSH_TOOL_SCOPE_LOG_PATH` 覆盖。
- `lib/index.js:182`：记忆文件读坏或解析失败，原来静默当成空档位（用户的档位就这么没了、还没人知道），
  现在 `warn` 一次，并由 `:178` 的 `storeProblemLogged` 压频，不会每轮刷屏。
- `lib/index.js:509-511`：兜底 guard 内部出错，从静默改成首次 `warn`（`:493` 的 `guardFailed` 只报一次）——
  这是最后一道防线，它自己坏了必须有人知道。
- `lib/store.js:55` `parseStore()` / `:163` `loadStore()`：新增可选 `onProblem` 回调，
  把「不是合法 JSON」「读不出来」递给调用方，由调用方决定怎么出声（库函数本身不打印）。
- 其余静默 `catch`（统计可见数、执行、格式化参数、`session/event` 外层、落盘与 logger 自身、
  guard 释放）补注释写清「为什么这里可以不出声」。

**测试**：新增 `tests/silent-failure.test.mjs` 5 条，**改前 5 条全红、改后全绿**；
整包 107 → **112 项全过**。改前既有的 23 条测试一条没红 —— 这正是问题所在：
原来那套测试根本探不到这条路径。

## 1.0.1 — 2026-12-01

**修子代理里弹问必炸、堆栈刷屏。** 1.0.0 把这件事记进「已知限制」时说「只记录、未改代码」，现在治了。

- **现象**：`askEverySession` 默认开，任何子代理（subagent）开工都会走弹问分支，宿主直接拒绝 ——
  `UserQuestionError: human interaction is unavailable while the calling agent is owned by another live agent`。
  旧代码把它当普通失败处理：重试、`%o` 打整段堆栈，同一秒能刷出好几条（`Session.commit` 观察者与
  `Timeout` 两路都会调 `resolveSession`），每条约 20 行。
- **修**：`lib/index.js` 新增 `isUnaskable(error)` + `UNASKABLE_MARKERS`，认 `human interaction is unavailable`、
  `not available while the calling agent is owned`、`DELEGATED_CALLER`、`CALLER_NOT_LIVE` 这几类特征
  （message / name / code / cause 都查）。命中就 `attempts.set(session, MAX_ASK_ATTEMPTS)` 一次拉满、
  **只写一行 warn**（「子代理里不能弹问……本会话按全量工具跑」，不带 error 对象、不打堆栈）、然后返回。
- **只记一次**：新增 `unaskableLogged`（WeakSet）。后续轮次既不再问、也不再写「问了 2 次都没问成」那行 ——
  否则每轮 `turn/start` 还是刷一行。
- **主会话不受影响**：判定只认上面那几个特征串；主人关掉弹窗、超时、`ASK_ABORTED` 这类普通失败仍是
  原来的「允许下一轮再试一次」，问满 2 次后照旧打那行日志。
- **测试**：新增 2 项（集成测试里 mock `ctx.userQuestions.ask` 抛宿主那条真错）。
  断言：不抛、只问 1 次（等价拉满次数）、跳过原因只记一行且参数无 error 对象、后续两轮静默、
  手动换档仍能挂上 `restrict`。红验证做过 —— 把判定拆掉后这 2 项当场挂（21 过 / 2 挂），装回来 107 全过。
- `package.json` 版本 `1.0.0` → `1.0.1`；README「已知限制」同步改成「已修」。

## 1.0.0 — 2026-12-01

**定版。** 行为与 0.9.0 一致，代码零改动；把「怎么配、怎么验、哪里会翻车」补成能对外交付的样子。

- 版本号 `0.9.0` → `1.0.0`。
- README「配置」一节原来只讲了 `rules`，现补齐 4 个配置项的完整表：`rules` / `storePath` / `askOnNewDirectory` / `askEverySession`（后三个从 0.6.0、0.8.0 起就支持，一直没写进文档）。
- README「安装」一节原来写「本插件当前**未装进 profile**」——已过时（六个自维护插件现在都以 `link:` 挂在 desktop profile 里），改成现状 + 装/卸步骤。
- README「测试」一节原来只记 `rules.test.mjs` 的 36 项；实际有 5 个测试文件 105 项，现补全清单与本次实测结果。
- 新增「怎么验证它生效了」整节：三轮证据（`tool_scope` 工具换档 / `tool-scope-debug.log` 落盘 / `tool-scope.json` 记忆文件）。
- 新增「已知限制」一节，把散在「副作用」「未确认」里的限制收成一张表，并补一条**实测发现**：子代理会话里弹问必然失败（`UserQuestionError: human interaction is unavailable while the calling agent is owned by another live agent`），失败后按全量工具跑且每次尝试往日志写一段堆栈。**只记录，未改代码。**
- `package.json` 的 `files` 补上 `CHANGELOG.md`（原来只有 `README.md`）。
- 测试 105 项全过，无代码改动。

## 0.9.0 — 2026-12-01

`/retro` 出来的两条建议，主人说「先改了」。

- **日志加分隔线**：`apply()` 一进来就写一行 `=== 本次启动 ===`。没有它，外部检查分不清「现在的错」和「几小时前已经修好的错」—— 实测那次插件早就修好了，体检还在报 10:52 那批旧错，白紧张一场。配套 `plugin-preflight.ps1` 改成只看最后一条分隔线之后的行。
- **测试不再写生产日志**：设 `DSH_TOOL_SCOPE_NO_LOG=1` 时只走 logger 不落盘。原来跑一次测试就往 `C:\Users\user\.dsh\tool-scope-debug.log` 塞几十行，93 行里大半是测试写的，把宿主真实运行记录冲乱了。
- **新增 `lib/schema-check.js`**：把宿主对 `output.schema` 的校验规则照抄一份（抄自 `checkSchemaNode` 与 `checkObjectSchemaTail`），配 `tests/schema.test.mjs`。再写错 schema，本地就炸，不用等重启后翻日志。测试 96 → **105**，全过。

## 0.8.2 — 2026-12-01

主人说「换不了」，我去翻日志才知道：`tool_scope` 这个工具从 0.7.0 起**一次都没注册成功过**。

- **真错**在 `output.schema` 里给 `ok` 写了 `required: true`。宿主的校验器（`dsh-tools/lib/shared-DGx6D7zk.js` 的 `checkSchemaNode`）只认标准 JSON Schema 的一个子集：`required` 必须放在 object 层、而且是字符串数组；写进属性里会直接报 `schema.properties.ok.required is not supported on type "boolean"`，整个 `tools.register` 当场抛错。
- **比报错更糟的是我没看日志**：那行「注册 tool_scope 工具失败」写了三次，我连着三个版本都以为工具是好的。
- **修**：`ok` 只留 `{ type: 'boolean' }`；`parameters.preset` 补 `required: true` —— `parameters` 走的是另一套校验，那里写 `required: true` 是对的（`dlt_run` 就这么写）。
- 96 个测试照旧全过 —— 它们不校验 schema，所以三个版本都没拦住这个错。

## 0.8.1 — 2026-12-01

主人问：「为什么旧会话，比如现在和你的会话，也在弹窗」。他问得对，这是我的疏忽。

- **根因**：插件的内存一重启就清空，而 `agent/created` 里带的 `source` 我一直没看。老会话恢复（`resume`）照样被当成「没选过档」，于是重启一次，所有开着的会话第一轮开工都挨一次弹。
- **本不该漏**：`SessionStartSource` 的类型注释写得很清楚 —— `seeded creates are 'startup', while persisted loads are 'resume'`，四个值是 `'startup' | 'resume' | 'clear' | 'compact'`。
- **修**：新增 `startSources`（WeakMap，`agent/created` 时记下 `payload.source`）。只对 `startup` 和 `clear` 弹窗；`resume` 和 `compact` 一律不弹，按全开跑，真要换档就用 `tool_scope` 工具。
- 第 3 步「没命中就问一次」也加了同一道闸 —— 否则绕开上一个分支照样会弹。
- **测试 93 → 96**：旧会话不弹、压缩后不弹、清了上下文要重新问。

## 0.8.0 — 2026-12-01

主人一句「不如每个新会话都弹窗」，把我那套折中直接推翻。他说的对，这个更简单。

- **新增 `config.askEverySession`（默认 true）**：每个新会话第一次开工都弹一次，同目录再开新会话也弹。同一个会话里只问一次，不会每轮每步都烦人。
- **弹窗文案跟着改**：`question` 从「这个目录还没配工具规则」改成「这个会话留哪些工具？」；`detail` 会把上次这个目录选的档说出来（「上次这个目录选的是「写代码」」），不用每次重新想。
- `askOnNewDirectory: false` 仍然是一票否决 —— 关了就一句都不问。
- **测试 90 → 93**：记过也要问、关掉就不问、同一个会话只问一次。

## 0.7.0 — 2026-12-01

主人拍板：**工作区记默认、新会话默认沿用不弹；会话里要换，说一句就换，只影响这一个会话**。

- **新增 `tool_scope` 工具**（就 1 个）。说「这个会话换成写文档」我就调它，当场切，不重启、不改文件、不再弹。`chosen` 用 WeakMap 按会话记，改的是会话那一份，`tool-scope.json` 一个字不动。
- **为什么加工具而不是靠「我记得」**：前面连炸四回，根子全是「靠自觉」——记得问、记得挂、记得补。多 1 个工具换掉每次判断，这笔账太划算。
- **测试**：90 个全过。新增两条 —— 换档只改会话不改盘；档位名写错要明确报错，不能静默。

## 0.6.0 — 2026-12-01

找到了真正的病根，而且**不是我以为的那个**。

0.5.0 起来时日志写着「挂了 42 个名字，可见工具还是 86 个 —— restrict 没进 view」，我当场判定 `restrict()` 在这台机器上不工作。**判错了。**

翻日志里 13:56 前后的几行才看见真相：

```
2026-12-01T05:56:56.718Z  问新目录 E:\work\graduation project 时没问成，
本会话按全量工具跑: Error: cannot get property "userQuestions" without inject
```

四个时间点跟主人截图的时刻严丝合缝。**主人能调 `schedule_list`，不是限制没挂上** —— 而是他在论文目录开会话，那里还没配规则，插件正要去弹问，却因为 `inject` 里少写了一个服务名当场失败，退回全开。行为完全符合设计，只有「弹问」这一步是坏的。

- **修：`inject` 补上 `userQuestions`**。cordis 里访问没写进 `inject` 的服务是直接抛错，不是返回 `undefined` —— 所以 `ctx?.userQuestions` 的 `?.` 一点用没有。
- **改：日志不再自己下结论**。原来那句「restrict 没进 view」是我拿「同一轮里再读一次 `definitions()`」当证据；`view` 要到下一步才刷新，这么比必然相等，纯属误导自己。现在只记事实：「挂上 42 个名字（那一刻可见 86 个工具）」。
- **测试**：88 个全过。

## 0.5.0 — 2026-12-01

0.4.0 名单全对了、日志也写着「收窄 42 个工具」，但主人 13:49 重启后、13:56 在同一个会话里调 `schedule_list`，**依然成功返回 53 条**。也就是说 `restrict()` 调用没报错、看着像挂上了，**实际一拦不住**。

翻源码看清楚了：`restrict()` 内部是 `this.layers.effect(this.ctx, layer => layer.restrictions.append(compiled))` —— 限制挂在这个 ctx 的 fiber 上，**fiber 失效就连带摘掉**。而 0.2.0 起我们用 `settled` 保证「一辈子只挂一次」，正好让这个失效无法自愈。

- **修：去掉 `settled`，改成每轮 `turn/start` 都重挂一次**。`attachRestriction()` 本来就会先摘旧 disposer 再挂，幂等。日志只在每会话首次打，不会刷爆自诊断文件。
- **新增 `chosen` WeakMap**：会话定过档就记下来，后面每轮只重挂、不再查盘也不再问。
- **新增兜底 `ctx.tools.guard()`**：这是这次真正的保险。guard 是同步的、挂在插件自己的 ctx 上，不依赖 agent 那层 fiber 的生命周期，所以它不会像 `restrict()` 那样活不过一轮。定过档的会话里，静态名单上的工具在执行前直接被按下来，返回「这个目录选的是『写代码』档，xxx 在这里不开放」。
- **`inject` 加 `tools`**，`package.json` 里同步。
- **测试**：88 个全过。把「同一个 turn 重复触发不会挂两遍」改成「每轮都重挂」（语义变了），新增一条直测兜底 guard 的用例。

## 0.4.0 — 2026-12-01

0.3.0 这次真挂上了（`tool-scope-debug.log` 里写着「本会话收窄 42 个工具」），但**少砍 4 个**：`schedule_list` 还能调、返回了 53 条真任务。

原因：`agent.ctx.tools.definitions()` 返回的清单**不全** —— `schedule_*` 明明能调，却没出现在清单里，按前缀展开自然一个都没命中。而静态名单原来只在「一个工具名都没拿到」时才用，这种「拿到一半」的情况正好从缝里漏过去。

- **修：静态名单从「退路」改成「每次都并进去」**。动态命中 ∪ 档位自带名单，不再二选一。这是这次 42 vs 46 的直接修法。
- **新增：两档降级**。`buildFilter()` 返回 `tiers`，`attachRestriction()` 按顺序试挂 —— 完整档被 `restrict()` 拒绝（静态名单里有个名字当前环境根本没有）就退到「只用动态命中的」那档，至少砍掉能砍的。不能因为多一个名字把整条规则作废、反而全放开。
- **改：写代码档不再砍 `openmaic_`**（4 个）。一是实测它这次也没出现在动态清单里；二是主人正要拿它画图看板，砍了反而不方便。
- **测试**：87 个全过。新增「清单漏一组时给出两档降级顺序」「restrict 拒了完整名单就退到动态那档」，并把原来的「拿不到清单返回 null」改成「静态名单照样挂上」。
- **核对**：静态名单 42 个名字逐个比对真实工具表（`_archive_temp/tools-list.txt`），全部命中、零多余 —— 名字写错一个就会让整档失效。

## 0.3.0 — 2026-12-01

0.2.0 上线后**一个工具都没砍**（`schedule_list` 还能调），弹窗也没出现。这一版修根因。

原因：`agent/created` 触发那一刻，`agent.ctx.tools.definitions()` 还是空数组，档位前缀展开成空名单 → `buildFilter()` 返回 `null` → 干脆没挂限制。旧版走静态精确名单，不依赖运行时工具表，所以能生效。

- **修：挂限制的时机挪到 `turn/start`**。`agent/created` 只登记会话 + 延迟 1.2 秒试一次；真正可靠的是每次 `session/event` 的 `turn/start`——那时工具表一定就绪。
- **修：拿不到工具表不再当成「处理完了」**。以前返回 `null` 就直接标记 settled，之后再也不试；现在不标记，下一轮接着试。
- **新增：写代码档带静态名单退路** `fallbackDeny`（46 个 2026-12-01 实测过的精确名）。只在**一个工具名都没拿到**时才用；拿到名字却一个没对上时不许用，否则 `restrict()` 因未知名字整条抛错、反而全放开。
- **新增：弹窗重试上限** `MAX_ASK_ATTEMPTS = 2`，问不动就放弃，不每轮烦人。
- **新增：自诊断日志** `C:\Users\user\.dsh\tool-scope-debug.log`（上限 256KB）。宿主日志在外面翻不到，排查「为什么不生效」只能靠自己写一份。
- **修**：同一 agent 重挂限制前先摘旧的，避免 mask 层层叠。
- **改**：配置声明挪到 `lib/config.js`，手写 standard-schema，不再 import `@deepseek-ai/schemastery`。少一个运行时依赖，也让裸 node 能跑集成测试（那个包只装在 profile 的 node_modules 里，从插件目录 import 会 `ERR_MODULE_NOT_FOUND`）。
- **新增：11 个集成测试**，用假宿主把 `apply()` 真跑一遍 —— 覆盖「建会话时工具表还空」「下一轮才拿到真名字要补挂」「弹问后当场挂上并写盘」「ask 抛错可重试、问满两次放弃」「静态规则优先于记忆文件」。这些用例是 0.2.0 该有却没有的，纯函数测试一个都测不出时机错误。
- **测试**：85 个用例（rules 36 + presets 23 + store 15 + 集成 11），全过。

## 0.2.0 — 2026-12-01

把「手写一份精确工具名单」换成「让插件自己问、自己记」。

- **新增：目录档位**。三档 —— 写代码 / 写文档 / 全开。档位里写的是**前缀**，运行时对着真实工具表展开成精确名。以前写错一个工具名会让整条规则作废、结果反而全放开；现在对不上只是少砍几个，永远不会因为改名而翻车。
- **新增：记忆文件** `C:\Users\user\.dsh\tool-scope.json`。一个文件管所有目录，主人能直接打开看、能用记事本改。坏了就当没配过（回到全开），不会崩。
- **新增：新目录弹一次问**。会话第一次开工时，如果这个目录没配过，就用宿主的 `ctx.userQuestions.ask()` 问一次「写代码 / 写文档 / 全开」。选完写进记忆文件、**当场挂上限制**，不用重启。
- **新增配置**：`config.storePath`（记忆文件位置）、`config.askOnNewDirectory`（设 false 就永不过问）。
- **改进**：工具清单改成运行时读（`agent.ctx.tools.definitions()`），不再手抄；拿不到就不挂限制，会话照常跑。
- **保留**：`config.rules` 静态规则仍然有效，且优先于记忆文件 —— 想钉死某个目录就用它。
- **测试**：72 个用例（rules 36 + presets 21 + store 15），`node --test --test-isolation=none` 全过。

## 0.1.0 — 2026-12-01

初版。按 `config.rules` 里的 cwd 精确匹配，在该 agent 的 ctx 上挂一条 `ctx.tools.restrict()`。
deep_one 一条规则砍掉 46 个工具，工具表 120 → 74。
