/**
 * dsh-turn-gate —— 把事实推断成状态、拼成证据记录。
 *
 * 从 `judge.js` 拆出来（2026-12-05，878 行拆成 5 个子模块 + 门面）。
 * 拆的规矩没变：**只放纯函数与常量**，不 import cordis、不 import 裸包名。
 * 2026-12-05 唯一的例外：内容指纹必须读盘，所以 import `node:crypto` / `node:fs` ——
 * 都是 node 内置，`node --test` 照样能直接跑，不引入任何外部依赖。
 * 外部要用的东西请从 `judge.js` 进，那里 re-export 了全部公开 API。
 */

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

import { CLAIM_MAX_CHARS, FILE_READING_TOOLS, isCodeFile } from './judge-files.js'

/** 一条证据最多收多少条命令调用 —— 再多 jsonl 会撑爆，重放也不该逐条看。 */
const TRANSCRIPT_MAX_CALLS = 24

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
 * 内容指纹的读取上限：超过 2MB 就不读内容，退回「大小 + 修改时间」。
 *
 * 取舍：证据是**每回合收尾**都要写的，读盘成本必须可控。2MB 以内全量 sha256
 * 只要几毫秒，能挡住「改一个字、字节数不变」和「mtime 被工具保留」这两种骗法；
 * 再大就宁可退回弱凭据（size + mtime）也不在收尾路径上读几十 MB —— 那会把
 * 每回合都拖慢，而门禁一慢，人就会想关掉它，这比漏一次更糟。
 */
export const CONTENT_HASH_MAX_BYTES = 2 * 1024 * 1024

/**
 * 给一个文件算「内容指纹」（sha256，64 位小写十六进制）。
 *
 * 与既有 `artifacts[].sha256` 的关系：那个是调用方（`fingerprint.js`）按 utf8
 * 文本算的，**不设上限**；这个是记录层自己补的，带大小上限、按原始字节算 ——
 * 两者互补：前者用于跨回合沿用判定，后者保证证据行本身能证明「这一版到底是哪一版」。
 *
 * 读不到（已删、没权限、路径是目录）返回 `contentHash: null`，绝不抛 —— 收尾路径
 * 上抛错会把整回合的判定与记账一起弄没，那才是更大的损失。
 * @param {unknown} filePath - 文件路径。
 * @returns {{ contentHash: string } | { contentHash: null, contentReason: 'unreadable' } | { contentHash: null, contentReason: 'too-large', contentSize: number, contentMtimeMs: number } | null} 指纹；`path` 不合法时返回 `null`。
 */
export function contentFingerprint(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null
  let stats
  try {
    stats = statSync(filePath, { throwIfNoEntry: false })
  } catch {
    return { contentHash: null, contentReason: 'unreadable' }
  }
  if (stats === undefined || !stats.isFile()) {
    return { contentHash: null, contentReason: 'unreadable' }
  }
  if (stats.size > CONTENT_HASH_MAX_BYTES) {
    // 大文件退回弱凭据：这两个数正是旧指纹用的东西，至少还能看出「动没动过」。
    return {
      contentHash: null,
      contentReason: 'too-large',
      contentSize: stats.size,
      contentMtimeMs: Math.round(stats.mtimeMs),
    }
  }
  try {
    // 按原始字节算，不按 utf8 解码：二进制产物（.wasm 之类叫代码扩展名的）也不会因
    // 解码丢字节而算出同一个哈希。
    return { contentHash: createHash('sha256').update(readFileSync(filePath)).digest('hex') }
  } catch {
    return { contentHash: null, contentReason: 'unreadable' }
  }
}

/**
 * 给一条产物指纹补上内容哈希。只对代码文件算 —— 文档改一个字不影响「代码能不能跑」，
 * 没必要为它每回合读盘。调用方已经算过（带了 `contentHash`）就原样用，不重复读。
 * @param {{ path: string, sha256: string }} item - 既有指纹。
 * @returns {{ path: string, sha256: string, contentHash?: string | null }} 补过字段的新对象（不原地改入参）。
 */
