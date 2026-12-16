/**
 * dsh-turn-gate —— 默认配置与规范化。
 *
 * 从 `judge.js` 拆出来（2026-12-05，878 行拆成 5 个子模块 + 门面）。
 * 拆的规矩没变：**只放纯函数与常量**，不 import cordis、不 import 裸包名、
 * 不 import node: 内置模块 —— 因此 `node --test` 能直接跑。
 * 外部要用的东西请从 `judge.js` 进，那里 re-export 了全部公开 API。
 */

/** 工作区简报默认配置（DSH 第三步：先干跑，再决定是否注入）。 */
export const DEFAULT_WORKSPACE_BRIEF = Object.freeze({
  mode: 'dry-run',
  maxChars: 600,
  order: 900,
  logPath: '',
})

/**
 * 配置规范化：只认 off / dry-run / on；坏值退回安全的 dry-run。
 * @param {unknown} value
 * @returns {{ mode: 'off' | 'dry-run' | 'on', maxChars: number, order: number, logPath: string }}
 */
export function normalizeWorkspaceBrief(value) {
  const input = value !== null && typeof value === 'object' ? value : {}
  const mode = input.mode === 'off' || input.mode === 'on' || input.mode === 'dry-run'
    ? input.mode
    : DEFAULT_WORKSPACE_BRIEF.mode
  const maxChars = typeof input.maxChars === 'number'
    && Number.isFinite(input.maxChars)
    && input.maxChars > 0
    ? Math.max(1, Math.trunc(input.maxChars))
    : DEFAULT_WORKSPACE_BRIEF.maxChars
  const order = typeof input.order === 'number'
    && Number.isFinite(input.order)
    && input.order >= 0
    ? Math.trunc(input.order)
    : DEFAULT_WORKSPACE_BRIEF.order
  const logPath = typeof input.logPath === 'string' ? input.logPath.trim() : ''
  return { mode, maxChars, order, logPath }
}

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
  /** 飞鱼港工作区简报（DSH 第三步）：默认干跑只记录，不注入。 */
  workspaceBrief: DEFAULT_WORKSPACE_BRIEF,
})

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
    workspaceBrief: normalizeWorkspaceBrief(input.workspaceBrief),
  }
}
