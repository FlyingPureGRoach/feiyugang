# dsh-turn-gate

一句话：**模型嘴上说「完成了」，但这回合一条命令都没跑 —— 把这个回合打回去，让它补验证。**

## 它治什么病

模型有时候会说「已修复」「搞定了」，而这一回合里它只读了几个文件、改了代码，
并没有真跑一遍测试或构建。轮次就这么关了，主人得过一会儿自己发现是空话。

本插件在轮次真正关闭前拦一道：查这个回合**最后一条可见输出的收尾那段**，如果像在宣称完成，
而整回合没调过任何命令类工具，就用 `agent.steer()` 塞一条短提示进它下一步的收件箱。
轮次因此不关，模型得再走一步 —— 要么补上验证命令并把输出贴出来，要么改口说清哪部分没验。

## 判定：三道闸

1. **它在宣称完成吗**（`looksLikeClaim`）—— 命中「完成 / 搞定 / 好了 / 修好 / 弄好 / 做好 /
   改完 / 收工 / 通过 / 跑通」。句子里带疑问（`?` `吗` `要不要` `是否`）、否定
   （`没完成` `还没` `没通过` `跑不通`）、将来或条件（`之前` `后再` `再说` `接下来` `如果`），
   整句都不算宣称。**先排后判**：不然「没完成」里那个「完成」就会误命中。
   **只看最后一段**（1.0.1 起的判法）：按空行切段，只判收尾那段，段内再按句判。
   完成声明几乎总在收尾，中间段是在讲过程 —— 原来的整篇逐句会在「中间某句恰好带了个
   命中词」时冤枉人（2026-12-01 审计的 turn 71 就是这么拦错的）。
2. **这回合真验过吗**（`isVerificationCall`）—— 只看命令类工具：默认 `pwsh`、`dlt_run`、
   `dlt_build`。`read` / `glob` / `grep` / `write` / `edit` 一律不算。跑了但报错的命令也不算。
3. **同一个 turn 打回过没有** —— 打回过就放过。这一条是防死循环的硬要求：`steer` 之后
   轮次号**不变**，没有这个标记，模型每说一次「完成了」就会被无限次打回。

三道闸都过才动手。任何一步抛错都吞掉 —— 插件的错绝不该掀掉会话的轮次收尾。

## 第四道闸：文档归属核验（1.5.0 起）

前三道闸管「有没有验」，这一道管**「内容有没有写错文件」**：验证过了、也真的验了，但把操作细节塞进了 `AGENT.md`、把历史流水攒进了 `交接.md` —— 同样打回。

它挂在三道闸**之后**，因为一次只打回一个问题，原因只有一个；验证都没过的回合先补验证。`state.docBlockedTurn` 记「这一轮已因文档打回过」，跟验证打回一样，同一轮不打第二次。

两条规则。**管辖范围只有 `AGENT.md` 与 `交接.md` 两份** —— 就是「跟着每次改动走」的规矩与进度文件；操作手册、版本快照、知识树索引都各有各的写法，不在范围内（1.5.1 收窄的，详见 CHANGELOG）。

**这条管辖范围本身就是约定**：内容写进别的文件，门禁看不见，等于没写。所以规矩要进 `AGENT.md`、现在状态要进 `交接.md`、历史要进 `logs/` —— 三样各归各位，门禁才拦得住。搭工作区时用配套的 [`feiyugang-workspace`](../../skills/feiyugang-workspace/SKILL.md) skill，它把这条写进标准里了。

| 规则 | 抓什么 | 判据 | 该挪去 |
|---|---|---|---|
| R1 | 规矩或进度文件里的历史流水 | **行首**日期（`- **2026-12-04**` / `2026年12月4日` …），或**表格第一格是日期**（`\| 2026-11-21 \| … \|`）+ 完成态动词（表格行不要求），且不含「不要 / 还没 / 下次 / 之前 / 是否」这类排除词 | `logs/` |
| R2 | 规矩或进度文件里的操作细节 | 正文**裸写**的完整 .NET 调用（`[IO.File]::` / `[Text.Encoding]::` …）；或五行以上围栏块里含绝对路径 | `knowledge-trees/` |

两处刻意的取舍：

