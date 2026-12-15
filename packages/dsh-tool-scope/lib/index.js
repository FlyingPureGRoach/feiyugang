/**
 * dsh-tool-scope —— 宿主半：按会话工作目录收窄模型可见的工具范围。
 *
 * 三种收窄来源，优先级从高到低：
 *   1. `config.rules` —— 补丁层里写的静态规则（显式配置说了算）
 *   2. 记忆文件 —— 主人被问过一次、选过的档位（见 ./store.js）
 *   3. 都没命中 —— 全开，并且问一次「写代码 / 写文档 / 全开」
 *
 * 机制（关键）：
 *   `ctx.tools.restrict(filter)` 是「只减不增」的过滤器 —— 在**某个 agent 的 ctx**
 *   上调用，只收窄那个 agent 看到的工具；多个限制取交集；空过滤器、未知名字、
 *   scope 本地名会抛错。所以本插件只做一件最弱的事：算出规则、在命中的 agent
 *   上挂一条 restrict，别的一概不碰（不改提示词、不拦执行）。
 *
 * 时机（0.3.0 改的，这是 0.2.0 最大的坑）：
 *   0.2.0 在 `agent/created` 里直接挂，结果 `agent.ctx.tools.definitions()` 那时
 *   还是空的 —— 展开成空名单 → 不挂限制 → **工具一个都没砍**。现在改成「created
 *   先登记 + 延迟试一次 + 每次 turn/start 再试」，拿到工具表才挂。
 *
 * 兜错原则：
 *   restrict 抛错、拿不到工作目录、agent 已释放、问不动人 —— 一律静默跳过并留
 *   一行日志。本插件的任何故障都不该让会话变坏：没挂上等于没装，会话照常跑。
 */

import fs from 'node:fs'

import { Config } from './config.js'
import { PRESETS, PRESET_IDS, buildFilter, isPresetId } from './presets.js'
import { buildRestriction, compileRules, findMatch } from './rules.js'
import {
  DEFAULT_STORE_PATH,
  DEFAULT_USAGE_PATH,
  loadStore,
  lookupDisabled,
  lookupPreset,
  rememberDisabled,
  rememberPreset,
  saveStore,
} from './store.js'
import { countToolUsage, mergeUsage } from './usage.js'

export const name = 'tool-scope'

/** 建会话后多久先试一次（有些宿主那时工具表已就绪）。 */
const EARLY_TRY_MS = 1200

/** 频次缓存多久。设置页来回点开关时不重复读 1.5MB 的文件。 */
const USAGE_CACHE_MS = 30_000

/** 同一个会话最多问几次。问不动就放弃，别每轮都烦主人。 */
const MAX_ASK_ATTEMPTS = 2

/**
 * 「宿主根本不许在这里弹人机问答」的特征串 —— 命中就别重试了，换任何说法再问
 * 一次结果都一样。
 *
 * 2026-12-01 线上事故：子代理（subagent）每次开工都走弹问分支，`ask()` 必抛
 * `UserQuestionError: human interaction is unavailable while the calling agent is owned by another live agent`。
 * 当时把它当成普通失败，于是重试 + 打 `%o` 堆栈，同一秒刷出好几条 20 行。
 * 判断时同时看 message / name / code：宿主未来可能只给错误码，不给那句英文。
 */
const UNASKABLE_MARKERS = [
  'human interaction is unavailable',
  'not available while the calling agent is owned',
  'unavailable while the calling agent is owned',
  'DELEGATED_CALLER',
  'CALLER_NOT_LIVE',
]

/**
 * 这个错误是不是表示「现在不能弹问」？
 *
 * 只认上面那几个特征串，别的一概返回 false —— 主人自己关掉弹窗、超时、
 * agent 已经释放这类**普通失败**必须保持原来的「允许下一轮再试一次」的行为。
 *
 * @param {unknown} error 抛出来的东西（Error、字符串、或宿主给的带 code 的对象）
 * @returns {boolean} 命中即 true，调用方据此一次把次数拉满并停手
 */
function isUnaskable(error) {
  if (error === undefined || error === null) return false

  const parts = typeof error === 'string'
    ? [error]
    : [error?.message, error?.name, error?.code, error?.cause?.message, error?.cause?.code]

  const text = parts.filter((part) => typeof part === 'string').join('\n').toLowerCase()
  if (text.length === 0) return false

  return UNASKABLE_MARKERS.some((marker) => text.includes(marker.toLowerCase()))
}

/**
 * 唯一硬依赖：拿会话工作目录。没有它就无从比对，插件干脆不激活，
 * 而不是在每次 agent 创建时抛错。
 *
 * `tools` 与 `userQuestions` 故意不写进 inject —— 它们由宿主保证存在，而 inject
 * 里多一个名字就多一个「服务缺失则整个插件不激活」的风险；运行时读不到就跳过。
 */
export const inject = ['workingDirectory', 'tools', 'userQuestions', 'typert']

/**
 * 运行期配置。形状与默认值在 ./config.js —— 那边手写 standard-schema，
 * 不依赖 schemastery，所以裸 node 也能跑测试。
 *
 * 字段全部带默认值：配置写歪了也**只失效那一条规则**，不会让插件加载失败、
 * 连累整个 profile。真正的二选一校验在 ./rules.js 的 compileRule 里。
 */
export { Config }

