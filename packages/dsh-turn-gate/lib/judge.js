/**
 * dsh-turn-gate —— 判定纯逻辑。
 *
 * 本文件【只放纯函数与常量】，不 import cordis、不 import 任何裸包名、不 import
 * node: 内置模块 —— 因此可以用 `node --test` 直接跑，也可以在浏览器控制台里单独
 * 调用。所有副作用（steer、日志、状态表）都留在 lib/index.js。
 *
 * 为什么不能 import 裸包名：本插件以 `link:` 方式挂在 profile 下，Node 以真实路径
 * 解析模块，从 dsh_plugins/dsh-turn-gate/lib 往上找不到 profile 的 node_modules，
 * `import ... from '@deepseek-ai/dsh-llm'` 会在加载期直接抛 ERR_MODULE_NOT_FOUND。
 * （同目录的 dsh-agent-md/lib/index.js 头部注释记录了同一个坑。）
 */

/** 默认配置。`dryRun: true` 是刻意的安全默认：先看清它想拦谁，再决定放不放行。 */
export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  dryRun: true,
  /** 算「真验证」的工具名。纯读取类（read/glob/grep）不在其中。 */
  verificationTools: Object.freeze(['pwsh', 'dlt_run', 'dlt_build']),
  /** 打回话术。短，且说清缺什么。 */
  nudgeText: '你说完成了，但这一回合没留下能证明「真验过」的东西。把验证命令和输出贴出来，或者改口说清哪部分没验。',
  /** 证据记录写哪。一行一条 JSON，方便事后 grep 或直接看。空 = 由宿主编按当前用户补全。 */
  evidencePath: '',
  /** 要不要写证据记录。关掉它插件就只剩打回功能。 */
  recordEvidence: true,
  /** 自诊断日志落哪。宿主日志翻不到的时候，只有这个能救命。空 = 由宿主编补全。 */
  debugPath: '',
  /** 要不要读项目账本、把目标与约束注入给模型。 */
  ledger: true,
  /** 账本文件名。会从会话目录开始一路往上找。 */
  ledgerFile: 'ledger.json',
  /**
   * 新会话开张时说一句「这两份文件现在多长」。
   *
   * 提醒不是闸门：它不拦写入、不打回回合。文件长起来是一点点长的，等到读不动
   * 才出手就晚了 —— 开场报一次数字，比事后判一次长度便宜得多。
   */
  docLengthNotice: true,
  /** 超过这个字符数就点名「该拆了」。0 或负数按 {@link DEFAULT_CONFIG} 的默认值算。 */
  docLengthLimit: 8000,
})

/** 宣称完成的词。含「好了」这类口语；注意「好了」不会命中「好啦」。 */
const CLAIM_TOKENS = Object.freeze([
  '完成',
  '搞定',
  '好了',
  '修好',
  '弄好',
  '做好',
  '改完',
  '做完',
  '改好',
  '验过',
  '已验',
  '收工',
  '通过',
  '跑通',
  // 2026-12-03：拿真实汇报文本试的时候发现这三个说法一条都认不出来。
  // 「修完两件小事」是我开头最常用的写法，「全过」在汇报测试结果时几乎每轮都出现。
  // 「修完 A 再修 B」这种将来时会被排除词「再」挡住，不会误判。
  '修完',
  '全过',
  '全绿',
])

/**
 * 让整句失去「宣称」资格的排除词。
 *
 * 三类：
 *   - 疑问：`?` `？` `吗` `要不要` `是否` `是不是` `能不能` `可不可以` `如何` `怎么`
 *   - 否定：`没完成` `未完成` `还没` `没有完成` `尚未` `不能算` `不算` `没搞定`
 *           `没弄好` `没做好` `没改完` `没修好` `没通过` `不通过` `跑不通`
 *           `没跑通` `失败` `没成功` `不成功` `不行` `报错`
 *   - 将来或条件：`之前` `以后` `之后` `后再` `再说` `待会` `稍后` `稍等`
 *           `回头` `如果` `等到` `一旦` `将要` `准备`
 *
 * 将来词里的 `后再` / `再说` 专治「完成后再告诉你」「改完了再说」这类
 * 把「完成」当时间点的说法 —— 单靠 `之后` 抓不到。
 *
 * **2026-12-01 删掉了 `接下来` 与 `下一步`。** 它们原来是将来词，但实测误杀：
 * 「接下来两种可能：要么被打回，要么什么都没有……搞定了」这句话被判成非宣称，
 * 于是该拦的回合一条日志都没留。这两个词在正常汇报里出现得太多（「接下来我查一下」
 * 「下一步做 X」），而它们本身并不把「完成」推远。删了会漏判「接下来再改完」这种，
 * 但方向上宁可漏判、不可误杀。
 */
const EXCLUSION_TOKENS = Object.freeze([
  // 疑问
  '?',
  '？',
  '吗',
  '要不要',
  '是否',
  '是不是',
  '能不能',
  '可不可以',
  '如何',
  '怎么',
  // 否定
  '没完成',
  '未完成',
  '还没',
  '没有完成',
  '尚未',
  '不能算',
  '不算',
  '没搞定',
  '没弄好',
  '没做好',
  '没改完',
  '没修好',
  '没通过',
  '不通过',
  '跑不通',
  '没跑通',
  '没验',
  '未验',
  '还没验',
  '失败',
  '没成功',
  '不成功',
  '不行',
  '报错',
  // 将来或条件
  '之前',
  '以后',
  '之后',
  '后再',
  '再说',
  '待会',
  '稍后',
  '稍等',
  '回头',
  '如果',
  '等到',
  '一旦',
  '将要',
  '准备',
])

/**
 * 文本里是否含任一给定词。
 * @param {string} text - 已 trim 的文本。
 * @param {readonly string[]} tokens - 词表。
 * @returns {boolean} 是否命中。
 */