- **R1 只查围栏块外、R2 查块内**。树里举例子写一段假流水是教学，不是流水。
- **R2 只认裸写的 .NET 调用**，包在行内反引号里算引述。不这么定，`AGENT.md` 铁律 5 里那两句现成的 `` `[IO.File]::ReadAllBytes($p)[0..2]` `` 会让你上线第一次就被自己打回。

豁免表（一眼都不看）：`logs/`、`specs/`、`_archive_*`、`feiyugang/`、README / LICENSE / CHANGELOG 这类社区约定文件。`logs/` 一天一个文件、只往后加 —— 它整份都该是流水，缺了这条「只往里加、别删、别整理」的纪律就自相矛盾。旧的单文件 `工作区变动记录.md` 仍然豁免，那是给还没拆分的老工作区留的退路。

规则外置在 **`~/.dsh/doc-placement.json`**，改完下一轮就生效，不用升版本重启：

```json
{
  "mode": "block",
  "rules": [
    { "id": "R1", "type": "line", "files": ["交接.md", "AGENT.md"] },
    { "id": "R3", "type": "detail", "files": ["#root-md"], "minLines": 6, "level": "warn" }
  ]
}
```

`mode` 三选一：`off` 不查、`warn` 只记日志、`block` 打回（默认）。配置写坏了不会瘫，也不会悄悄退化成「什么都不查」—— 退回默认并在日志里留一条告警。

`files` 认三种写法：文件名（`交接.md`）、目录（`knowledge-trees/`）、`#root-md`（根目录任意 md，README / CHANGELOG 这类社区约定文件除外）。**`rules` 是整组替换，不跟内置合并** —— 要么用它、要么用默认。

**两个容易配出「静默失效」的地方，1.11.0 堵掉了**：

- `files` 里混进非字符串（比如写成对象）—— 以前会拖到判定时才炸（`pattern.endsWith` 抛异常），现在加载时就丢掉该项并告警。
- 只写了 `id` / `type` / `files` 的**最小规则** —— 现在按类型从内置规则继承 `verbs` / `excludes` / `minLines` / `suggestedPath`。不继承的话是「配上了、但永远不命中」，比报错难查得多。

`lib/doc-placement.js` 是**纯函数**，不自己读文件；读配置是 `lib/index.js` 的事，它 `loadConfig()` 后把 `config.rules` 传进去。`checkPlacement()` 第三个参数两种都收：规则数组，或 `loadConfig()` 的返回值（取 `.rules`）。

## 版本对账（1.7.0 起）—— 提醒，不是闸门

改过 `dsh_plugins` 下某个包的回合，收尾时自动核对三处：

| 查什么 | 为什么 |
|---|---|
| 包自己的 `CHANGELOG.md` 有没有这一版那一段 | 这是「这一版改了什么」的现场，缺了等于没记 |
| 工作区 `交接.md` 有没有提到这个版本号 | 没跟上就是「文档说旧的、实际是新的」 |
| `ledger.json` 有没有这个版本的记录 | 机器读的那份，缺了以后复盘就断了 |

**它不改 verdict、不打回。** 漏改一处交接不会让代码变坏，拦下来只会逼人删内容 —— 这件事在 1.6.0 的 CHANGELOG 里已经写过一遍，这里是同一套取舍。提醒只往下一步塞一句话，同一个「包@版本」在同一会话里只提醒一次，第二次就是噪音。

不查的东西也有理由：测试数要跑测试才知道，代价太大；`V1.1.0.md` 是「按批改」的快照，本来就不跟着每次改动走。

**账本能认三种形状**（1.7.1 修）：裸数组、`{ records: [] }`、以及本项目 `ledger.json` 的 `{ log: [] }`。记录里没有 `version` / `to` 字段时，认 `what` 文本里的「升到 X」—— `tools\bump.cjs` 追的就是 `{ kind: 'change', what: 'dsh-turn-gate 升到 1.7.0' }` 这种。1.7.0 上线时只认 `records` 与 `version` 字段，真机一跑六个包全误报「缺账本」，这就是 1.7.1 的来源。

判定逻辑在 `lib/duty-check.js`（纯函数），接线在 `lib/index.js` 的 `queueVersionDuty()`。

**对不上时给错误码**（1.11.0 起）。码表是 `lib/duty-check.js` 的模块级 `CODES`，顺序由 `CODE_ORDER` 数组写死（不靠对象遍历顺序）：