/** 问出来的选项 → 档位 id。顺序即界面顺序，第一条是推荐项。 */
const ASK_ORDER = ['code', 'doc', 'all']

/**
 * 挂上本插件。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @param {{ rules?: unknown[], storePath?: string, askOnNewDirectory?: boolean } | undefined} config 补丁层配置
 */
export function apply(ctx, config) {
  markStart()
  const { accepted, rejected } = compileRules(config?.rules)

  if (rejected.length > 0) {
    warn(ctx, '静态规则里有 %d 条被丢弃（不影响会话）: %o', rejected.length, rejected)
  }

  const storePath = typeof config?.storePath === 'string' && config.storePath.length > 0
    ? config.storePath
    : DEFAULT_STORE_PATH
  const askOnNew = config?.askOnNewDirectory !== false
  // 每个新会话都问一遍（默认开）。主人原话：「不如每个新会话都弹窗」。
  const askEvery = config?.askEverySession !== false

  /** session → agent，agent/created 时登记。 */
  const agents = new WeakMap()
  /**
   * session → 这次是怎么起来的（`SessionStartSource`）。
   *
   * - `'startup'` 新会话、`'clear'` 清了上下文 —— 都算「新」，该弹窗
   * - `'resume'` 从盘上恢复的旧会话、`'compact'` 压缩后重建 —— 都算「旧」，不该弹
   *
   * 记这个是为了修一个实际挨到的坑：不加区分的话，**重启一次，所有老会话都会挨个弹
   * 一遍**，因为插件的内存一重启就清空，老会话照样会被当成「没选过档」。
   */
  const startSources = new WeakMap()
  /** 已经就「来源不明」提醒过的会话，只提醒一次。 */
  const sourceLogged = new WeakSet()
  /** 每个会话定下来的档位，定了就每轮只重挂，不再查盘也不再问。 */
  const chosen = new WeakMap()
  /** 已经打过「本会话收窄」那行日志的会话 —— 每轮都会重挂，日志只打第一次。 */
  const reported = new WeakSet()
  /** 正在问的会话，防重复弹。 */
  const asking = new WeakSet()
  /** 每个会话问过几次。 */
  const attempts = new WeakMap()
  /**
   * 已经报过「这里是子代理/非根会话，宿主不许弹问」的会话。
   *
   * 只用来压日志：同一个原因说一次就够，别每轮 `turn/start` 都重说一遍。
   * 真正「不再问」靠的是把 `attempts` 拉满，不是这个集合。
   */
  const unaskableLogged = new WeakSet()

  /** 已挂上的限制，按 agent 记，方便重挂时先摘旧的。 */
  const lifts = new WeakMap()

  /**
   * 本次运行新问出来的条目。启动时**不**把盘上的内容搬进来 —— 刻意的：
   * 主人手改 json 之后，下一个会话就能生效，不用重启。
   */
  const asked = { dirs: {} }

  /**
   * 每档「静态就该砍掉」的工具名，装的时候算一次。
   *
   * 兜底 guard 每次工具调用都要用它，不能每次都重算。只用静态名单、不带动态
   * 命中的部分，因为 guard 里拿不到「这个 agent 现在看得见哪些工具」。
   */
  const staticDeny = new Map()
  for (const id of PRESET_IDS) {
    const filter = buildFilter(id, [])
    staticDeny.set(id, new Set(Array.isArray(filter?.deny) ? filter.deny : []))
  }

  /**
   * 记忆文件读坏 / 读不出来，每一轮 `turn/start` 都会重读一次 —— 只报第一次，
   * 免得每轮刷一行。
   *
   * 这条不能静默：读不出来意味着每个目录都回到「没配过」，`askOnNewDirectory: false`
   * 的配置下就是收窄悄悄不工作，从外面看和没装一模一样。
   */
  let storeProblemLogged = false
  const reportStoreProblem = (what, error) => {
    if (storeProblemLogged) return
    storeProblemLogged = true
    warn(ctx, '记忆文件 %s %s，档位记忆当空处理，本次按全开跑（下次开工会重读）: %o', storePath, what, error)
  }

  /** 现读盘 + 本次问出来的。盘上被删掉的条目就真没了。 */
  const readStore = () => {
    const disk = loadStore(fs, storePath, reportStoreProblem)
    return {
      version: disk.version,
      dirs: { ...disk.dirs, ...asked.dirs },
      disabled: disk.disabled,
    }
  }

  /**
   * 全局禁用名单 —— 设置页里一个个关掉的工具，不分目录，叠加在档位之上。
   * 缓存成 Set：restrict 每轮都要用、guard 每次工具调用都要用，不能每轮读盘。
   */
  let disabledNow = new Set(lookupDisabled(readStore()))
  /** 重新读盘刷新禁用名单；设置页改完立即调一次。 */
  const refreshDisabled = () => {
    disabledNow = new Set(lookupDisabled(readStore()))
    return disabledNow
  }

  const decided = Object.keys(readStore().dirs).length
  info(ctx, '记忆文件 %s：已记 %d 个目录，%d 条静态规则，%d 个手动关闭，新目录%s',
    storePath, decided, accepted.length, disabledNow.size, askOnNew ? '会问一次' : '不问（全开）')

  /**
   * 处理一个会话：定档 → 挂限制 → 或者问。
   *
   * 每轮 `turn/start` 都会调一次，**每次都重新挂限制**（不是只挂一次）。
   * 为什么：`restrict()` 的限制挂在这个 ctx 的 fiber 上，实测（2026-12-01 13:49 挂上、
   * 13:56 同一个会话里 `schedule_list` 又能调）它活不过一轮。挂一次就撒手的写法，
   * 从外面看跟没装一模一样 —— 这就是 0.2.0～0.4.0 连炸三次的原因。
   * @param {unknown} session 会话
   */
  const resolveSession = (session) => {
    try {
      if (!session) return

      const agent = agents.get(session)
      if (!agent || !agent.ctx) return

      const cwd = ctx.workingDirectory.get(session)
      if (typeof cwd !== 'string' || cwd.length === 0) return

      // 0. 已经定过档：直接重挂，不查盘、不再问。
      const decided = chosen.get(session)
      if (decided !== undefined) {
        const filter = withDisabled(buildFilter(decided, listToolNames(agent)))
        if (filter === null) return
        attachRestriction(agent, filter, `档位 ${PRESETS[decided].label} @ ${cwd}`, session, true)
        return
      }

      // 1. 静态规则最高优先。
      const rule = findMatch(accepted, cwd)
      if (rule !== null) {
        const filter = withDisabled(buildRestriction(rule))
        if (filter === null) return
        if (attachRestriction(agent, filter, `静态规则 ${cwd}`, session)) return
        return
      }

      // 2. 记忆文件。
      const remembered = lookupPreset(readStore(), cwd)

      // 只有新建 / 清了上下文的会话才弹窗。旧会话（resume）和压缩后重建（compact）
      // 一律不弹 —— 它们本来就知道刚才选的是什么，重启一次全挨个弹一遍纯属打扰。
      const source = startSources.get(session)
      const isFresh = source === 'startup' || source === 'clear'
      if (askEvery && askOnNew && source === undefined && !sourceLogged.has(session)) {
        sourceLogged.add(session)
        warn(ctx, 'cwd=%s 这个会话没收到 agent/created 的来源，先不弹窗', cwd)
      }

      // 每个新会话都问一遍。同一会话内只问一次（问完 chosen 就记住了），
      // 不会每轮每步都弹。上次这个目录选过什么，会在弹窗里当提示告诉你。
      if (askEvery && askOnNew && isFresh) {
        if (asking.has(session)) return
        const triedOnce = attempts.get(session) ?? 0
        if (triedOnce >= MAX_ASK_ATTEMPTS) return
        attempts.set(session, triedOnce + 1)
        asking.add(session)
        void askOnce(agent, session, cwd, isPresetId(remembered) ? remembered : undefined)
        return
      }

      if (remembered !== undefined && isPresetId(remembered)) {
        const filter = withDisabled(buildFilter(remembered, listToolNames(agent)))
        if (filter === null) {
          // 连静态名单都没得砍（正常不会发生）—— 下一轮再试。
          warn(ctx, 'cwd=%s 记的是「%s」，但这次没有可砍的工具，下一轮再试', cwd, PRESETS[remembered].label)
          return
        }
        if (attachRestriction(agent, filter, `记忆档位 ${PRESETS[remembered].label} @ ${cwd}`, session)) chosen.set(session, remembered)
        return
      }

      // 3. 都没命中：问一次。旧会话不在此列 —— 重启后它们按全开跑，
      //    真要换档就用 `tool_scope` 工具，别拿弹窗去打扰正在干活的人。
      if (!isFresh) return
      if (!askOnNew || asking.has(session)) return
      const tried = attempts.get(session) ?? 0
      if (tried >= MAX_ASK_ATTEMPTS) {
        // 「宿主不许弹问」那种会话上面已经说过一次原因了，这里再打一遍就变成每轮刷一行。
        if (!unaskableLogged.has(session)) {
          warn(ctx, 'cwd=%s 问了 %d 次都没问成，这个会话不再问', cwd, tried)
        }
        return
      }
      attempts.set(session, tried + 1)
      asking.add(session)
      // 用 void 而不是 await：绝不让「等人回答」阻塞 session 事件循环。
      void askOnce(agent, session, cwd)
    } catch (error) {
      warn(ctx, '判定会话失败，本会话按全量工具跑: %o', error)
    }
  }

  /**
   * 真的去问一次。主人选了就记下来、当场挂上限制（不用重启）。
   * @param {unknown} agent 会话 agent
   * @param {unknown} session 会话
   * @param {string} cwd 工作目录
   */
  const askOnce = async (agent, session, cwd, previous) => {
    try {
      const questions = ctx?.userQuestions
      if (!questions || typeof questions.ask !== 'function') {
        warn(ctx, '宿主没有 userQuestions 服务，新目录 %s 记成「不问」', cwd)
        attempts.set(session, MAX_ASK_ATTEMPTS)
        return
      }

      const answer = await questions.ask({
        agent,
        questions: [{
          id: 'tool-scope-preset',
          header: '工具收窄',
          question: askEvery
            ? `这个会话留哪些工具？（${cwd}）`
            : `这个目录还没配工具规则，留哪些？（${cwd}）`,
          detail: askEvery
            ? `${previous ? `上次这个目录选的是「${PRESETS[previous].label}」。` : ''}只影响这个会话，不动目录默认。拿不准就选「全开」。`
            : '选完记进记忆文件，以后进这个目录不再问。拿不准就选「全开」——那边一个都不砍。',
          options: ASK_ORDER.map((id) => ({ label: PRESETS[id].label, description: PRESETS[id].description })),
        }],
      })

      const selected = Array.isArray(answer?.answers)
        ? answer.answers.find((item) => item?.id === 'tool-scope-preset')
        : undefined
      const label = Array.isArray(selected?.selected) ? selected.selected[0] : undefined
      const picked = ASK_ORDER.find((id) => PRESETS[id].label === label)

      if (picked === undefined) {
        warn(ctx, '新目录 %s 的答复认不出档位（拿到了 %o），本次全开', cwd, label)
        attempts.set(session, MAX_ASK_ATTEMPTS)
        return
      }

      // 先读盘再合并：主人可能手改过文件，别把他刚写的条目盖掉。
      const next = rememberPreset(loadStore(fs, storePath, reportStoreProblem), cwd, picked, new Date().toISOString())
      Object.assign(asked.dirs, next.dirs)
      const saved = saveStore(fs, storePath, next)
      if (saved) {
        info(ctx, '新目录 %s 记成「%s」（已写盘）', cwd, PRESETS[picked].label)
      } else {
        // 写不进去不是致命错，但重启后这个目录会再问一遍 —— 主人不提前知道就会以为规则没生效。
        warn(ctx, '新目录 %s 记成「%s」，但写盘失败 —— 重启后这个目录会再问一次', cwd, PRESETS[picked].label)
      }

      const filter = buildFilter(picked, listToolNames(agent))
      if (filter === null) {
        warn(ctx, '新目录 %s 选了「%s」但展开后没有可砍的工具，保持全开', cwd, PRESETS[picked].label)
        chosen.set(session, picked)
        return
      }

      if (attachRestriction(agent, filter, `新选定档位 ${PRESETS[picked].label} @ ${cwd}`, session)) chosen.set(session, picked)
    } catch (error) {
      // 主人关掉了、超时了、agent 已经不在了 —— 都退回全开，允许下一轮再试一次。
      asking.delete(session)

      // 「宿主根本不许这里弹问」不是失败，是**问也白问**：子代理的 agent 被另一个活着
      // 的 agent 拥有，宿主直接拒绝人机交互。这种情况再试一次只会再刷一段堆栈，
      // 所以一次就把问询次数拉满，下一轮连问都不问。
      if (isUnaskable(error)) {
        attempts.set(session, MAX_ASK_ATTEMPTS)
        if (!unaskableLogged.has(session)) {
          unaskableLogged.add(session)
          // 只写一行、**不带 error 对象** —— 带了 `%o` 会把它展开成整段堆栈，正是要修的病。
          warn(ctx, '子代理里不能弹问（宿主拒绝了人机交互），跳过弹问，本会话按全量工具跑（cwd=%s）', cwd)
        }
        return
      }

      warn(ctx, '问新目录 %s 时没问成，本会话按全量工具跑: %o', cwd, error)
    }
  }

  /**
   * 当前作用域真实存在哪些工具。拿不到就返回空数组 —— 调用方据此走静态名单退路。
   * @param {unknown} agent 会话 agent
   * @returns {string[]} 工具名
   */
  const listToolNames = (agent) => {
    const providers = [
      () => agent?.ctx?.tools?.definitions?.(),
      () => agent?.ctx?.tools?.schemas?.(),
    ]

    for (const provide of providers) {
      try {
        const list = provide()
        if (Array.isArray(list) && list.length > 0) {
          return list.map((item) => item?.name).filter((item) => typeof item === 'string')
        }
      } catch {
        // 这个来源不行，试下一个。
      }
    }

    return []
  }

  /**
   * 把一条过滤器挂到这个 agent 上。
   *
   * 按 `filter.tiers` 依次试：静态名单里万一有个名字在当前环境根本不存在，
   * `restrict()` 会因「未知工具名」整条抛错，那就退到下一档（只用动态命中的），
   * 至少砍掉能砍的 —— 不能因为一个多余的名字把整条规则作废。
   *
   * @param {unknown} agent 会话 agent
   * @param {{ allow?: string[], deny?: string[], tiers?: { deny: string[] }[] }} filter 过滤器
   * @param {string} reason 日志里说明为什么挂
   * @param {unknown} [session] 会话；给了就拿它控制日志频次（每轮都重挂，只打首次）
   * @param {boolean} [quiet] true 时不打成功日志
   * @returns {boolean} 是否真挂上了
   */
  /** 这个作用域此刻看得见几个工具；读不到返回 undefined。 */
  const countVisible = (agent) => {
    try {
      const list = agent?.ctx?.tools?.definitions?.()
      return Array.isArray(list) ? list.length : undefined
    } catch {
      // 只是给日志里那个「可见 N 个」凑数字 —— 读不到就写 ?，不影响收窄本身。
      return undefined
    }
  }

  /**
   * 把「设置页里关掉的工具」并进过滤器。
   *
   * 为什么放在这一个地方：过滤器有三个来源（静态规则 / 记忆档位 / 本次弹问），
   * 禁用名单要叠在所有来源上；只改一处就全覆盖，漏改一个来源就是一条漏网。
   *
   * @param {{ allow?: string[], deny?: string[], tiers?: { deny: string[] }[] } | null} filter
   * @returns {{ deny: string[], tiers: { deny: string[] }[], allow?: string[] } | null} 合并后的过滤器
   */
  const withDisabled = (filter) => {
    if (filter === null && disabledNow.size === 0) return null
    const base = filter === null ? [] : (Array.isArray(filter.deny) ? filter.deny : [])
    const tiers = Array.isArray(filter?.tiers) && filter.tiers.length > 0
      ? filter.tiers
      : [{ deny: base }]
    const merged = [...new Set([...base, ...disabledNow])]
    return {
      ...(filter ?? {}),
      deny: merged,
      tiers: tiers.map((tier) => ({
        ...tier,
        deny: [...new Set([...(Array.isArray(tier?.deny) ? tier.deny : []), ...disabledNow])],
      })),
    }
  }

  const attachRestriction = (agent, filter, reason, session, quiet = false) => {
    const tiers = Array.isArray(filter?.tiers) && filter.tiers.length > 0 ? filter.tiers : [filter]

    // 同一个 agent 重复挂会叠 mask（取交集），先摘掉旧的。
    const previous = lifts.get(agent)
    if (typeof previous === 'function') {
      try { previous() } catch { /* 已随 agent 释放，不管 */ }
      lifts.delete(agent)
    }

    for (let index = 0; index < tiers.length; index += 1) {
      const candidate = tiers[index]
      try {
        const lift = agent.ctx.effect(() => agent.ctx.tools.restrict(candidate))
        if (typeof lift === 'function') lifts.set(agent, lift)

        const count = Array.isArray(candidate?.allow)
          ? candidate.allow.length
          : (Array.isArray(candidate?.deny) ? candidate.deny.length : 0)
        const first = session === undefined || !reported.has(session)
        if (first && !quiet) {
          const tail = index > 0 ? `（退到第 ${index + 1} 档）` : ''
          // 只记事实，不自己下结论：同一轮里再读一次 definitions() 是读不出变化的
          // （view 要到下一步才刷新），拿它当「没生效」的证据会骗人 —— 我 0.5.0 就被骗过一次。
          // 挂上是成功路径，记 info 就够；挂了却没生效由下面的 catch 和 guard 出声。
          const now = countVisible(agent)
          info(ctx, '%s：挂上 %d 个名字（那一刻可见 %s 个工具）%s',
            reason, count, now === undefined ? '?' : now, tail)
        }
        if (session !== undefined) reported.add(session)

        if (typeof lift !== 'function') return true

        // 官方规范第 19 条：注册在 `agent.ctx` 上的东西有两个所有者，
        // 插件的 effect 里也要留一份 disposer，插件卸载时同样能摘掉。
        try {
          ctx.effect(() => lift)
        } catch {
          // 插件正在卸载，agent.ctx 那边会自己收尾。
        }
        return true
      } catch (error) {
        // 拿不到工具表、或 restrict 拒绝了这个过滤器（未知工具名等）。退下一档。
        warn(ctx, '给 agent 挂限制失败（%s，第 %d 档），试下一档: %o', reason, index + 1, error)
      }
    }

    // 全试过都不行：不装限制就是了，会话不受影响 —— 但必须留一行日志，否则
    // 「装了却没生效」和「根本没收窄」从外面看不出区别。
    warn(ctx, '给 agent 挂限制全部失败（%s），本会话按全量工具跑', reason)
    return false
  }

  // 建会话时先登记，再延迟试一次；工具表此时多半还没就绪，试不成也不要紧。
  ctx.on('agent/created', (payload) => {
    try {
      const agent = payload?.agent
      if (!agent || !agent.session) return
      agents.set(agent.session, agent)
      startSources.set(agent.session, payload?.source)
      const timer = setTimeout(() => {
        try { resolveSession(agent.session) } catch { /* 已经在里面兜过 */ }
      }, EARLY_TRY_MS)
      if (typeof timer?.unref === 'function') timer.unref()
    } catch (error) {
      warn(ctx, 'agent 创建时登记失败，本会话按全量工具跑: %o', error)
    }
  })

  // 兜底：restrict() 万一又只是「看着挂上了」而实际拦不住，这道 guard 在执行前
  // 直接把调用按下来。guard 是同步的、挂在插件自己的 ctx 上，不依赖 agent 那层的
  // fiber 生命周期 —— 所以它不会像 restrict 那样活不过一轮。
  /** 兜底 guard 自己出错只报一次 —— 它每次工具调用都跑，不能变成刷屏。 */
  let guardFailed = false
  try {
    const liftGuard = ctx.tools.guard((execution) => {
      try {
        const session = execution?.agent?.session
        if (!session) return undefined
        const presetId = chosen.get(session)
        const base = presetId === undefined ? undefined : staticDeny.get(presetId)
        // 设置页关掉的工具不分档位：这个会话还没定档（presetId 为 undefined）也要拦。
        const deny = new Set([...(base ?? []), ...disabledNow])
        if (deny.size === 0) return undefined
        const name = execution?.name
        if (typeof name !== 'string' || !deny.has(name)) return undefined
        if (base !== undefined && base.has(name)) {
          return `工具收窄：这个目录选的是「${PRESETS[presetId].label}」档，${name} 在这里不开放`
        }
        return `工具收窄：${name} 已在设置页里被手动关闭`
      } catch (error) {
        // 兜底 guard 自己读不了 execution = 第二道闸失灵，收窄只剩 restrict 一层。
        // 这属于「不该发生」，必须出声；但它每次工具调用都跑，只报第一次。
        if (!guardFailed) {
          guardFailed = true
          warn(ctx, '兜底 guard 自己出错，收窄只剩 restrict 一层（只报这一次）: %o', error)
        }
        return undefined
      }
    })
    if (typeof liftGuard === 'function') {
      ctx.effect(() => liftGuard)
    }
  } catch (error) {
    warn(ctx, '注册兜底 guard 失败，只剩 restrict 一层: %o', error)
  }

  // 「这个会话换成 X 档」—— 只改这一个会话，不动工作区的默认记录。
  // 主人说一句「换成写文档」，我调这个就行，不用重启、不用改文件、也不用再问。
  try {
    ctx.tools.register({
      name: 'tool_scope',
      description: '切换当前会话的工具档位，只改这一个会话，不动工作区的默认档。'
        + 'code=写代码（砍掉记账/语音/文献库/定时任务/Office 那些），'
        + 'doc=写文档（砍掉电脑操控/编译/插件管理那些），all=全开。',
      parameters: {
        preset: { type: 'string', required: true, description: 'code / doc / all' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          // 注意：属性里绝对不能写 required: true —— 宿主校验器
          // (dsh-tools/lib/shared-DGx6D7zk.js 的 checkSchemaNode) 会报
          // "properties.ok.required is not supported on type boolean"，
          // 整个工具注册当场失败。2026-12-01 踩过，主人因此在 GUI 里换不了档。
          properties: {
            ok: { type: 'boolean' },
            error: { type: 'string' },
            preset: { type: 'string' },
            note: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value?.ok === false
            ? `切换失败：${value?.error ?? '未知原因'}`
            : String(value?.note ?? '已切换'),
        }],
      },
      async execute(args, exec) {
        try {
          const wanted = String(args?.preset ?? '').trim()
          if (!isPresetId(wanted)) {
            return { ok: false, error: `档位得是 ${PRESET_IDS.join(' / ')} 其中之一，收到的是「${wanted}」` }
          }
          const session = exec?.agent?.session
          const agent = session ? agents.get(session) : undefined
          if (!session || !agent) {
            return { ok: false, error: '拿不到这个会话，切换不了' }
          }
          chosen.set(session, wanted)
          const filter = withDisabled(buildFilter(wanted, listToolNames(agent)))
          if (filter === null) {
            return { ok: true, preset: wanted, note: `已切到「${PRESETS[wanted].label}」，这一档什么都不砍` }
          }
          const attached = attachRestriction(agent, filter, `会话里换成 ${PRESETS[wanted].label}`)
          return {
            ok: true,
            preset: wanted,
            note: attached
              ? `已切到「${PRESETS[wanted].label}」，下一步生效。工作区默认档没动。`
              : `已记下「${PRESETS[wanted].label}」，但这次没挂上，下一轮开工再补。`,
          }
        } catch (error) {
          // 换档失败不静默：错误作为工具结果回到模型手里，模型会当场告诉主人。
          return { ok: false, error: String(error?.message ?? error) }
        }
      },
    })
  } catch (error) {
    warn(ctx, '注册 tool_scope 工具失败，换档位只能靠改记忆文件: %o', error)
  }

  // 每轮开工都试一次 —— 这时工具表一定就绪，是真正可靠的时机。
  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type !== 'turn/start') return
      resolveSession(session)
    } catch {
      // resolveSession 内部已经兜过，这里再兜一层，绝不影响会话。
    }
  })

  // ───────────────────────────────────────────────────────────────────────
  // 设置页端点（浏览器端 connection.rpc.call('/api', 'tool-scope/<method>')）
  // ───────────────────────────────────────────────────────────────────────

  /** 频次日志路径：环境变量 > config.usagePath > turn-gate 默认证据文件。 */
  const usagePathOf = () => {
    const fromConfig = typeof config?.usagePath === 'string' ? config.usagePath.trim() : ''
    if (fromConfig.length > 0) return fromConfig
    const override = process.env.DSH_TOOL_SCOPE_USAGE_PATH
    if (typeof override === 'string' && override.trim().length > 0) return override
    return DEFAULT_USAGE_PATH
  }

  /** 频次缓存：读一次 1.5MB 的日志要几十毫秒，设置页来回点别每次都重读。 */
  let usageCache = { at: 0, counts: new Map() }
  const readUsage = () => {
    const now = Date.now()
    if (now - usageCache.at < USAGE_CACHE_MS) return usageCache.counts
    try {
      usageCache = { at: now, counts: countToolUsage(fs.readFileSync(usagePathOf(), 'utf8')) }
    } catch {
      // 日志读不到（还没跑过一回合 / 路径配错）：频次全 0，按名字排 —— 页面照常能用。
      usageCache = { at: now, counts: new Map() }
    }
    return usageCache.counts
  }

  /**
   * 插件根作用域看得见哪些工具。
   *
   * 设置页不分会话，用宿主根 ctx 的定义表就够了；拿不到就返回空数组 ——
   * 页面会显示「历史用过但当前不可用」的那部分，仍然能关。
   * @returns {string[]} 工具名
   */
  const currentToolNames = () => {
    const providers = [
      () => ctx.tools?.definitions?.(),
      () => ctx.tools?.schemas?.(),
    ]
    for (const provide of providers) {
      try {
        const list = provide()
        if (Array.isArray(list) && list.length > 0) {
          return list.map((item) => item?.name).filter((item) => typeof item === 'string')
        }
      } catch {
        // 试下一个来源。
      }
    }
    return []
  }

  /** 设置页要的完整清单：当前可见 + 历史频次，按频次降序。 */
  const listForSettings = () => mergeUsage(currentToolNames(), readUsage())

  /**
   * typert 端点的实现类。
   *
   * 只在 `@deepseek-ai/dsh-typert-protocol` 能加载时创建 —— 它是「设置页」这一层
   * 的全部价值，但绝不是插件本体的依赖；拿不到就只少一个页面，收窄照常工作。
   */
  const createService = (Base) => new (class extends Base {
    constructor() {
      super(ctx, 'tool-scope')
    }

    /** 全部工具（含频次）+ 当前禁用名单 + 文件位置。 */
    async list() {
      return {
        ok: true,
        tools: listForSettings(),
        disabled: [...disabledNow],
        storePath,
        usagePath: usagePathOf(),
      }
    }

    /**
     * 写入新的禁用名单并立即生效。
     * 不重启：改完下一轮 turn/start 重挂 restrict 时就带上新名单；guard 是每次
     * 工具调用现读 memory，当下立刻拦。
     * @param {{ tools?: string[] }} input 新名单
     */
    async setDisabled(input) {
      const names = Array.isArray(input?.tools) ? input.tools : []
      try {
        const store = rememberDisabled(readStore(), names)
        if (!saveStore(fs, storePath, store)) {
          return { ok: false, error: `写不进 ${storePath}（权限或占用），这次没生效` }
        }
        disabledNow = new Set(lookupDisabled(store))
        info(ctx, '设置页：手动关闭 %d 个工具（下一次挂限制起生效）', disabledNow.size)
        return { ok: true, disabled: [...disabledNow] }
      } catch (error) {
        // 读盘/序列化自己炸了：原因原样交回设置页（页面显示红字），不吞。
        return { ok: false, error: String(error?.message ?? error) }
      }
    }
  })()

  void (async () => {
    try {
      let Base
      try {
        ({ TypertRemoteService: Base } = await import('@deepseek-ai/dsh-typert-protocol'))
      } catch (error) {
        warn(ctx, '没有 typert-protocol，设置页「工具收窄」不注册（插件本体照常）: %o', error)
        return
      }
      if (typeof Base !== 'function') return

      // 与 dsh-light-tool 同款：typert 已在 inject 里声明，直接取属性即可；
      // 属性缺席（老宿主）时只少这一个页面，插件本体照常。
      const typert = ctx.typert
      if (!typert || typeof typert.register !== 'function') {
        warn(ctx, '宿主没有 typert 服务，设置页「工具收窄」不注册（插件本体照常）')
        return
      }

      const service = createService(Base)
      typert.register({
        package: 'tool-scope',
        face: 'host',
        model: {},
        schemas: [],
        invocations: ['list', 'setDisabled'].map((method) => ({
          id: `tool-scope-${method}`,
          service: 'tool-scope',
          namespace: 'tool-scope',
          method,
          parameters: [{ name: 'args', wire: 'args', source: 'json', codec: { mode: 'src-json' } }],
          result: { mode: 'src-json' },
          invocation: { kind: 'direct' },
        })),
      })
      info(ctx, '设置页端点已注册（tool-scope/list、tool-scope/setDisabled）: %s', service ? 'ok' : '?')
    } catch (error) {
      warn(ctx, '注册设置页端点失败（插件本体照常）: %o', error)
    }
  })()
}

