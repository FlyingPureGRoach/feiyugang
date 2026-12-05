/**
 * dsh-turn-gate —— 「模型是否在宣称做完了」的判定。
 *
 * 从 `judge.js` 拆出来（2026-12-05，878 行拆成 5 个子模块 + 门面）。
 * 拆的规矩没变：**只放纯函数与常量**，不 import cordis、不 import 裸包名、
 * 不 import node: 内置模块 —— 因此 `node --test` 能直接跑。
 * 外部要用的东西请从 `judge.js` 进，那里 re-export 了全部公开 API。
 */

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
