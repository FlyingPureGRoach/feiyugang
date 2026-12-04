/**
 * 预设档位 —— 「这个目录是干什么的」对应「砍掉哪些工具」。
 *
 * 为什么用前缀而不是精确名字：
 *   工具名会随插件装卸变（bookkeeping_append 可能叫别的），写死精确名一旦对不上，
 *   `restrict()` 会抛错、整条规则作废、结果反而全放开。前缀由运行时对着真实工具表
 *   展开，装了什么就砍什么，对不上只是少砍几个，不会被拖废。
 *
 * 为什么展开后可能为空：
 *   某个前缀一个都没匹配上（那个插件没装）时，展开结果为空是正常的，不是错误。
 *   真正的空 filter 会抛错，所以调用方拿到空数组就该跳过、不挂限制。
 */

/** 纯逻辑，零宿主依赖 —— 可以直接在 node 里 import 测。 */

export const PRESET_IDS = ['code', 'doc', 'all']

/**
 * 三档。denyPrefixes 是「砍掉」的前缀；空数组 = 一个都不砍。
 * @type {Readonly<Record<string, { label: string, description: string, denyPrefixes: readonly string[] }>>}
 */
export const PRESETS = Object.freeze({
  code: Object.freeze({
    label: '写代码',
    description: '只留代码、命令、文件类',
    denyPrefixes: Object.freeze([
      'bookkeeping_',   // 记账
      'tts_',           // 语音
      'rag_',           // 文献库
      'schedule_',      // 定时任务
      'team_task_',     // 团队任务
      'office_',        // Word / Excel / PPT
    ]),
    /**
     * 拿不到运行时工具表时的退路 —— 2026-12-01 实测过的 46 个名字，那一版确实把
     * 工具表从 120 砍到 74。只在**一个工具名都没拿到**时才用它；拿到名字却一个都
     * 没对上时不许用，否则 `restrict()` 会因为未知名字整条抛错。
     */
    fallbackDeny: Object.freeze([
      'bookkeeping_add', 'bookkeeping_budget', 'bookkeeping_categories', 'bookkeeping_categorize',
      'bookkeeping_export', 'bookkeeping_list', 'bookkeeping_remove', 'bookkeeping_report', 'bookkeeping_rules',
      'tts_health_check', 'tts_list_voices', 'tts_setup_engine', 'tts_speak',
      'tts_voice_install', 'tts_voice_registry', 'tts_voice_remove',
      // 2026-12-03：`rag_*` 那 10 个名字整段删了。`dsh-kb-rag` 中午已经删掉，
      // 这些工具在宿主里不存在了 —— 留在名单里，`restrict()` 会整条抛
      // 「names unknown global tools」，每开一个会话报一次错再降档重试。
      'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
      'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
      'office_convert', 'office_edit_docx', 'office_edit_xlsx', 'office_fill_docx_template',
      'office_query', 'office_read', 'office_write_docx', 'office_write_xlsx',
    ]),
  }),
  doc: Object.freeze({
    label: '写文档',
    description: '只留文字、命令、文件类',
    denyPrefixes: Object.freeze([
      'mcp__wincu__',   // 电脑操控，写文档用不上
      'dlt_',           // 编译工具链
      'plugin_manager',
      'exit_plan_mode',
      'team_task',
      'schedule_',
    ]),
  }),
  all: Object.freeze({
    label: '全开',
    description: '别动，这儿什么都可能用',
    denyPrefixes: Object.freeze([]),
  }),
})

/**
 * 把前缀对着真实工具名展开成精确名单。
 *
 * 返回的 unmatched 只用于打日志：某个前缀一个工具都没匹配上，多半是那个插件
 * 被卸了或改了名，值得提醒一句，但不该让整条规则失败。
 *
 * @param {readonly string[]} prefixes 要砍的前缀
 * @param {readonly string[]} names 当前作用域真实存在的工具名
 * @returns {{ deny: string[], unmatched: string[] }} 去重后的精确名单与空匹配前缀
 */
export function expandDeny(prefixes, names) {
  const deny = new Set()
  const unmatched = []
  const list = Array.isArray(names) ? names : []

  for (const prefix of Array.isArray(prefixes) ? prefixes : []) {
    if (typeof prefix !== 'string' || prefix.length === 0) continue

    let hits = 0
    for (const name of list) {
      if (typeof name !== 'string') continue
      // 前缀本身也算命中：'plugin_manager' 不带下划线时，精确名要能匹配上。
      if (name === prefix || name.startsWith(prefix)) {
        deny.add(name)
        hits += 1
      }
    }

    if (hits === 0) unmatched.push(prefix)
  }

  return { deny: [...deny], unmatched }
}

/**
 * 把一个档位 id 变成可挂在 restrict 上的过滤器。
 *
 * **运行时清单不一定全** —— 2026-12-01 实测：`schedule_*` 明明能调，却没出现在
 * `agent.ctx.tools.definitions()` 的结果里，于是那 4 个一直没被砍（日志报 42 个，
 * 该砍的有 46 个）。所以静态名单不是「拿不到清单时的退路」，而是**每次都要并进去**
 * 的补充：动态命中的 ∪ 档位自带的静态名单。
 *
 * 静态名万一在当前环境不存在（那个插件没装），`restrict()` 会因「未知工具名」整条
 * 抛错 —— 那会把「少砍几个」变成「一个都不砍」。所以这里额外给一份降级顺序
 * `tiers`：先试完整的，抛错就退到只用动态命中的，至少砍掉能砍的。
 *
 * @param {string} presetId 档位 id
 * @param {readonly string[]} names 当前作用域真实存在的工具名；拿不到就传空
 * @returns {{ deny: string[], tiers: { deny: string[] }[] } | null} 过滤器，或 null 表示不用挂
 */
export function buildFilter(presetId, names) {
  const preset = PRESETS[presetId]
  if (preset === undefined) return null

  const list = Array.isArray(names) ? names : []
  const dynamic = expandDeny(preset.denyPrefixes, list).deny
  const fallback = Array.isArray(preset.fallbackDeny) ? preset.fallbackDeny : []
  const merged = [...new Set([...dynamic, ...fallback])]

  if (merged.length === 0) return null

  const tiers = dynamic.length > 0 && dynamic.length < merged.length
    ? [{ deny: merged }, { deny: dynamic }]
    : [{ deny: merged }]

  return { deny: merged, tiers }
}

/**
 * 判断一个 id 是不是认识档位。
 * @param {unknown} id 待判定的值
 * @returns {boolean} 是否是已知档位
 */
export function isPresetId(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, id)
}