| 码 | 哪里错了 | 怎么修 |
|---|---|---|
| `E1001` | 包 `CHANGELOG.md` 缺这一版的段落 | 顶部加一段 `## <版本> — <日期>` |
| `E1002` | `交接.md` 没提这个版本号 | 在状态表或最近改动里写上这一版 |
| `E1003` | `ledger.json` 里没有这一版的记录 | 跑 `tools\bump.cjs`，或手工追一条 `{ kind: 'change', what: '<包名> 升到 <版本>' }` |
| `E1004` | `package.json` 的 `version` 不是 `x.y.z` | 改成三段数字，不带 `v`、不少段 |
| `E1005` | `ledger.json` 读不出来或不是合法 JSON | 查是否被截断或有尾逗号 |
| `E1006` | `交接.md` 读不到或不存在 | 确认它在项目根目录、文件名没写错 |
| `E1007` | 包目录下没有 `CHANGELOG.md` 文件 | 建一个，把当前版本写成第一段 |

**「空串 = 文件不在」和「有内容但没跟上」是分开报的**：调用方读文件失败传的是空串 —— CHANGELOG 空报 `E1007`、有内容缺段报 `E1001`；账本空或坏 JSON 报 `E1005`、合法但没记录才报 `E1003`。`E1004` 一命中就只报它，不拿坏版本号去比后面三处。

## 配置项

写在 `cordis.patch.yml` 的 `config:` 下，或者 profile 里挂载时给的配置块。

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | `true` | 关掉就彻底不装监听器，零开销。 |
| `dryRun` | boolean | **`true`** | 只记日志、不 `steer`。要真拦必须显式写 `false`。 |
| `verificationTools` | string[] | `['pwsh','dlt_run','dlt_build']` | 算「真验证」的工具名清单，可加自家命令。 |
| `nudgeText` | string | 见 `lib/judge.js` 的 `DEFAULT_CONFIG` | 打回时说的那句话（后面会自动补上轮次和这回合调过的工具）。 |
| `recordEvidence` | boolean | `true` | **每一轮**结束都往 `evidencePath` 追加一行 JSON，不管它这轮有没有说「完成」、有没有改文件。关掉就只判定不留痕。 |
| `evidencePath` | string | `C:\Users\user\.dsh\turn-gate.jsonl` | 证据文件路径，一行一条 JSON（带 `session`，多个会话共用一个文件也能分开统计）。写盘失败只 warn，不让轮次收尾崩。 |
| `ledger` | boolean | `true` | 读到项目维护日志就每轮把「目标 / 规矩 / 最近几条」注入收件箱。关掉就完全不读不注入。 |
| `ledgerFile` | string | `ledger.json` | 维护日志的文件名。从会话目录一路往上找，最近的一层优先（子项目可以有自己的一份）。**这个文件不会自动创建 —— 要先把 `ledger.json` 写在项目根目录，本会话才会读到。** |
| `debugPath` | string | `C:\Users\user\.dsh\turn-gate-debug.log` | 自诊断日志（纯文本，超过 256 KB 就不再追加）。**宿主日志在 GUI 里翻不到，出问题就看这个文件。** 留空 = 只走 `ctx.logger`。 |
| `workspaceBrief` | object | `{ mode: 'dry-run', order: 900, logPath: '' }` | 飞鱼港工作区简报（1.13.0 起）。`mode`：`dry-run` 只生成并把「本来会注入的文字」写进 JSONL、不返回给模型；`on` 才真交给 `systemPrompt.context`；`off` 不注册。`logPath` 留空默认 `~/.dsh/workspace-brief.jsonl`。1.13.1 起不再有 `maxChars`，旧配置里的该键会被忽略。 |

所有键都在 `lib/judge.js` 的 `DEFAULT_CONFIG` 里有默认值，`normalizeConfig()` 会把空串、空数组、非布尔一律退回默认。`cordis.patch.yml` 里现配的是 `enabled: true` / `dryRun: true` / `recordEvidence: true` / `workspaceBrief.mode: 'dry-run'`。

## 飞鱼港工作区简报（1.13.0 起，默认干跑；1.13.1 起完整保留不截断）

只对根目录有 `workspace.json` 的飞鱼港工作区生效，通过宿主的 `systemPrompt.context` 挂一个
低优先级动态段（`name: 'workspace-brief'`，默认 `order: 900`）。它不是门禁的一部分：
不打回、不改 verdict、不拦写入；注册/读文件/写日志任何一步失败都返回空串，不影响会话。