function withContentFingerprint(item) {
  if (typeof item.contentHash === 'string' || item.contentHash === null) return item
  if (!isCodeFile(item.path)) return item
  const fingerprint = contentFingerprint(item.path)
  if (fingerprint === null) return item
  return { ...item, ...fingerprint }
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
 * @param {{ path: string, sha256: string, contentHash?: string | null }[]} [input.artifacts] - 被改产物的指纹。
 *   `contentHash` 是 2026-12-05 补的**内容指纹**：有它，就能识破「改一个字、字节数不变」和
 *   「mtime 被工具保留」；为 `null` 表示读不到或文件过大（配 `contentReason`）。
 *   旧记录里没有这个字段，读的时候当它不存在即可。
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
      // 内容哈希在**记录层**补，调用方（`fingerprint.js`）不用改：这样每个写证据行的
      // 入口都会自动带上，不会出现「这个入口记得加、那个入口忘了」。
      // 旧 jsonl 里的条目没有这个字段，重新构造时读不到文件就留 `contentHash: null`，
      // 旧字段（path / sha256）原样保留 —— 向后兼容靠的就是「缺字段不算错」。
      .map(withContentFingerprint)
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
  // 观测层（2026-12-07）：命令原文、拆开的语句、宿主结果 —— 重放要的输入。
  // **只记事实，不换判定**：`deriveStatus` 的输入一个没加。
  const transcript = Array.isArray(source.transcript)
    ? source.transcript
      .filter(item => item !== null && typeof item === 'object')
      .slice(0, TRANSCRIPT_MAX_CALLS)
    : []
  if (transcript.length > 0) record.transcript = transcript
  // 事件完整性：本回合每条 `tool/call` 是否都等到 `tool/result`（由调用方算好传进来）。
  // 缺一条就说明观测没看全，重放时 `eventComplete` 不该为真。
  record.observability = {
    eventComplete: source.eventComplete === true,
    // 语义完整性：宿主没有「改动 / 验证」的结构化语义事件，全靠本插件解析命令猜。
    // 所以恒为 false —— 要它变 true，得宿主先提供结构化语义，目前没有。
    semanticComplete: false,
    missingEvents: typeof source.missingEvents === 'number' ? Math.max(0, source.missingEvents) : 0,
  }
  if (carriedFrom !== undefined) record.carriedFrom = carriedFrom
  if (source.resumedFromRestart === true) record.resumedFromRestart = true
  return record
}

/**
 * 把这一回合攒下的验证调用整理成「要落盘的那一份」。
 *
 * 加这一步的原因（2026-12-09）：1.12.2 在 `tracking.js` 里给验证补了
 * `exitCode` / `exitMarker` / `commandResult`，测试也测了 `settleCall` 的产出，
 * 但 `index.js` 拼记录时白名单只挑 `tool/ok/strength/summary/count` ——
 * 字段在内存里有、进了 jsonl 就没了。**测试测的是上游，漏的是下游组装层。**
 * 所以把它提成独立纯函数，让组装层自己也有一条测试盯着。
 *
 * 缺字段就留缺：旧记录、取不到命令的调用没有这三个字段，补 `null` 会冒充
 * 「查过了但查不到」。只有 `settleCall` 真的算过（值可能是 `null`）才带上。
 * @param {Array<Record<string, unknown>>} [list] - `state.verifications`。
 * @param {number} turn - 当前轮次，写进 `summary`。
 * @returns {Array<{ tool?: string, ok?: boolean, strength?: string, summary: string, count: number }>}
 */
export function summarizeVerifications(list, turn) {
  const items = Array.isArray(list) ? list : []
  return items
    .filter(item => item !== null && typeof item === 'object')
    .map(item => {
      const out = {
        tool: item.tool,
        // `ok` 只表示「宿主工具调用没报错」，**不是**命令验证成功。语义见 statements.js
        // 顶部 1.12.2 的说明；判定层用它判 INCOMPLETE，不拿它当命令成功。
        ok: item.ok,
        strength: item.strength,
        summary: `${turn} 轮`,
        count: item.count ?? 1,
      }
      if (item.exitCode !== undefined) out.exitCode = item.exitCode
      if (item.exitMarker !== undefined) out.exitMarker = item.exitMarker
      if (item.commandResult !== undefined) out.commandResult = item.commandResult
      return out
    })
}