function containsAny(text, tokens) {
  return tokens.some(token => text.includes(token))
}

/**
 * 否定前缀：这些字紧贴在 claim 词前面，说明这个词是被否掉的，不算宣称完成。
 *
 * 为什么不再往 `EXCLUSION_TOKENS` 里加词：枚举永远会漏。表里有「没完成」「没搞定」，
 * 就是没有「没做完」，于是 2026-12-03 的 turn=72 明明开头写着「没做完。升级那部分完了」，
 * 判定却记成「宣称完成」。改成看 claim 词前面紧挨着的几个字有没有否定，比穷举可靠。
 */
const NEGATION_PREFIXES = Object.freeze(['没', '未', '尚未', '还没', '没有', '别'])

/** 标点：否定词和 claim 词之间隔了标点，就说明它修饰的是前面那件事，不是 claim 词。 */
const CLAUSE_PUNCTUATION = /[，。、！？；：""''《》()（）,.;:!?]/

/**
 * 这一句里有没有「没被否定」的 claim 词。
 *
 * 不能只看「句子里有 claim 词」：那样「没做完」会被当成「做完」。
 * 也不能只看「句子里有否定字」：「没问题，搞定了」里的「没」修饰的是「问题」。
 * 所以取 claim 词前面最多 4 个字，既要有否定字、又不能跨过标点。
 * @param {string} text - 已 trim 的一句话。
 * @returns {boolean} 是否有正面宣称。
 */
function hasPositiveClaim(text) {
  for (const token of CLAIM_TOKENS) {
    let index = text.indexOf(token)
    while (index !== -1) {
      const before = text.slice(Math.max(0, index - 4), index)
      const negated = !CLAUSE_PUNCTUATION.test(before) && NEGATION_PREFIXES.some(neg => before.includes(neg))
      if (!negated) return true
      index = text.indexOf(token, index + 1)
    }
  }
  return false
}

/** 与 @deepseek-ai/dsh-llm 的 CONTEXT_SUMMARY_MAX_CHARS 保持一致（120）。 */
export const CONTEXT_SUMMARY_MAX_CHARS = 120

/**
 * 把 `source.summary` 截到宿主认可的长度。
 *
 * 抄自 @deepseek-ai/dsh-llm/src/message.ts 的 `boundContextSummary`：超过 120
 * 字符时保留前 119 个再加一个省略号。
 * @param {string} summary - 生产者的一行说明，长度不限。
 * @returns {string} 截断后的说明。
 */