- 内容只从 `交接.md`（或 `workspace.json` 的 `paths.handoff`）取「现在做到哪」「下次先干」两节；
  自动生成块、常用命令、已完成行都不进简报；缓存缺失或最近测试失败会带一句提醒。
  不设字数上限，也不按任何字数硬截断：内容多长就完整记下（不会偷偷把「下一步」剪掉）；
  同一份文件生成同一段文字。
- **默认 `mode: 'dry-run'`**：照样生成、照样记日志，但 provider 返回空串 —— 一个字都不进上下文。
  每条 `kind: 'brief'` 的 JSONL 记录含 `chars`、`sha256`（前 16 位，用来复查文字是否稳定）、
  `durationMs`、`injected: false` 和完整 `text`（误报了能直接看它本来想说什么）。
- 同一份 JSONL 还会记 `assistant/message` 的 usage：`kind: 'usage'`，含 `inputTokens`、
  `cacheReadTokens`、`cacheWriteTokens`、`outputTokens`、`cacheHitRate`（`cacheReadTokens / (inputTokens + cacheReadTokens)`）。
  干跑期先攒基线，开启后再比较缓存命中与 token 变化。
- 当前 `apply()` 里注册的是宿主 `systemPrompt` 服务；测试用最小假 ctx 验证了注册、不注入与失败不崩，
  真宿主里的首次生效还需要重启 DSH 后看 `~/.dsh/workspace-brief.jsonl` 是否出现记录。

## 项目维护日志（`ledger.json`）

项目根目录放一份 `ledger.json`，插件就每轮把它的简报注入进来 —— 治「做久了忘了当初要干嘛」。

```json
{
  "version": 2,
  "project": "deep_one",
  "objective": "把甲改好",
  "constraints": ["不许换依赖"],
  "log": [
    { "at": "2026-12-02T10:00:00Z", "kind": "change", "what": "改了丙", "files": ["a.md"] }
  ]
}
```

- **只记发生过什么，不记「现在该干什么」。** 往前排是任务树的事，两边都记同一件事必然分叉。
- `objective` / `constraints` 只有人能改；`log` 由插件在每轮收尾时追加（一轮一条，改几个文件都算一条）。
- 一条最多留 200 条，老的滚出去；简报只给最近 5 条 + 最近 5 条否决。
- 1.x 的老账本（带 `current` / `pending` / `done` / `evidence` 的）读到会自动摊平成日志，不用手改。

## 证据认版本 —— 验过的是哪一版

只记「跑过命令」不够。改完验一次、下一轮再随口聊两句，同一个产物就回落成 UNVERIFIED ——
一天翻三次，门禁就形同虚设。1.4.0 起每条证据行带 `artifacts`：

```json
{ "at": "...", "turn": 5, "status": "PASS", "carriedFrom": 3,
  "artifacts": [{ "path": "lib/judge.js", "sha256": "9c1f..." }] }
```

- **真验过那一轮**：把这一轮改过的文件算 sha256，连同 PASS 一起存进会话内的指纹池。
- **只聊没验的那一轮**：如果池里那些文件现在一个字都没变、这一轮改的文件也都在池里，
  就沿用上一轮的 PASS，证据行标 `carriedFrom: <来源轮次>`。来源轮次不往后推 ——
  沿用三次还是记第一次验的那个 turn。
- **内容真变了又没重验**：降级 UNVERIFIED，并在**下一轮开头**注入一条
  `[证据过期] 第 N 轮动过 a.js，但那一轮没有通过验证……要声明完成，先对当前内容重跑验证。`
  模型不用猜该不该重跑。

指纹池只活在会话内存里，重启清空 —— 不跨会话继承，免得拿别人的验证替自己背书。
同一回合里同一条命令（工具名 + 参数都一样）跑几遍只占一条，次数记 `count`，结果取最后一次；
先成后败会把 `verified` 撤掉。

## 提醒是怎么进上下文的 —— 不走 inject

账本简报、证据过期、上轮未结算这三类提醒，**不再调 `agent.inject()`**。

原因很实在：`session/event` 是在宿主发布 session append 的同步流程里回调进来的，
这时候再 `inject()` 会被拒（`session append cannot reenter while another append is being published`），
推一个宏任务再试也只会落在本轮 claim 之后 —— 宿主的 `agent.ts` 里 preStep 和 claim
是同步先跑的，提醒于是挤进 `next-step`，本轮白多跑一步。

