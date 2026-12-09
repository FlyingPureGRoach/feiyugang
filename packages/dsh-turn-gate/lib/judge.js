/**
 * dsh-turn-gate —— 判定纯逻辑的**门面**。
 *
 * 本文件【只放纯函数与常量】，不 import cordis、不 import 任何裸包名、不 import
 * node: 内置模块 —— 因此可以用 `node --test` 直接跑，也可以在浏览器控制台里单独
 * 调用。所有副作用（steer、日志、状态表）都留在 lib/index.js。
 *
 * 为什么不能 import 裸包名：本插件以 `link:` 方式挂在 profile 下，Node 以真实路径
 * 解析模块，从 dsh_plugins/dsh-turn-gate/lib 往上找不到 profile 的 node_modules，
 * `import ... from '@deepseek-ai/dsh-llm'` 会在加载期直接抛 ERR_MODULE_NOT_FOUND。
 * （同目录的 dsh-agent-md/lib/index.js 头部注释记录了同一个坑。）
 *
 * **2026-12-05 拆过一遍**：这个文件原来 878 行、22 个函数，切成五个子模块
 * `judge-config / judge-claims / judge-commands / judge-files / judge-evidence`。
 * 外部照旧从这里进 —— 下面 re-export 了全部公开 API，所以 index.js、diagnostics.js、
 * tracking.js 与九个测试文件一行都不用改。
 */

import { DEFAULT_CONFIG, normalizeConfig } from './judge-config.js'
import {
  CONTEXT_SUMMARY_MAX_CHARS,
  boundContextSummary,
  looksLikeClaim,
} from './judge-claims.js'
import {
  READONLY_COMMAND_PATTERNS,
  SHELL_TOOL_NAMES,
  SHELL_WRITE_TOKENS,
  STRONG_COMMAND_TOKENS,
  classifyVerification,
  commandTextOf,
  isVerificationCall,
  looksLikeShellWrite,
  verificationKey,
} from './judge-commands.js'
import {
  CLAIM_MAX_CHARS,
  CODE_FILE_EXTENSIONS,
  collectChangedFiles,
  collectCheckedTargets,
  isCodeFile,
  verifiedSameTarget,
} from './judge-files.js'
import { buildEvidenceRecord, deriveStatus, summarizeVerifications } from './judge-evidence.js'

export {
  // 配置
  DEFAULT_CONFIG,
  normalizeConfig,
  // 宣称判断
  CONTEXT_SUMMARY_MAX_CHARS,
  boundContextSummary,
  looksLikeClaim,
  // 命令判断
  READONLY_COMMAND_PATTERNS,
  SHELL_TOOL_NAMES,
  SHELL_WRITE_TOKENS,
  STRONG_COMMAND_TOKENS,
  classifyVerification,
  commandTextOf,
  isVerificationCall,
  looksLikeShellWrite,
  verificationKey,
  // 文件判断
  CLAIM_MAX_CHARS,
  CODE_FILE_EXTENSIONS,
  collectChangedFiles,
  collectCheckedTargets,
  isCodeFile,
  verifiedSameTarget,
  // 状态与证据
  buildEvidenceRecord,
  deriveStatus,
  summarizeVerifications,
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
