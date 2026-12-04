/**
 * 落盘记录：证据行、项目维护日志、以及「本轮开始了但还没收尾」的标记文件。
 *
 * 从 index.js 里拆出来（2026-12-03）。共同点是都碰磁盘：写之前要考虑噪声路径、
 * 相对路径、多会话并发、读回来后合并。这些坑集中在一个文件里，比散在门禁逻辑中间好查。
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { appendLog, findLedgerPath, ledgerPathOf, parseLedger, serializeLedger } from './ledger.js'

/**
 * 往证据文件追加一行 JSON。
 *
 * 为什么是 jsonl 而不是数组：追加不需要读回整个文件，写坏了也只坏一行，还能直接
 * `findstr` 或 `grep`。任何失败都吞掉 —— 记不了账不该让轮次收尾崩。
 * @param {string} path - 目标文件。
 * @param {object} record - {@link buildEvidenceRecord} 的产物。
 * @param {(level: string, message: string, detail?: object) => void} log - 日志。
 * @returns {void}
 */
export function appendEvidence(path, record, log) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${JSON.stringify(record)}\n`, 'utf8')
  } catch (error) {
    log('warn', '证据记录写不进去，这一轮就只在内存里', { path, error: String(error) })
  }
}

/**
 * 「这一轮还没收尾」的落盘标记。
 *
 * 2026-12-02 晚的事故：DSH 重启正好砸在跑到一半的那一轮上，恢复之后
 * `agent/turn-stopping` 迟迟不来，六轮里门禁一次没判、日志一句话没有 —— 失效是**静默**的。
 *
 * 为什么不读会话事件流：`session.v4.jsonl.zstd` 要解 zstd，插件是零裸包依赖的，
 * 为了报一句话把解压库拖进来不划算。改成每轮开头落一个标记、正常收尾就删：
 * 下次起会话时标记还在，就是「上一轮没结算」。代价是每轮多一次小写入。
 * @param {object} settings - 规范化后的配置。
 * @returns {string} 标记目录。
 */
export function inflightDir(settings) {
  return join(dirname(settings.evidencePath), 'inflight')
}

/**
 * 一个会话一个标记文件。会话 id 里可能有路径分隔符之类，换成下划线。
 * @param {object} settings - 配置。
 * @param {string} sessionId - 会话 id。
 * @returns {string} 标记文件路径。
 */
export function inflightFile(settings, sessionId) {
  const safe = String(typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : 'unknown')
    .replace(/[^A-Za-z0-9_-]/g, '_')
  return join(inflightDir(settings), `${safe}.json`)
}

/**
 * 一轮开头打个标记。写不进去就算了 —— 报不出来不该拦住一轮。
 * @param {object} settings - 配置。
 * @param {string} sessionId - 会话 id。
 * @param {unknown} turn - 轮次号。
 * @returns {void}
 */
export function markInflight(settings, sessionId, turn, log) {
  try {
    const file = inflightFile(settings, sessionId)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({
      session: sessionId,
      turn: typeof turn === 'number' ? turn : 0,
      at: new Date().toISOString(),
    }), 'utf8')
  } catch (error) {
    // 标记写不进去 = 下次重启查不出「上一轮没结算」。这一轮照常走，但得留 warn，
    // 否则这条防线不知不觉就断了（12-02 那次事故正是这样漏过去的）。
    log?.('warn', '本轮开始标记写不进去（重启后会查不出「上轮没结算」）', { error: String(error) })
  }
}

/**
 * 正常收尾，把标记删掉。
 * @param {object} settings - 配置。
 * @param {string} sessionId - 会话 id。
 * @returns {void}
 */
export function clearInflight(settings, sessionId) {
  try {
    rmSync(inflightFile(settings, sessionId), { force: true })
  } catch {
    // 删不掉就让下次启动多报一句，不算错。
  }
}

/**
 * 起会话时读一眼标记，**不删**。
 *
 * 2026-12-03 凌晨：原来读到就删（`takeInflight`），但删完还要把提醒注入进去；注入
 * 一旦失败（撞上宿主发布、agent 还没挂上），那条「上轮没结算」就永久丢了，日志里只
 * 剩一行 debug。现在改成先读，等提醒真进了 pre-step 再删（见 `agent/pre-step`）。
 * @param {object} settings - 配置。
 * @param {string} sessionId - 会话 id。
 * @returns {{ turn: number, at: string } | null} 上一轮没结算的信息。
 */
export function peekInflight(settings, sessionId) {
  const file = inflightFile(settings, sessionId)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const data = JSON.parse(text)
    return {
      turn: typeof data?.turn === 'number' ? data.turn : 0,
      at: typeof data?.at === 'string' ? data.at : '',
    }
  } catch {
    // 标记文件坏了：至少知道「有一轮没收尾」，比沉默强。
    return { turn: 0, at: '' }
  }
}

/**
 * 这个路径该不该写进维护日志。
 *
 * 2026-12-03 凌晨：第一版把所有 `changedFiles` 原样记进去，真机跑了一晚就灌满了 ——
 * 临时脚本、归档区、子代理的一次性实验文件、宿主自己的临时目录全记了进来，
 * 15 条里 8 条是「改了 N 个文件」，把主人手写的那几条真事淹了。
 *
 * 维护日志回答的是「这片地方动过、验成什么样」。一次性脚本和依赖目录动过不留痕，
 * 记进去只会让人翻得更慢。
 *
 * 2026-12-03 凌晨（二）：加「项目根外一律算噪声」。原来只按 `AppData\Local\Temp`
 * 判，结果项目本身放在临时目录里时（测试、CI）连真改动都被吞了 —— 是本包自己的
 * 静默失效回归测试把这个矛盾撞出来的。现在判据换成「相对项目根有没有跑出去」。
 * @param {string} filePath - 绝对或相对路径。
 * @param {string} [baseDir] - 项目根（`ledger.json` 所在目录），给了才判里外。
 * @returns {boolean} true 表示这是噪声，不记。
 */
export function isNoisePath(filePath, baseDir) {
  if (typeof filePath !== 'string') return true
  const patterns = [
    /(^|[\\/])_archive_[^\\/]*([\\/]|$)/i, // 归档区：temp / backup / tools
    /(^|[\\/])node_modules([\\/]|$)/i, // 依赖
    /(^|[\\/])\.git([\\/]|$)/i, // 版本库内部
    /[\\/]\.dsh[\\/]inflight[\\/]/i, // 本插件自己的结算标记
  ]
  if (patterns.some(pattern => pattern.test(filePath))) return true

  // 项目根外的路径：改的是别人的东西，不是这片地方的维护记录。
  if (typeof baseDir === 'string' && baseDir.length > 0) {
    try {
      const rel = relative(baseDir, filePath)
      if (rel.startsWith('..') || isAbsolute(rel)) return true
    } catch {
      // 路径不合法时按噪声处理，宁少记不多记。
      return true
    }
  }
  return false
}

/**
 * 把绝对路径缩成相对项目根，读日志时不用一行行对齐盘符。
 *
 * 缩不下去（跨盘、路径不在项目里）就原样留着 —— 宁可长一点，也不能丢信息。
 * @param {string} filePath - 原路径。
 * @param {string} baseDir - 项目根（`ledger.json` 所在目录）。
 * @returns {string} 相对路径或原路径。
 */
export function shortenPath(filePath, baseDir) {
  if (baseDir === undefined || baseDir.length === 0) return filePath
  try {
    const shortened = relative(baseDir, filePath)
    if (shortened.length > 0 && !shortened.startsWith('..') && !isAbsolute(shortened)) return shortened
  } catch {
    // 路径不合法就算了，原样留着。
  }
  return filePath
}

/** 路径的最后一段：`a\b\judge.js` → `judge.js`。 */
function baseNameOf(filePath) {
  const text = String(filePath ?? '')
  const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return index >= 0 ? text.slice(index + 1) : text
}

/**
 * 一轮改过一组文件时，日志里那句话怎么写。
 *
 * 2026-12-03：以前两个以上文件就写「改了 N 个文件」。可这份日志的用处，就是让人
 * （和我）下次一眼看出「上次动的是哪一块」——「改了 9 个文件」等于没说。
 * 翻 12-03 的记录，十条里有六条是纯计数，一条信息都没有。
 * 现在给出前两个文件名、剩下的用「等 N 个」收尾；单文件仍给完整相对路径。
 * @param {string[]} files - 相对路径列表。
 * @returns {string} 日志正文。
 */
export function describeChanged(files) {
  const list = (Array.isArray(files) ? files : []).filter(item => typeof item === 'string' && item !== '')
  if (list.length === 0) return '没记到改了哪个文件'
  if (list.length === 1) return `改了 ${list[0]}`
  const names = list.slice(0, 2).map(baseNameOf).join('、')
  return `改了 ${names} 等 ${list.length} 个文件`
}

/**
 * 把这一轮改过的东西记进内存日志，并写回 `ledger.json`。
 *
 * 只记 `changedFiles` 里的路径 —— 日志追的是「这片地方动过、验成什么样」，不追
 * 「调过哪些工具」。没动文件的一轮不写，否则日志会变成第二份 rollout。
 *
 * 2026-12-02 晚：原来的「一条文件一行」改成「一轮一行」，`files` 收进同一个数组。
 * 一轮改 9 个文件记 9 条，翻日志时看不出它们是同一件事。
 * @param {WeakMap<object, object>} ledgers - 会话 → 日志表。
 * @param {object} record - 证据记录。
 * @param {object} session - Session 实例。
 * @param {Function} log - 日志器。
 */
export function rememberEvidence(ledgers, record, session, log) {
  const entry = ledgers.get(session)
  if (entry === undefined) return

  const baseDir = dirname(entry.file)
  const changed = (Array.isArray(record.changedFiles) ? record.changedFiles : [])
    .filter(filePath => isNoisePath(filePath, baseDir) === false)
    .map(filePath => shortenPath(filePath, baseDir))
  if (changed.length === 0) return

  // 2026-12-02 深：写盘前必须以磁盘上的最新版本为基准。
  // `entry.data` 是 `agent/created` 那一刻读进来的快照，两个会话在同一个项目里干活时，
  // 拿旧快照 append 完再整文件覆盖写回，会把另一个会话刚写的条目抹掉（第三方审查 P0）。
  let base = entry.data
  try {
    const latest = parseLedger(readFileSync(entry.file, 'utf8'))
    if (latest !== null) base = latest
  } catch {
    // 文件读不动（首轮刚建、权限问题）就用内存里那份，别让这一轮白记。
  }

  // 2026-12-03 凌晨：上一轮也是自动记录、轮次还挨着，就并成一条。
  // 连着改五轮本来是一件事，排成五条「改了 N 个文件」只会让人以为发生了五件事。
  // 合并的条件里 `why === undefined` 是关键 —— 主人手写过原因的那条不许被并掉；
  // `entry.lastAuto.session` 也关键 —— 两个会话在同一个项目里交替干活时，
  // 光看「轮次挨着」会把别人那一轮的记录吸进来。
  const last = base.log[base.log.length - 1]
  const lastFiles = last !== undefined && Array.isArray(last.files) ? last.files : []
  const lastAuto = entry.lastAuto
  const shouldMerge =
    last !== undefined &&
    last.kind === 'change' &&
    last.why === undefined &&
    last.turn === record.turn - 1 &&
    lastAuto !== undefined &&
    lastAuto.session === session &&
    lastAuto.turn === record.turn - 1

  let next
  if (shouldMerge) {
    const mergedFiles = [...new Set([...lastFiles, ...changed])]
    const merged = {
      at: record.at,
      kind: 'change',
      what: describeChanged(mergedFiles),
      files: mergedFiles,
      verification: record.status,
      turn: record.turn,
    }
    next = appendLog({ ...base, log: base.log.slice(0, -1) }, merged)
  } else {
    next = appendLog(base, {
      at: record.at,
      kind: 'change',
      what: describeChanged(changed),
      files: changed,
      verification: record.status,
      turn: record.turn,
    })
  }

  entry.data = next
  entry.lastAuto = { session, turn: record.turn }
  try {
    writeFileSync(entry.file, serializeLedger(next), 'utf8')
    log('debug', `维护日志已记一条：${next.log[next.log.length - 1].what}（${record.status}）`)
  } catch (error) {
    // 日志是长期记忆，丢一条不该把这一轮也弄坏 —— 但这一条会随退出消失，
    // 必须留 warn，否则「维护日志忽然少了一轮」永远查不出来。
    log('warn', '维护日志写盘失败，只留在内存里（退出就没了）', { error: String(error) })
  }
}

/**
 * 找一个会话的项目账本，读进内存。
 *
 * 从会话目录开始一路向上找 `ledger.json`，最近的一层优先 —— 子项目可以有自己的
 * 账本，不该被父目录的盖掉。找不到不是错，只是本会话没有帐本可注入。
 * @param {object} session - Session 实例。
 * @param {object} settings - 规范化后的配置。
 * @param {WeakMap<object, object>} ledgers - 会话 → 账本表。
 * @param {object} ctx - 插件上下文（要用 `workingDirectory` 服务）。
 * @param {Function} log - 日志器。
 */
export function rememberLedger(session, settings, ledgers, ctx, log) {
  let cwd
  try {
    cwd = ctx.workingDirectory.get(session)
  } catch (error) {
    // 取不到会话目录 = 本会话读不了账本、也记不了维护日志：功能少了一块，必须出声。
    // 12-03 之前这里是 debug，静默降级没人看得见（静默失效回归测试钉住）。
    log('warn', '取会话目录失败，本会话不读账本', { error: String(error) })
    return
  }
  if (typeof cwd !== 'string' || cwd.length === 0) return

  const name = settings.ledgerFile
  let hit = null
  const found = findLedgerPath(cwd, dir => {
    try {
      const text = readFileSync(ledgerPathOf(dir, name), 'utf8')
      hit = text
      return text
    } catch {
      return null
    }
  })
  if (found === null) {
    log('debug', `会话目录 ${cwd} 一路往上都没有 ${name}，本会话不注入账本`)
    return
  }

  const data = parseLedger(hit)
  if (data === null) {
    log('warn', `账本 ${ledgerPathOf(found, name)} 解析失败，本会话不注入`)
    return
  }

  ledgers.set(session, { path: found, file: ledgerPathOf(found, name), data })
  // 2026-12-02 深：这里原来读 `data.current`（1.x 的「手里这格」），1.3.0 已经拆掉这个字段。
  // `undefined !== null` 成立，接着 `.id` 就抛 TypeError，又被上层的 catch 吞成一行 debug——
  // 于是这行 info 永远打不出来，排查时还得先怀疑日志没落盘（第三方审查 P0）。
  log('info', `读到项目维护日志 ${found}：目标「${data.objective.length > 0 ? data.objective : '（空）'}」，已有 ${data.log.length} 条记录`)
}