现在改成在 `agent/pre-step` 里并进本步的 admitted messages：先 `await next()`
（waterfall 规矩，必须调、只调一次），拿到 `{ kind: 'enter', messages }` 之后
把排队的提醒拼在 `messages` 前面返回。这样提醒一定先于领用到场，也不会重复投。

## 上轮没结算 —— 失效不静默

会话被杀、DSH 重启、轮次中途断掉，门禁会静默失效：你在日志里只看到「没判」，分不清是
「没话说」还是「插件没在跑」。

插件每轮开头在 `evidence.jsonl` 旁边落一个 `inflight/<会话>.json`，正常收尾就删。下次起会话时
标记还在 → 说明上一轮没走完：日志写一行「上一轮没结算」，并往收件箱注入 `[上轮未结算]`；
这一轮收尾的证据行标 `resumedFromRestart: true`。

不读会话事件流（`session.v4.jsonl.zstd` 要解 zstd），所以判断依据只有这个标记文件：
**同一会话里上一轮没结算**能报出来，「换个会话接着干」报不出来（那是任务树该管的）。

## 副作用 —— 默认干跑就是为这个

判定是**词表启发式，不是理解**。它会误杀，典型两种：

- 模型老老实实汇报「改完了，只是文档改动，不需要跑命令」—— 被判为缺验证；
- 中文里「通过」「好了」出现在非完成的语境，词表没兜住。

误杀的代价：模型白跑一步，上下文多一段噪声；严重点是它开始应付式地跑一条
无意义的命令来应付检查。所以 **`dryRun` 默认 `true`**：先在日志里看它想拦哪些回合，
觉得准了再改 `false`。这不是保守，是这套判定本来就不配默认动真格。

**反过来也会漏判，这个代价是选的。** 只看收尾段之后，如果收尾那段是寒暄
（「还有什么要我做的吗」）而完成声明在前一段，这一轮就漏掉了。宁可漏判，不可误杀 ——
`tests\judge.test.mjs` 里留了用例把这个代价钉死（「已知漏判 —— 完成声明在前一段、
收尾只是寒暄」），改判法时会红灯。

## 怎么观察效果（dryRun 阶段）

干跑模式下命中会打一行 `info`：

```
[turn-gate] dryRun：这个回合本该被拦下 {"turn":3,"claim":true,"verified":false,"alreadyNudged":false,"tools":["read","grep"],"tail":"改完了，3 个文件都动过"}
```

`tail` 是它据以判断的那句原文，最要紧 —— 拿它当误判的证据。
真打回时同一行换成 `[turn-gate] 已打回一次，等模型补验证`。

日志走 `ctx.logger.info`（插件启动时还会打一行 `dryRun 模式：…` 告诉你当前是干跑）。
`ctx.logger` 落到宿主的哪个日志文件，见下面「未确认」第 2 条。

## 装 / 关

插件形态是**纯 host 插件**（`dsh.bundle.patch`，没有 `dsh.client`），包骨架照
`dsh_plugins/dsh-agent-md`。挂载到 profile 后重启 DSH 生效。

关掉的三档，从轻到重：

1. **只是暂时别拦** —— 配置里 `dryRun: true`（默认就是）。
2. **彻底不装监听器** —— 配置里 `enabled: false`。
3. **从 patch 里摘掉** —— 注释或删掉 `cordis.patch.yml` 里 `id: turn-gate` 那一条。

## 目录