/** 自诊断落盘位置。宿主日志我在外面翻不到，排查期只能自己写一份。 */
const DEBUG_LOG_PATH = 'C:\\Users\\user\\.dsh\\tool-scope-debug.log'

/** 落盘上限，超过就停写，免得无限长。 */
const DEBUG_LOG_LIMIT = 256 * 1024

/** 落盘行里的级别标签。大写成 `[WARN]`，grep 得到。 */
const LOG_TAGS = { debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR' }

/**
 * 落盘路径。环境变量优先 —— 测试据此写临时文件，绝不往真机日志里塞测试数据。
 * @returns {string} 日志文件路径
 */
function debugLogPath() {
  const override = process.env.DSH_TOOL_SCOPE_LOG_PATH
  return typeof override === 'string' && override.trim().length > 0 ? override : DEBUG_LOG_PATH
}

/**
 * 落盘一行的格式：`[tool-scope] [WARN] 正文`。
 *
 * 旧格式只有 ISO 时间和正文，`grep -i warn` 一条都捞不到 —— 2026-12-02 排查
 * 「为什么没生效」时就是因为这个，把整份日志当普通文本看了半小时。
 * 另外把换行折成 `⏎`：堆栈展开后一条日志必须仍是一行，否则第二行没有级别。
 *
 * @param {string} level debug / info / warn / error
 * @param {unknown} text 正文
 * @returns {string} 带包名与级别的一行
 */
export function formatLogLine(level, text) {
  const tag = LOG_TAGS[String(level).toLowerCase()] ?? String(level).toUpperCase()
  const oneLine = String(text).replace(/\r?\n/g, ' ⏎ ')
  return `[tool-scope] [${tag}] ${oneLine}`
}

/**
 * 写一行落盘日志。超限、NO_LOG、写失败都只返回 false，绝不抛错。
 *
 * @param {string} level 级别
 * @param {unknown} text 正文
 * @returns {boolean} 真写了 true，跳过 false
 */
export function writeDebugLine(level, text) {
  if (process.env.DSH_TOOL_SCOPE_NO_LOG) return false
  try {
    const file = debugLogPath()
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0
    if (size >= DEBUG_LOG_LIMIT) return false
    fs.appendFileSync(file, `${new Date().toISOString()}  ${formatLogLine(level, text)}\n`, 'utf8')
    return true
  } catch {
    // 日志通道自己坏了不能反过来影响插件，也不能在这里递归报错 —— 放弃这一行。
    return false
  }
}

/**
 * 每次插件加载在日志里留一条分隔线。
 *
 * 没有它，外部检查分不清「现在的错」和「几小时前已经修好的错」——
 * 2026-12-01 就这样：插件早就修好了，体检还在报 10:52 那批旧错，白紧张一场。
 */
function markStart() {
  writeDebugLine('info', '=== 本次启动 ===')
}

/**
 * 从 ctx 上拿到能说话的 logger。
 *
 * cordis 4 的 `ctx.logger` 是 **Logger 实例（对象）**，`warn/info/debug/error` 直接挂在
 * 对象上。旧代码写成 `typeof ctx?.logger === 'function' ? ctx.logger('tool-scope') : undefined`
 * —— 恒为 false，`log` 永远是 undefined，于是本插件从上线到 2026-12-02 没往宿主日志
 * 写过一行。现在对象形状优先，工厂函数形状留作兼容（自定义宿主可能还是那样）。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @returns {object | undefined} 能调 warn/info/debug/error 的对象
 */
function resolveHostLogger(ctx) {
  const logger = ctx?.logger
  if (!logger) return undefined

  if (
    typeof logger.warn === 'function'
    || typeof logger.info === 'function'
    || typeof logger.debug === 'function'
  ) {
    if (typeof logger.child !== 'function') return logger
    try {
      return logger.child(name)
    } catch {
      // child 自己坏了也得能说话：退回原对象，总比一句话都发不出去强。
      return logger
    }
  }

  if (typeof logger === 'function') {
    try {
      const scoped = logger(name)
      return scoped !== null && typeof scoped === 'object' ? scoped : undefined
    } catch {
      // 工厂自己抛错：当作没有 logger，交给 console 兜底。
      return undefined
    }
  }

  return undefined
}

/**
 * 说一句话：先落盘（带级别），再进宿主 logger，都不行才退 console。
 *
 * 本插件的故障都不该影响会话，所以连打日志本身也包一层 —— 任何一步炸了都不往外抛。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @param {'debug'|'info'|'warn'|'error'} level 级别
 * @param {string} msg 消息模板
 * @param {...unknown} args 模板参数
 */
function emit(ctx, level, msg, ...args) {
  let text
  try {
    text = formatArgs(msg, args)
  } catch {
    // 格式化自己坏了也不能把这条吞掉：退回原始模板，至少看得出出过什么事。
    text = String(msg)
  }

  writeDebugLine(level, text)

  try {
    const log = resolveHostLogger(ctx)
    const method = log?.[level]
    if (typeof method === 'function') method.call(log, msg, ...args)
    else if (log && typeof log.info === 'function') log.info(msg, ...args)
    else if (!process.env.DSH_TOOL_SCOPE_NO_LOG) {
      // 一个 logger 都没有：退到进程输出，级别照样标出来，grep 得到。
      const out = level === 'error' ? console.error : (level === 'warn' ? console.warn : console.log)
      out(formatLogLine(level, text), ...args)
    }
  } catch {
    // 宿主日志挂了也不能影响会话；落盘那份已经写过了。
  }
}

/**
 * 出错说一声（warn 以上）。所有「持续存在会让功能悄悄不工作」的失败都走这里。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @param {string} msg 消息模板
 * @param {...unknown} args 模板参数
 */
function warn(ctx, msg, ...args) {
  emit(ctx, 'warn', msg, ...args)
}

/**
 * 记一条正常事实（启动摘要、挂上限制、写盘成功），不是故障。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @param {string} msg 消息模板
 * @param {...unknown} args 模板参数
 */
function info(ctx, msg, ...args) {
  emit(ctx, 'info', msg, ...args)
}

/**
 * 把 `%s` / `%d` / `%o` 这几个占位填成可读文本，供自诊断文件用。
 * @param {string} msg 模板
 * @param {unknown[]} args 参数
 * @returns {string} 填好的文本
 */
function formatArgs(msg, args) {
  let index = 0
  return String(msg).replace(/%[sdio]/g, (token) => {
    if (index >= args.length) return token
    const value = args[index]
    index += 1
    if (typeof value === 'string') return value
    if (value instanceof Error) return value.stack ?? value.message ?? String(value)
    try {
      return JSON.stringify(value)
    } catch {
      // 循环引用之类序列化不了的值：退回 String()，信息少一点，但这条日志本身别丢。
      return String(value)
    }
  })
}

export default { name, inject, Config, apply }
