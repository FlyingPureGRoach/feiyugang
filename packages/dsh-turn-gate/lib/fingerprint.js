/**
 * 产物指纹：**验的是哪一版，得留个凭据。**
 *
 * 方向.md 第 97 行那条规矩（「证据要绑产物版本」）一直没落地：判定只看本回合做了
 * 什么，于是同一个文件改完验过、下一轮随口聊两句，状态就回落成 UNVERIFIED；反过来，
 * 改完文件又说「刚才验过了」，系统也认不出来那是旧证据。
 *
 * 这里只做一件事：给文件内容算一个 sha256。判定怎么用是 `judge.js` 的事。
 */

import { createHash } from 'node:crypto'

/**
 * 文本的 sha256（十六进制小写）。
 * @param {string} text - 文件内容。
 * @returns {string} 64 位十六进制摘要。
 */
export function hashText(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * 路径归一：只在**比对**时用，写进证据行的仍是原样路径。
 *
 * Windows 上 `E:\a\b.js`、`e:/a/b.js` 是同一个文件，不归一就会把同一份产物算成两个，
 * 于是「文件没变」被误判成「变了」，白白降级。
 * @param {unknown} value - 路径。
 * @returns {string} 归一后的路径；非字符串返回空串。
 */
export function normalizeArtifactPath(value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/').toLowerCase() : ''
}

/**
 * 给一个文件算指纹。读不到（已删、没权限）返回 `null` —— 「读不到」本身就是
 * 「这一版没法验」的意思，不该被当成空字符串。
 * @param {string} filePath - 文件路径。
 * @param {(path: string, encoding: string) => string} readFn - 读取函数（默认 `readFileSync`）。
 * @returns {{ path: string, sha256: string } | null} 指纹。
 */
export function fingerprintFile(filePath, readFn) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null
  try {
    return { path: filePath, sha256: hashText(readFn(filePath, 'utf8')) }
  } catch {
    return null
  }
}

/**
 * 给一组文件算指纹，读不到的丢掉（那一条当作「没能验到」）。
 * @param {string[]} paths - 文件路径。
 * @param {(path: string, encoding: string) => string} readFn - 读取函数。
 * @returns {{ path: string, sha256: string }[]} 指纹数组。
 */
export function fingerprintFiles(paths, readFn) {
  if (!Array.isArray(paths)) return []
  const seen = new Set()
  const out = []
  for (const item of paths) {
    const normalized = normalizeArtifactPath(item)
    if (normalized.length === 0 || seen.has(normalized)) continue
    seen.add(normalized)
    const fingerprint = fingerprintFile(item, readFn)
    if (fingerprint !== null) out.push(fingerprint)
  }
  return out
}

/**
 * 这一轮能不能沿用上一次 PASS 的结论？
 *
 * 两个条件都要满足：
 * 1. **池里的文件现在一个字没变** —— 否则旧证据说的就不是这一版；
 * 2. **这一轮改过的文件都在池里** —— 新冒出来的文件没人验过，不能借旧结论蒙混。
 *
 * @param {{ turn?: number, artifacts?: { path: string, sha256: string }[] } | null} pool - 上一次 PASS 记下的指纹集。
 * @param {string[]} changedFiles - 这一轮改过的文件。
 * @param {(path: string, encoding: string) => string} readFn - 读取函数。
 * @returns {number | null} 可沿用的话返回来源轮次，否则 `null`。
 */
export function carryFrom(pool, changedFiles, readFn) {
  if (pool === null || typeof pool !== 'object') return null
  const poolArtifacts = Array.isArray(pool.artifacts) ? pool.artifacts : []
  if (poolArtifacts.length === 0) return null

  const fresh = poolArtifacts.every(item => {
    const now = fingerprintFile(item.path, readFn)
    return now !== null && now.sha256 === item.sha256
  })
  if (!fresh) return null

  const known = new Set(poolArtifacts.map(item => normalizeArtifactPath(item.path)))
  const touched = Array.isArray(changedFiles) ? changedFiles : []
  // 空集在这里是「这一轮真没改文件」（只说了几句话）—— 该沿用。
  // 危险的不是空集本身，而是「改了文件却没被认出」：那会让空集冒充「什么都没动」。
  // 所以真正的防线在 `judge.js` 的 `FILE_WRITING_TOOLS`（write/edit 之外还要认 office 系）。
  // 遗留盲区：`dlt_run` / `pwsh` 跑脚本改的文件看不见，这种情况下沿用会偏乐观。
  const allKnown = touched.every(item => known.has(normalizeArtifactPath(item)))
  if (!allKnown) return null

  return typeof pool.turn === 'number' ? pool.turn : 0
}