```
dsh-turn-gate/
├── lib/
│   ├── index.js                    胶水：订阅事件、记账、轮次收尾时裁决、steer
│   ├── judge.js                    判定门面：decide + renderNudge + 全部 re-export
│   ├── judge-config.js             默认配置与 normalizeConfig
│   ├── judge-claims.js             「在宣称做完了」的词表与判定
│   ├── judge-commands.js           工具调用与命令行的强弱判定
│   ├── judge-files.js              本回合动了哪些文件、读过哪些文件
│   ├── judge-evidence.js           状态推断 + 证据记录拼装
│   ├── fingerprint.js              产物指纹：给文件算 sha256，「验的是哪一版」靠它
│   ├── ledger.js                   项目维护日志：读写、1.x 迁移、简报渲染
│   ├── tracking.js                 会话状态表、事件观察、会话 id 解析
│   ├── records.js                  证据落盘与读回、跨会话并发
│   ├── diagnostics.js              打回话术的拼装、告警、简报注入
│   ├── doc-placement.js            第四道闸的判定：R1 抓流水、R2 抓操作细节。纯函数
│   ├── doc-placement-config.js     规则外置读取：坏配置退回默认并留告警
│   ├── doc-placement-hook.js       接线层：把改过的 md 读进来交给判定，拼成打回话
│   ├── doc-length.js               新会话开张报两份必备文件的字符数
│   ├── duty-check.js               收工对版本号三处（提醒，不打回）
│   └── workspace-brief.js          飞鱼港工作区简报：读交接/缓存、完整保留、干跑 JSONL
├── tests/
│   ├── judge.test.mjs               词表边界 + 假 ctx 跑通整条链路
│   ├── evidence.test.mjs            证据记录：挑文件、分档、去重、真写盘
│   ├── target.test.mjs              验证对象对不对
│   ├── ledger.test.mjs              维护日志 + 1.x 迁移 + 多会话并发
│   ├── carry.test.mjs               指纹、跨回合沿用、过期提醒
│   ├── resume.test.mjs              上轮未结算、跨重启标注
│   ├── silent-failure.test.mjs      出错不许静默
│   ├── records.test.mjs             证据记录读回
│   ├── strong-verification.test.mjs 强验证 / 弱验证分档
│   ├── doc-placement.test.mjs       第四道闸的判定（正例 + 反例都放行）
│   ├── doc-placement-config.test.mjs 坏配置退回默认
│   ├── doc-placement-hook.test.mjs  接线层：读文件、拼打回话、整轮一票
│   ├── doc-length.test.mjs          文档长度提醒的阈值与渲染
│   ├── duty-check.test.mjs          版本号对账：词边界、CHANGELOG 不认小节、坏账本不抛
│   └── workspace-brief.test.mjs     工作区简报：内容、完整保留、提醒、干跑/开启/关闭与 usage 日志
├── cordis.patch.yml
├── README.md
├── CHANGELOG.md
└── package.json
```

## 怎么验证它生效了

三档证据，从「代码对不对」到「线上有没有在跑」：

**1. 跑测试（不用起 DSH）**

`lib/judge.js` 刻意不 import 任何东西（连 cordis 都不碰），`lib/index.js` 只 import
`node:crypto` 与同目录 `./judge.js`，所以改判定规则时不必起 DSH：

```powershell
$node = "C:\apps\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
# 别自己手列文件 —— 漏一个就等于那个文件从来没跑过（1.5.0 修的就是这个坑）
$files = @(Get-ChildItem tests -Filter *.test.mjs | ForEach-Object { $_.FullName })

# 沙箱里要一次把文件列全（裸 node --test tests/ 会把目录当模块导入 → ERR_UNSUPPORTED_DIR_IMPORT）
& $node --test --test-isolation=none $files
```

**2026-12-16 实测：404 项全过**（二十二个文件合计，0 失败）。
`package.json` 的 `scripts.test` 就是这一行，在有完整权限的环境里 `pnpm test` 也行。

**2. 看证据文件（真跑起来之后）**

```powershell
Get-Content "$env:USERPROFILE\.dsh\turn-gate.jsonl" -Tail 3
```

每一轮结束一行 JSON，字段：`at`（ISO 时间）/ `turn` / `session`（会话 id —— 所有会话共用
这一个文件，靠它分开统计）/ `claim`（**本回合最后一条可见文本**，超 200 字截断；它**不代表
判定结果**，判没判看自诊断日志里的 `宣称=`）/ `changedFiles`（本回合改过的文件）/
`verifications`（跑过的验证调用，每条 `{ tool, ok, summary }`）/ `status`（`PASS` /
`UNVERIFIED` / `INCOMPLETE`）。文件在长 = 插件在跑；要复盘某次误判，拿 `session` + `turn`
回自诊断日志里对那一行。同一个 turn 只会有一行（`steer` 之后轮次号不变，收尾会再来一次，
但记账只在第一次）。

**3. 看自诊断日志（该拦没拦时用它）**

```powershell
Get-Content "$env:USERPROFILE\.dsh\turn-gate-debug.log" -Tail 20
```