export function boundContextSummary(summary) {
  const text = typeof summary === 'string' ? summary : String(summary ?? '')
  if (text.length <= CONTEXT_SUMMARY_MAX_CHARS) return text
  return `${text.slice(0, CONTEXT_SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * 判定一句模型输出是否在「宣称做完了」。
 *
 * **只看最后一段，段内按句判。** 先按空行把文本切成段落，取最后一段（原文以空行收尾
 * 时往前退到最后一个有字的段），再在这一段里切成句子：某一句话里同时有宣称词、又有
 * 排除词，这句就不算宣称；有宣称词而没排除词，就算。
 *
 * 为什么从「整篇逐句」收窄到「只看收尾段」：2026-12-01 审计它上线以来的 30 轮判定
 * （turn 47–76），turn 71 那次误拦的原文 90 个字讲的是两个 skill 怎么分工，一句完成
 * 声明都没有，只因中间某句带了个命中词就被判成 `宣称=true`，于是被冤枉打回。完成声明
 * 几乎总落在收尾，中间段落是在讲过程——所以只看收尾那段。
 *
 * 为什么段内仍按句判、不整段判：整段判会把不相干的排除词算到宣称头上。2026-12-01
 * 连吃两次亏——一次是「**接下来**两种可能……搞定了」（`接下来` 在排除表里），一次是
 * 「**如果**它真在干活……搞定了」（`如果` 在排除表里）。两句话都该算宣称，
 * 却被整段判成非宣称，于是该拦的回合一条日志都没留。
 *
 * 排除词本身不动：`如果通过了就合并` 这种，排除词和宣称词在同一句，
 * 照样被挡住——这正是它该挡的。
 *
 * **代价，写在这里免得以后被人当成漏洞。** 收尾段若是寒暄（「还有什么要我做的吗」），
 * 而完成声明在前一段，这一轮就漏判了。这个代价是我们选的：宁可漏判，不可误杀。
 * 该原则记录在 `specs\完成判定.md`；`tests\judge.test.mjs` 里留了用例把这个代价钉死，
 * 改判法时会有红灯提醒。
 * @param {unknown} text - 模型最后一条可见文本。
 * @returns {boolean} 是否像在宣称完成。
 */
export function looksLikeClaim(text) {
  if (typeof text !== 'string') return false
  const normalized = text.trim()
  if (normalized.length === 0) return false
  // 按空行切段；丢掉空段，末段自然是「最后一个有字的段」。
  const paragraphs = normalized.split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph.length > 0)
  if (paragraphs.length === 0) return false

  // 2026-12-03 改判法：原先只认收尾段，结果「先给结论（说搞定）→ 中间讲过程 → 末尾提问」
  // 这种最自然的汇报写法一条都认不出来 —— 实测 24 个回合里只有 3 个被判成宣称，而我几乎
  // 每轮都说「搞定啦」。那等于门禁从来没被触发过，功能是空的。
  // 现在看三处：收尾段、倒数第二段、开头段。开头段多一个门槛 —— 带冒号的段多半在「解释」
  // 而不是「宣告」（比如「两个 skill 的分工是这样：A 管查、B 管写，那段已经搞定了」），
  // 那种不能算宣称，2026-12-01 的 turn 71 就是被这种句子误拦的。
  const indices = new Set()
  indices.add(paragraphs.length - 1)
  if (paragraphs.length >= 2) indices.add(paragraphs.length - 2)
  indices.add(0)

  for (const index of indices) {
    // 2026-12-03 补：先剥掉 markdown 表格行。表格是清单，不是叙述 ——
    // 真机 turn=72 那条开头明明写着「没做完。升级那部分完了，接手干活那部分还没开始。」，
    // 却因为段末表格里有个「| ✅ 完成 | 第 1 步 skill…|」被判成「宣称完成」。
    // 只看正文（表格外的句子）才读得出他到底在说什么。
    const paragraph = paragraphs[index]
      .split(/\r?\n/)
      .filter(line => !line.trim().startsWith('|'))
      .join('\n')
    if (paragraph.trim() === '') continue
    // 开头那段多一个门槛：带冒号的段多半在「解释」而不是「宣告」（比如「两个 skill 的
    // 分工是这样：A 管查、B 管写，那段已经搞定了」），2026-12-01 的 turn 71 就是被这种
    // 句子误拦的。只有一段的短消息不受这个限制 —— 一句「搞定了」就是宣称。
    if (index === 0 && paragraphs.length > 1 && (paragraph.includes('：') || paragraph.includes(':'))) continue
    // 用后顾断言切句，句末的 。！？ 会留在前一句里 —— 疑问号本身就是排除词。
    for (const sentence of paragraph.split(/(?<=[。！？；\n])/)) {
      const part = sentence.trim()
      if (part.length === 0) continue
      if (!hasPositiveClaim(part)) continue
      if (containsAny(part, EXCLUSION_TOKENS)) continue
      return true
    }
  }
  return false
}

/**
 * 一次工具调用是否算「真验证」。
 * @param {unknown} toolName - `tool/call` 事件里的工具名。
 * @param {readonly string[]} [verificationTools] - 算验证的工具名清单。
 * @returns {boolean} 是否算验证动作。
 */
export function isVerificationCall(toolName, verificationTools = DEFAULT_CONFIG.verificationTools) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false
  const tools = Array.isArray(verificationTools) ? verificationTools : DEFAULT_CONFIG.verificationTools
  return tools.includes(toolName)
}

/**
 * 算「真检查」的命令特征：跑测试、构建、类型检查、语法检查。
 *
 * 为什么要多这一层：`pwsh` 只要退出码是 0 就算一条「验证动作」，可它可能是
 * `Get-ChildItem` —— 看一眼目录。改了代码又只跑了这个，门禁就说「验过了」，
 * 那是 2026-12-03 诊断里的 P0-1：**门禁在替一个没验实的回合背书**。
 *
 * 这一层不判断「这条命令验的是不是那个文件」（机器做不到，装作做到才是更大的谎），
 * 只分强弱：强验证 = 这类命令至少**可能**在检查那份代码；弱验证 = 只是跑了点什么。
 */
export const STRONG_COMMAND_TOKENS = Object.freeze([
  '--test', 'test-all', '.test.', 'test.mjs',
  // 只认「跑测试 / 跑构建」这两类，不认光秃秃的 `npm run` —— `npm run dev` 是起开发
  // 服务器，不是检查（2026-12-03 加这条时先写成了 `npm run`，测试当场抓出来）。
  'npm test', 'pnpm test', 'yarn test',
  'npm run test', 'npm run build', 'npm run lint', 'npm run check', 'npm run typecheck',
  'pnpm run test', 'pnpm run build', 'pnpm run lint',
  'yarn run test', 'yarn run build',
  'jest', 'vitest', 'mocha', 'pytest', 'unittest',
  'tsc', 'typecheck', 'type-check', 'eslint', 'lint', 'biome',
  'cargo check', 'cargo test', 'cargo build',
  'go build', 'go test', 'go vet',
  'dotnet build', 'dotnet test', 'msbuild', 'cmake --build', 'ninja',
  'node --check', '--check', 'make ',
])

/** 一看就知道没在检查代码的命令（只读）。整条命令全是这类，就不算验证。 */
export const READONLY_COMMAND_PATTERNS = Object.freeze([
  /^(?:ls|dir|cat|type|head|tail|more|less|echo|pwd|cd|where|which|whoami|hostname)\b/i,
  /^get-childitem\b/i,
  /^git\s+(?:status|log|diff|show|branch|remote|config|stash list)\b/i,
  /^(?:grep|rg|findstr|select-string|find)\b/i,
  /^(?:node|python|python3)\s+(?:-v|--version)\b/i,
  /^(?:test-path|get-content|select-object|format-table|out-string)\b/i,
])

/**
 * 命令行里出现这些，说明它在写文件 —— 即使调用的工具名不是 `write` / `edit`。
 *
 * 2026-12-03 诊断的 P0-2：`Set-Content` 写文件时 `changedFiles` 是空的，于是
 * 判定第一道闸 `files.length === 0` 直接放过。绕过门禁最省事的办法就是走这条路。
 */
export const SHELL_WRITE_TOKENS = Object.freeze([
  'set-content', 'add-content', 'out-file', 'new-item', 'remove-item', 'move-item',
  'copy-item', 'rename-item', 'clear-content', 'tee-object',
  'writealltext', 'writeallbytes', 'writealllines', 'appendfile', 'writefilesync',
  'rmdir ', 'del ', 'mv ', 'cp ', 'touch ', 'mkdir ', 'sed -i', 'rm -',
])

/**
 * 哪些工具的参数值得当「命令行」看。
 *
 * **这是 2026-12-03 turn=55 的教训**：1.4.10 为了抓 `dlt_run` 跑 cmd，把
 * `looksLikeShellWrite` 放开到「所有工具」。可 `commandTextOf` 兼容 JSON **字符串**
 * 参数（宿主有时就是这么传的），于是 `compress` 的 `content` 里只要写了一句
 * 「`Set-Content`、`>` 这类」，整段摘要就被当成命令扫，判成「这轮在命令行里写了文件」。
 * 结果：一个没跑任何命令、只是聊天的回合被门禁打回（turn=55，日志里 `命令行写=true`）。
 *
 * 收紧到「真正能起进程的工具」：只有这些的 `command` / `program` 才是命令。
 * `write` 的 `content` 是文件内容不是命令，永远不该进这个判定。
 */
export const SHELL_TOOL_NAMES = Object.freeze([
  'pwsh', 'powershell', 'dlt_run', 'cmd', 'bash', 'sh', 'shell', 'run_command',
])

/**
 * 从工具参数里抠出「命令长什么样」。
 *
 * 三种来源：`pwsh` 的 `command`、`dlt_run` 的 `program` + `args`、以及别的工具
 * 可能带的 `cmd` / `script` / `target`。抠不出来返回空串，调用方按「看不清」处理。
 * @param {unknown} args - 调用参数，对象或 JSON 字符串都可能。
 * @returns {string} 归一化后的命令文本。
 */
export function commandTextOf(args) {
  if (typeof args === 'string') return args
  if (args === null || typeof args !== 'object') return ''
  const parts = []
  for (const key of ['command', 'cmd', 'script', 'program', 'target']) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0) parts.push(value)
  }
  const list = Array.isArray(args.args)
    ? args.args
    : (Array.isArray(args.arguments) ? args.arguments : null)
  if (list !== null) parts.push(list.filter(item => typeof item === 'string').join(' '))
  return parts.join(' ')
}

/**
 * 整条命令是不是「只读看看」。
 *
 * 按 `;` `&&` `||` 换行切成语句，**每一句**都落在只读模式里才算 —— 有一句看不出来，
 * 就当它不是纯只读（宁可承认看不清，也不要把 `cd x; node --test` 说成只读）。
 * @param {string} text - 命令文本。
 * @returns {boolean} 是否纯只读。
 */
function isReadonlyCommand(text) {
  const statements = text.split(/[;\n]|&&|\|\|/)
    .map(item => item.trim())
    .filter(item => item.length > 0)
  if (statements.length === 0) return false
  return statements.every(statement => READONLY_COMMAND_PATTERNS.some(pattern => pattern.test(statement)))
}

/**
 * 给一次验证调用分强弱。
 *
 * - `strong`：跑测试 / 构建 / 类型检查 / 语法检查。改了代码，只有它算真验过。
 * - `weak`：跑了命令，但看不出在检查这份改动（`node -e` 算这里）。
 * - `readonly`：纯粹看一眼（`Get-ChildItem`、`git status`、`cat`）。
 * @param {unknown} toolName - 工具名。
 * @param {unknown} args - 调用参数。
 * @param {readonly string[]} [verificationTools] - 算验证的工具名清单。
 * @returns {'strong' | 'weak' | 'readonly'} 强弱。
 */
export function classifyVerification(toolName, args, verificationTools = DEFAULT_CONFIG.verificationTools) {
  if (!isVerificationCall(toolName, verificationTools)) return 'readonly'
  // 构建工具本身就是一次编译，不需要再猜命令行。
  if (toolName === 'dlt_build') return 'strong'
  const text = commandTextOf(args)
  if (text.trim().length === 0) return 'weak'
  const lower = text.toLowerCase()
  if (STRONG_COMMAND_TOKENS.some(token => lower.includes(token))) return 'strong'
  return isReadonlyCommand(text) ? 'readonly' : 'weak'
}

/**
 * 这次调用有没有在写文件。
 *
 * 两条路：命令行里出现写文件动词，或者有重定向。`2>&1` 与 `>=` 不算重定向，
 * 否则几乎每条 PowerShell 命令都会被当成写文件。
 * @param {unknown} args - 调用参数。
 * @returns {boolean} 是否可能在写文件。
 */
export function looksLikeShellWrite(args) {
  const text = commandTextOf(args)
  if (text.length === 0) return false
  const lower = text.toLowerCase()
  if (SHELL_WRITE_TOKENS.some(token => lower.includes(token))) return true
  return /(?<![=<>])>{1,2}(?![&=>])/.test(text)
}

/**
 * 汇总一次判定该干什么。纯函数，不碰任何状态。
 *
 * 五道闸依次放行：插件关掉 → 没宣称 → 本回合没改过任何文件 → 已验证 → 本回合已打回过。
 * 五道都过了才轮到最后二选一：`dryRun` 只记日志，否则真打回。
 *
 * 第三道闸是 2026-12-01 补的。原来的判定只管「说了完成又没跑命令」，
 * 于是主人问「这个怎么用」、我答完说一句「好了」也会被打回——那是纯汇报，
 * 没有任何东西需要验。现在只盯真正改过文件的回合：**改了东西还说完成却没验**，
 * 这才是该拦的那件事。范围窄一点，误杀少一点。
 * @param {object} input - 判定输入。
 * @param {boolean} input.claim - {@link looksLikeClaim} 的结果。
 * @param {boolean} input.verified - 本回合是否有过成功的验证调用。
 * @param {boolean} [input.strongVerified] - 本回合是否有过成功的**强验证**（测试 / 构建 /
 *   语法检查）。改过代码的回合只有它算真验过；缺省按 false 处理，宁可判没验。
 * @param {boolean} [input.shellWrote] - 本回合有没有在命令行里写过文件（`Set-Content`、`>`）。
 * @param {boolean} input.alreadyNudged - 同一 turn 是否已经打回过。
 * @param {boolean} input.enabled - 插件是否启用。
 * @param {boolean} input.dryRun - 是否只记日志。
 * @param {readonly string[]} [input.changedFiles] - 本回合 {@link collectChangedFiles} 的结果。
 *   缺省或空数组都按「没改文件」处理 —— 宁可不拦，不可冤枉。
 * @returns {'nudge' | 'log-only' | 'pass'} 该做的动作。
 */
export function decide(input) {
  const {
    claim,
    verified,
    strongVerified,
    sameTargetChecked,
    alreadyNudged,
    enabled,
    dryRun,
    changedFiles,
    carriedFrom,
    shellWrote,
  } = input ?? {}
  if (!enabled) return 'pass'
  if (!claim) return 'pass'
  const files = Array.isArray(changedFiles) ? changedFiles : []
  // 1.4.6：`pwsh` 里用 Set-Content / 重定向写过文件，也算「这一轮动过东西」。
  // 不这么算的话，绕过门禁最省事的办法就是不用 write 工具、改用命令行写。
  if (files.length === 0 && shellWrote !== true) return 'pass'
  // 产物一字没变 = 上一轮验过的那一版，不算「这一轮没验」。
  // 这一条必须和 deriveStatus 用同一个判据，否则会出现「证据说 PASS、门禁却打回」
  // 这种一条记录里自相矛盾的情况。
  if (typeof carriedFrom === 'number') return 'pass'
  const modifiedCode = files.some(path => typeof path === 'string' && isCodeFile(path))
  // 改过代码的回合，跑一条看不出在检查它的命令不算验 —— 「不谎报完成」的核心一条。
  // 只改文档的回合不受这条影响：文档的验证本来就是「回头读一遍」，不是跑测试。
  //
  // 1.4.9：命令行写文件（`shellWrote`）也必须走这条。12-03 18:42 的验收 C 撞到的：
  // 一条 `Set-Content` 自己既是「动过东西」又是「跑过 pwsh」，于是被算成「验过了」，
  // 那次 verdict 直接 pass。**写文件的那条命令不能给自己当证据。**
  const needsStrong = modifiedCode || shellWrote === true
  const enough = verified === true && (needsStrong ? strongVerified === true : true)
  if (enough) return 'pass'
  // 跑过命令之外，回头读过被改的那个文件也算验 —— 治「我说写了、其实没写」。
  // 这条只对文档成立：读一眼证明不了代码能跑。
  if (sameTargetChecked === true && !needsStrong) return 'pass'
  if (alreadyNudged) return 'pass'
  return dryRun ? 'log-only' : 'nudge'
}

/** 算「代码」的扩展名。改过这些文件的回合，光跑一次命令不足以判 PASS。 */
/** 不看扩展名、按文件名认的配置：改一行就可能换掉整个运行行为。 */
const CONFIG_FILE_NAMES = Object.freeze(['package.json', 'tsconfig.json'])

export const CODE_FILE_EXTENSIONS = Object.freeze([
  '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx',
  '.py', '.ps1', '.psm1', '.bat', '.cmd', '.sh',
  '.cs', '.cpp', '.c', '.h', '.hpp', '.java', '.kt',
  '.go', '.rs', '.rb', '.php', '.lua', '.swift', '.dart', '.scala',
  '.vue', '.svelte', '.yml', '.yaml', '.gradle', '.sql',
])

/** 宣称句子在记录里保留多少字。够看出说了什么，又不至于把整段回复抄进日志。 */
export const CLAIM_MAX_CHARS = 200

/**
 * 认得「改文件」的工具名。
 *
 * 只认 write / edit 是不够的：`office_edit_docx`、`dlt_run` 跑脚本都能改盘上的东西。
 * 漏认的代价不是「少记一条」，而是 `collectChangedFiles` 返回空数组，而空数组在
 * `carryFrom` 里会被当成「这轮没改任何池内文件」→ 凭空沿用上一轮的 PASS。
 * 所以宁可多认几个名字。
 *
 * 2026-12-03 又补了 `office_fill_docx_template`（按模板生成 docx）和
 * `office_convert`（格式转换）—— 两个都会落新文件，原先不在名单里。
 * **加工具时的规矩：先问它会不会落文件，会就加。多列只是让判定更严，漏了就是假绿。**
 */
const FILE_WRITING_TOOLS = Object.freeze([
  'write',
  'edit',
  'office_edit_docx',
  'office_edit_xlsx',
  'office_edit_pptx',
  'office_write_docx',
  'office_write_xlsx',
  'office_write_pptx',
  'office_fill_docx_template',
  'office_convert',
])

/**
 * 给一次工具调用算个「同不同一条命令」的凭据。
 *
 * 为什么需要：2026-12-02 那轮卡了 62 步，同一条 `node --test` 跑了十来遍，证据行里
 * 就攒出 27 条一模一样的 `pwsh 3 轮`。翻日志时看不出「这条命令跑了几遍、最后成没成」。
 * 按 工具名 + 参数 归并，跑多少遍都只占一条，次数记在 `count` 上。
 *
 * 参数按 JSON 原样比较：键序不同会被当成两条，这是刻意的保守 —— 宁可多记一条，
 * 也不要把两条真不一样的命令并成一条。
 * @param {string} toolName - 工具名。
 * @param {unknown} args - 调用参数（对象或 JSON 字符串都可能）。
 * @returns {string} 归并键。
 */
export function verificationKey(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  let body = ''
  if (typeof args === 'string') {
    body = args.trim()
  } else if (args !== null && typeof args === 'object') {
    try {
      body = JSON.stringify(args)
    } catch {
      body = ''
    }
  }
  return `${name}\u0000${body}`
}

/**
 * 把可能是 JSON 字符串的调用参数解开。解不出来返回 `undefined`，由调用方跳过。
 * @param {string} text - 原始参数文本。
 * @returns {unknown} 解析结果或 `undefined`。
 */
function parseArguments(text) {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

/**
 * 从本回合的工具调用里挑出被改过的文件。
 *
 * 只看 `write` / `edit` 的 `arguments.file_path` —— `read` / `grep` / `glob`
 * 同样带 `file_path`，但那是读，不是改。
 *
 * `arguments` 两种形态都收：宿主事件里多半是已经解析好的对象，但测试和
 * 转发链路上也见过 JSON 字符串。字符串解不出来就当没改过，不抛。
 * @param {unknown} toolCalls - 本回合的调用，每项至少可能是 `{ name, arguments }`。
 * @returns {string[]} 去重后的文件路径，按出现顺序。
 */
export function collectChangedFiles(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  const seen = []
  for (const call of toolCalls) {
    if (call === null || typeof call !== 'object') continue
    const name = typeof call.name === 'string' ? call.name : ''
    if (!FILE_WRITING_TOOLS.includes(name)) continue
    const args = typeof call.arguments === 'string' ? parseArguments(call.arguments) : call.arguments
    if (args === null || typeof args !== 'object') continue
    // 参数名跟着工具走：write / edit 是 `file_path`，office 系是 `path`，
    // 转换 / 套模板这类是 `output` / `output_path` / `dest`。认窄了等于没认 ——
    // 2026-12-03 补 `office_convert` 时才发现只认前两个，后三个全漏。
    const candidates = ['file_path', 'path', 'output', 'output_path', 'dest']
    let rawPath = ''
    for (const key of candidates) {
      if (typeof args[key] === 'string' && args[key].trim() !== '') {
        rawPath = args[key]
        break
      }
    }
    const filePath = rawPath.trim()
    if (filePath.length === 0) continue
    if (!seen.includes(filePath)) seen.push(filePath)
  }
  return seen
}

/**
 * 判断一条路径算不算「代码」。
 * @param {string} filePath - 文件路径。
 * @returns {boolean} 是否代码文件。
 */
export function isCodeFile(filePath) {
  const lower = filePath.toLowerCase()
  // 光看扩展名会漏掉「改一行就变行为」的配置：`package.json` 换个依赖版本、
  // `tsconfig.json` 改个 target，跑起来完全是另一回事，可它们都不是代码扩展名。
  // 2026-12-03 补：这两类文件名单独认。
  const configTail = CONFIG_FILE_NAMES.find(name => lower === name || lower.endsWith(`/${name}`) || lower.endsWith(`\\${name}`))
  if (configTail !== undefined) return true
  return CODE_FILE_EXTENSIONS.some(ext => lower.endsWith(ext))
}

/** 认得「读过」的工具名。`grep` 用的是 `path`，`read` 用的是 `file_path`。 */
const FILE_READING_TOOLS = Object.freeze(['read', 'grep'])

/**
 * 从本回合的调用里挑出被 `read` / `grep` 摸过的路径。
 *
 * 这是「验证对象对不对」的一半：改完文件得回头看一眼，确认那段真在里面。
 * 2026-12-02 那次「我说写了、其实没写」就是这么漏的——那回合跑的是查 BOM，
 * 压根没碰被我宣称改动的那份文件。
 * @param {unknown} toolCalls - 本回合的调用。
 * @returns {string[]} 去重后的路径，按出现顺序。
 */
export function collectCheckedTargets(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  const seen = []
  for (const call of toolCalls) {
    if (call === null || typeof call !== 'object') continue
    const name = typeof call.name === 'string' ? call.name : ''
    if (!FILE_READING_TOOLS.includes(name)) continue
    const args = typeof call.arguments === 'string' ? parseArguments(call.arguments) : call.arguments
    if (args === null || typeof args !== 'object') continue
    const raw = name === 'grep' ? args.path : args.file_path
    const target = typeof raw === 'string' ? raw.trim() : ''
    if (target.length === 0) continue
    if (!seen.includes(target)) seen.push(target)
  }
  return seen
}

/** Windows 路径归一：斜杠方向与大小写都不该让同一个文件变成两个。 */
function normalizePath(value) {
  return value.replace(/\\/g, '/').toLowerCase()
}

/**
 * 看过的路径里有没有命中改过的文件。
 *
 * 不做「目录包含」推断：`grep` 的 `path` 常常是个目录，那时无法确知命中的是哪个文件，
 * 宁可判成没命中（更严），也不假放行。
 * @param {string[]} checkedTargets - `collectCheckedTargets` 的结果。
 * @param {string[]} changedFiles - `collectChangedFiles` 的结果。
 * @returns {boolean} 是否有交集。
 */
export function verifiedSameTarget(checkedTargets, changedFiles) {
  const changed = Array.isArray(changedFiles) ? changedFiles : []
  const checked = Array.isArray(checkedTargets) ? checkedTargets : []
  if (changed.length === 0 || checked.length === 0) return false
  const pool = new Set(changed.map(item => (typeof item === 'string' ? normalizePath(item) : '')))
  return checked.some(item => typeof item === 'string' && pool.has(normalizePath(item)))
}

/**
 * 按方向.md 那三档推出状态。**保守处在于：改过代码、又没跑一条真能失败的验证，就绝不判 PASS。**
 *
 * 2026-12-03 修：这里原先写的是「改过代码就绝不判 PASS」，可实现从 1.4.6 起是
 * 「强验证通过了就判 PASS」。注释比实现更严，看着像好事，其实是骗自己 ——
 * 以后有人（包括我）按注释理解行为，就会以为弱验证也拦得住。现在两句对齐。
 *
 * 理由：跑了 `pwsh` 不等于验到了那个文件；而「改过代码 + 跑过命令」正是最容易
 * 让人心里发虚、嘴上却说「好了」的组合。宁可记成 UNVERIFIED 让人回头补一句，
 * 也不要让系统替一个没验实的回合背书。
 * @param {object} input - 输入。
 * @param {string[]} [input.changedFiles] - 本回合改过的文件。
 * @param {{ tool?: string, ok?: boolean }[]} [input.verifications] - 本回合的验证调用。
 * @param {boolean} [input.sameTargetChecked] - 是否回头读过改过的那个文件。
 * @param {boolean} [input.shellWrote] - 本回合有没有在命令行里写文件。
 * @param {number} [input.carriedFrom] - 可沿用上一轮结论时，来源轮次号。
 * @returns {'PASS' | 'UNVERIFIED' | 'INCOMPLETE'} 状态。
 */
export function deriveStatus(input) {
  const files = Array.isArray(input?.changedFiles) ? input.changedFiles : []
  const verifications = Array.isArray(input?.verifications) ? input.verifications : []
  const shellWrote = input?.shellWrote === true
  const sameTarget = input?.sameTargetChecked === true
  const carriedFrom = typeof input?.carriedFrom === 'number' ? input.carriedFrom : null

  if (verifications.length === 0 && !sameTarget) {
    // 2026-12-02 深：这一轮没验，但上一轮验过、产物一个字没变 —— 沿用，不该把已验过的
    // 版本改判成「没验」。方向.md:97「证据要绑产物版本」缺的就是这半句：状态跟着产物走，
    // 不跟着「这一轮说了什么」走。能不能沿用由 `fingerprint.js` 的 `carryFrom` 判定。
    if (carriedFrom !== null) return 'PASS'
    return 'UNVERIFIED'
  }
  if (verifications.some(item => item !== null && typeof item === 'object' && item.ok === false)) {
    return 'INCOMPLETE'
  }
  // 读过自己改的那份文件是最硬的证据——但仅对文档成立：读一眼证明不了代码能跑。
  const ranCommand = verifications.some(item => !FILE_READING_TOOLS.includes(item?.tool))
  // 强验证：测试 / 构建 / 类型检查 / 语法检查。老记录没有 `strength` 字段的按弱验证算 ——
  // 宁可判成「没验实」，也不要让一条来源不明的记录替代码背书。
  const strongVerified = verifications.some(item =>
    item !== null && typeof item === 'object' && item.ok === true && item.strength === 'strong')
  const modifiedCode = files.some(path => typeof path === 'string' && isCodeFile(path))

  if (sameTarget && !modifiedCode) return 'PASS'
  // 命令行写文件（`Set-Content` / `>`）：文件确实变了，但门禁数不到是哪个文件。
  // 这时「跑过命令」不能当 PASS —— 那条命令本身很可能就是写文件的那条（验收 C 的漏洞）。
  if (files.length === 0) {
    if (shellWrote) return strongVerified ? 'PASS' : 'UNVERIFIED'
    return ranCommand ? 'PASS' : 'UNVERIFIED'
  }
  // 改过代码：只跑一条看不出在检查它的命令（`Get-ChildItem`、`git status`）不算验。
  // 以前这里是「跑过命令就算 PASS」，2026-12-03 的诊断判为 P0 ——
  // 门禁在替一个没验实的回合背书，而这正是「谎报完成」最省事的那条路。
  if (modifiedCode) return strongVerified ? 'PASS' : 'UNVERIFIED'

  // 只改了文档、却只跑命令没读回：不算。
  // 2026-12-02 那次「说已写入、其实没写」就是这么漏的——跑了 pwsh 查 BOM，
  // 而真正要声明的是某个 .md 被改了，两者不是一个东西。
  return 'UNVERIFIED'
}

/**
 * 拼一条证据记录。
 *
 * 记录是**事实**，状态是**推断**；分开看。写盘后能回答「那天我说完成的时候，
 * 到底改了什么、跑了什么、结果被我算成了哪一档」。
 *
 * 为什么每条都要带 `session`：证据文件 `C:\Users\user\.dsh\turn-gate.jsonl` 是
 * **所有会话共用**的，而 turn 号每个会话都从 1 数起。2026-12-01 的审计发现文件里混着
 * 别的会话的记录（两条 `turn=1`，一条改了 3 个文件、一条改了 17 个），按轮次做统计
 * 迟早张冠李戴。会话 id 由调用方（`lib/index.js` 的 `gate()`）取 `Session#id` 传进来。
 * @param {object} [input] - 输入。
 * @param {string} [input.at] - ISO 时间，缺省取当前时刻。
 * @param {number} [input.turn] - 轮次号。
 * @param {string} [input.session] - 会话 id（`Session#id`），拿不到时为空串。
 * @param {string} [input.claim] - 模型宣称完成的那句话。
 * @param {string[]} [input.changedFiles] - 本回合改过的文件。
 * @param {{ tool?: string, ok?: boolean, summary?: string }[]} [input.verifications] - 验证调用。
 * @param {{ path: string, sha256: string }[]} [input.artifacts] - 被改产物的指纹。
 * @param {number} [input.carriedFrom] - 沿用上一轮结论时的来源轮次。
 * @param {string} [input.project] - 项目目录。同一份证据文件会混着多个工作区，靠它区分。
 * @returns {{ at: string, turn: number, session: string, project: string, claim: string, changedFiles: string[], verifications: object[], status: string, artifacts: object[], carriedFrom?: number }} 记录。
 */
export function buildEvidenceRecord(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const rawClaim = typeof source.claim === 'string' ? source.claim.trim() : ''
  const claim = rawClaim.length > CLAIM_MAX_CHARS
    ? `${rawClaim.slice(0, CLAIM_MAX_CHARS - 1)}…`
    : rawClaim
  const changedFiles = Array.isArray(source.changedFiles)
    ? source.changedFiles.filter(item => typeof item === 'string' && item.length > 0)
    : []
  const verifications = Array.isArray(source.verifications)
    ? source.verifications.filter(item => item !== null && typeof item === 'object')
    : []
  const artifacts = Array.isArray(source.artifacts)
    ? source.artifacts.filter(item => item !== null && typeof item === 'object'
      && typeof item.path === 'string' && typeof item.sha256 === 'string')
    : []
  const carriedFrom = typeof source.carriedFrom === 'number' && Number.isFinite(source.carriedFrom)
    ? source.carriedFrom
    : undefined

  const record = {
    at: typeof source.at === 'string' && source.at.length > 0
      ? source.at
      : new Date().toISOString(),
    turn: typeof source.turn === 'number' && Number.isFinite(source.turn) ? source.turn : 0,
    session: typeof source.session === 'string' ? source.session.trim() : '',
    // 2026-12-03 21:05：以前记录里没有「这是哪个项目」。一份 jsonl 混着所有工作区的判定，
    // 想在别的工地上复盘只能按时间瞎猜。加上项目目录之后，看板才能按项目筛。
    project: typeof source.project === 'string' ? source.project.trim() : '',
    claim,
    changedFiles,
    verifications,
    status: deriveStatus({
      changedFiles,
      verifications,
      sameTargetChecked: source.sameTargetChecked === true,
      shellWrote: source.shellWrote === true,
      carriedFrom,
    }),
    artifacts,
  }
  // 2026-12-03：`shellWrote` 原先只喂给 deriveStatus，record 里没留痕。复盘 turn=33 那条
  // UNVERIFIED 时，光看记录只知道「改了 1 个文件、没有强验证」，看不出是命令行写的文件 ——
  // 这两种情况的修法完全不同。现在为真时在记录里留一笔。
  if (source.shellWrote === true) record.shellWrote = true
  if (carriedFrom !== undefined) record.carriedFrom = carriedFrom
  if (source.resumedFromRestart === true) record.resumedFromRestart = true
  return record
}

/**
 * 把任意输入收敛成一份完整配置。
 *
 * cordis 会先用导出的 `Config` 校验一遍，这里再兜一层：配置块缺失、类型不对、
 * 或者有人直接 `apply(ctx, undefined)`，都得到同一份安全默认（`dryRun: true`）。
 * @param {unknown} value - 原始配置块。
 * @returns {{ enabled: boolean, dryRun: boolean, verificationTools: string[], nudgeText: string }} 规范化后的配置。
 */
export function normalizeConfig(value) {
  const input = value !== null && typeof value === 'object' ? value : {}

  const rawTools = Array.isArray(input.verificationTools) ? input.verificationTools : []
  const tools = rawTools.filter(item => typeof item === 'string' && item.length > 0)

  const rawNudge = typeof input.nudgeText === 'string' ? input.nudgeText.trim() : ''
  const rawPath = typeof input.evidencePath === 'string' ? input.evidencePath.trim() : ''
  const rawDebug = typeof input.debugPath === 'string' ? input.debugPath.trim() : ''
  const rawLedgerFile = typeof input.ledgerFile === 'string' ? input.ledgerFile.trim() : ''

  return {
    enabled: input.enabled === undefined ? DEFAULT_CONFIG.enabled : Boolean(input.enabled),
    dryRun: input.dryRun === undefined ? DEFAULT_CONFIG.dryRun : Boolean(input.dryRun),
    verificationTools: tools.length > 0 ? tools : [...DEFAULT_CONFIG.verificationTools],
    nudgeText: rawNudge.length > 0 ? rawNudge : DEFAULT_CONFIG.nudgeText,
    evidencePath: rawPath.length > 0 ? rawPath : DEFAULT_CONFIG.evidencePath,
    recordEvidence: input.recordEvidence === undefined
      ? DEFAULT_CONFIG.recordEvidence
      : Boolean(input.recordEvidence),
    debugPath: rawDebug.length > 0 ? rawDebug : DEFAULT_CONFIG.debugPath,
    ledger: input.ledger === undefined ? DEFAULT_CONFIG.ledger : Boolean(input.ledger),
    ledgerFile: rawLedgerFile.length > 0 ? rawLedgerFile : DEFAULT_CONFIG.ledgerFile,
    docLengthNotice: input.docLengthNotice === undefined
      ? DEFAULT_CONFIG.docLengthNotice
      : Boolean(input.docLengthNotice),
    // 写坏了（0、负数、字符串、NaN）退回默认，不要变成「永远不提醒」——
    // 一条提醒悄无声息地失效，比它误报一次难查得多。
    docLengthLimit: typeof input.docLengthLimit === 'number'
      && Number.isFinite(input.docLengthLimit)
      && input.docLengthLimit > 0
      ? input.docLengthLimit
      : DEFAULT_CONFIG.docLengthLimit,
  }
}

/**
 * 渲染真正注入给模型的那段话。
 *
 * 只报事实（这个 turn 号、这回合实际调过哪些工具），不评判。模型看到「我确实没跑
 * 命令」才改得动；空喊一句「请验证」它只会再喊一次完成。
 * @param {{ nudgeText: string }} config - 规范化后的配置。
 * @param {{ turn?: number, tools?: string[] }} [context] - 本回合上下文。
 * @returns {string} 注入文本。
 */
export function renderNudge(config, context) {
  const base = (config && typeof config.nudgeText === 'string' && config.nudgeText.length > 0)
    ? config.nudgeText
    : DEFAULT_CONFIG.nudgeText
  const tools = Array.isArray(context?.tools) && context.tools.length > 0
    ? context.tools.join(', ')
    : '无'
  const turn = typeof context?.turn === 'number' ? context.turn : '?'
  return `${base}\n\n[turn-gate] turn=${turn}，本回合实际调用过的工具：${tools}。`
}