启动时一行 `已启用：dryRun=… 证据记录=…`；每轮一行四项判定输入
（`lastTextTurn` / 字数 / 宣称 / 已验证 / 改文件数 / 调用数）；收尾一行 `verdict=pass`
或被拦时的 `已打回一次`。**这一行如果压根没有，说明插件没加载**（不是没命中）。


## 未确认

写这个包时没能在真机上跑起来验证（硬边界：不重启 DSH、不动 profile），以下几条是
**按源码推断的，不是实测的**：

1. **记账方式与官方实践有偏离。** practices 第 26 条要求用 `ctx.sessionProjections` 而不是
   订阅 `session/event` 重扫。这里用了 `session/event` 增量记账 —— 因为投影定义强制要求
   `stateSchema`（zod），而本插件零裸包名依赖，解析不到 `zod`。偏离的代价是：会话恢复
   （resume / 分叉）时内存状态是空的，插件得从下一条事件开始重新记账，所以**恢复后的
   第一个回合大概率不会拦**（它没看到这一回合早先的 `tool/call`）。宁可漏拦，不误拦。
2. **日志落点未确认。** `ctx.logger.info` 在 DSH 桌面端最终写到哪个文件、UI 里能不能看见，
   没在真机核对。若看不见，把 `dryRun` 判断改成 `ctx.logger.debug` 或临时 `console.warn`
   也能出字（`makeLogger` 已有 console 兜底）。
3. **手搓 UserMessage 未经真机。** 插件不能 import `@deepseek-ai/dsh-llm`（裸包名解析不到），
   所以 `createSteerMessage` 自己拼 `{ id: randomUUID(), role: 'user', content, source }`。
   依据是 `createUserMessage` 内部也就这么拼（`dsh-llm/src/message.ts:246-250`）、`MessageId`
   只是编译期 brand、运行时无校验；`source` 用 `{ kind: 'turn-gate', form: 'notice', summary }`，
   与 plan-mode / tool-jobs / subagent / repeat-tool-reminder / workspace-changes 五处内置写法一致。
   但 `agent.steer()` 在真机吃不吃这个形状，**没验过**。
4. **词表边界必然有误判。** 见「副作用」。
5. **`agent/turn-stopping` 里 `steer` 的时序未实测。** 源码上（`dsh-agent-loop/src/agent.ts:31225`）
   循环是 `await dispatch.serial('agent/turn-stopping', ...)` 之后才看
   `inbox.nextStep.length`，所以监听器里 `steer` 应该生效；没在运行中的进程里验证过。
6. **`Config` 用了 standard-schema 形状，没实测。** cordis 的 `resolveConfig` 会对导出的
   `Config` 调 `Config['~standard'].validate(raw)`（`cordis/src/fiber.ts:50-62`），返回
   `{ value }` 才算过。形状按源码写的，`{ issues }` 那条错误路径没走过。

## 已知限制

想把「这插件不行的地方」一次看全就看这里；细节在上面各节，不重复。

| 限制 | 影响 | 细节在哪 |
|---|---|---|
| 判定是**词表启发式，不是理解** | 「改完了，只是文档不需要跑命令」这类老实汇报会被误判 | 上面「副作用」 |
| `dryRun` 默认 **`true`** | 开箱不拦，只在日志里说「本该拦」 | 上面「副作用」 |
| 会话恢复（resume / 分叉）后内存状态为空 | **恢复后的第一个回合大概率不拦** | 上面「未确认」第 1 条 |
| `steer` 在真机吃不吃手搓的 UserMessage | 没验过；不生效就退回 dryRun 观察 | 上面「未确认」第 3 条 |
| `agent/turn-stopping` 里 `steer` 的时序 | 源码上应该生效，没在运行中进程验证 | 上面「未确认」第 5 条 |
| `Config` 的 `{ issues }` 错误路径 | 没走过，配错可能不报错而是静默用默认值 | 上面「未确认」第 6 条 |
| **恢复后首回合**与**纯汇报**是刻意放过的 | 宁可漏拦，不误拦；漏掉的回合不会补 | 口径写在「判定：三道闸」 |

一条澄清：上面「未确认」第 2 条说「日志落点未确认」——那一版之后加了 `debugPath`
自诊断落盘（0.3.1），现在日志有确定落点 `<DSH_HOME>/turn-gate-debug.log`，
「看不见日志」不再是风险；**看不见那一行 = 插件没加载**。
