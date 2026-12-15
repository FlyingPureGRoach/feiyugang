/**
 * dsh-tool-scope 纯逻辑测试。
 *
 * 用法（本机 node 不在 PATH 上，用运行时里那个）：
 *   & "C:\apps\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" `
 *     --test tests/rules.test.mjs
 *
 * 只测 ./lib/rules.js —— 那里不 import 任何宿主包，所以能在裸 node 里直接跑。
 * 涉及 cordis 事件与 restrict 的胶水层（./lib/index.js）不在这里测：它需要
 * 一个真实宿主上下文，属于「装上后手动验证」的范围，见 README。
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildRestriction,
  compileRule,
  compileRules,
  findMatch,
  isSamePath,
  isUnderOrEqual,
  normalizeNames,
  normalizePath,
} from '../lib/rules.js'

/** 拿一个真实项目路径当基准（全脚本只用来比对，不访问文件系统）。 */
const WS = String.raw`E:\work\demo`
const PARENT = String.raw`E:\work`
const SIBLING = String.raw`E:\work\demo_other`

describe('normalizePath —— 路径归一化', () => {
  it('统一小写', () => {
    assert.equal(normalizePath(WS), 'e:/work/demo')
    assert.equal(normalizePath(String.raw`e:\Work\DEMO`), 'e:/work/demo')
  })

  it('正斜杠与反斜杠等价', () => {
    assert.equal(normalizePath('E:/work/demo'), normalizePath(WS))
  })

  it('尾部斜杠/反斜杠被吃掉', () => {
    assert.equal(normalizePath(`${WS}\\`), normalizePath(WS))
    assert.equal(normalizePath(`${WS}/`), normalizePath(WS))
    assert.equal(normalizePath(`${WS}\\\\\\`), normalizePath(WS))
  })

  it('重复分隔符折叠成一个', () => {
    assert.equal(normalizePath('C:/Users//user///x'), 'c:/users/user/x')
  })

  it('盘符根保留成 e: 形式', () => {
    assert.equal(normalizePath('E:\\'), 'e:')
    assert.equal(normalizePath('e:/'), 'e:')
  })

  it('UNC 路径与根目录', () => {
    assert.equal(normalizePath(String.raw`\\server\share`), '//server/share')
    assert.equal(normalizePath('/'), '/')
  })

  it('空值与非字符串返回空串', () => {
    assert.equal(normalizePath(''), '')
    assert.equal(normalizePath('   '), '')
    assert.equal(normalizePath(null), '')
    assert.equal(normalizePath(undefined), '')
    assert.equal(normalizePath(42), '')
  })
})

describe('isSamePath / isUnderOrEqual —— 覆盖判定', () => {
  it('同一个目录（含大小写与尾斜杠差异）算相等', () => {
    assert.equal(isSamePath(WS, WS), true)
    // 注意：这里不能用 String.raw 模板 —— 结尾的反斜杠会把反引号转义掉。
    assert.equal(isSamePath('e:\\WORK\\demo\\', WS), true)
    assert.equal(isSamePath('', ''), false)
    assert.equal(isSamePath(WS, PARENT), false)
  })

  it('会话在规则 cwd 之下 = 命中（规则写父目录）', () => {
    assert.equal(isUnderOrEqual(WS, PARENT), true)
    assert.equal(isUnderOrEqual(String.raw`E:\work\demo\dsh_plugins\dsh-tool-scope`, WS), true)
  })

  it('路径完全相等 = 命中', () => {
    assert.equal(isUnderOrEqual(WS, WS), true)
  })

  it('会话在规则 cwd 之上 = 不命中（规则比会话更细）', () => {
    assert.equal(isUnderOrEqual(PARENT, WS), false)
  })

  it('前缀相同但不是子目录 = 不命中（分隔符边界）', () => {
    assert.equal(isUnderOrEqual(SIBLING, WS), false)
    assert.equal(isUnderOrEqual(String.raw`E:\work2`, PARENT), false)
  })

  it('盘符根匹配其下所有路径', () => {
    assert.equal(isUnderOrEqual(WS, 'E:\\'), true)
    assert.equal(isUnderOrEqual(WS, 'D:\\'), false)
  })

  it('空路径不命中', () => {
    assert.equal(isUnderOrEqual('', WS), false)
    assert.equal(isUnderOrEqual(WS, ''), false)
  })
})

describe('normalizeNames —— 工具名归一化', () => {
  it('trim、去空、去重、保留顺序', () => {
    assert.deepEqual(
      normalizeNames(['  pwsh ', 'read', '', '   ', 'pwsh', 42, null, 'write']),
      ['pwsh', 'read', 'write'],
    )
  })

  it('工具名大小写敏感（不做小写化）', () => {
    assert.deepEqual(normalizeNames(['read', 'Read']), ['read', 'Read'])
  })

  it('非数组返回空数组', () => {
    assert.deepEqual(normalizeNames(undefined), [])
    assert.deepEqual(normalizeNames('pwsh'), [])
  })
})

describe('compileRule —— 单条规则编译与二选一校验', () => {
  it('只给 allow 有效', () => {
    const result = compileRule({ cwd: WS, allow: ['pwsh', 'read', 'read'] })
    assert.equal(result.ok, true)
    assert.equal(result.rule.mode, 'allow')
    assert.deepEqual(result.rule.names, ['pwsh', 'read'])
    assert.equal(result.rule.cwd, 'e:/work/demo')
  })

  it('只给 deny 有效', () => {
    const result = compileRule({ cwd: `${WS}\\`, deny: ['write'] })
    assert.equal(result.ok, true)
    assert.equal(result.rule.mode, 'deny')
    assert.deepEqual(result.rule.names, ['write'])
  })

  it('allow 与 deny 同时给 = 无效', () => {
    const result = compileRule({ cwd: WS, allow: ['pwsh'], deny: ['read'] })
    assert.equal(result.ok, false)
    assert.match(result.reason, /二选一/)
  })

  it('两个都没给 = 无效', () => {
    assert.equal(compileRule({ cwd: WS }).ok, false)
    assert.equal(compileRule({ cwd: WS, allow: [], deny: [] }).ok, false)
    assert.equal(compileRule({ cwd: WS, allow: ['   '] }).ok, false)
  })

  it('cwd 缺失或空 = 无效', () => {
    assert.equal(compileRule({ allow: ['pwsh'] }).ok, false)
    assert.equal(compileRule({ cwd: '', allow: ['pwsh'] }).ok, false)
    assert.equal(compileRule({ cwd: '   ', allow: ['pwsh'] }).ok, false)
  })

  it('非对象 = 无效', () => {
    assert.equal(compileRule(null).ok, false)
    assert.equal(compileRule('E:\\x').ok, false)
    assert.equal(compileRule([]).ok, false)
  })
})

describe('compileRules —— 批量编译', () => {
  it('有效与无效分开收集，序号可对上', () => {
    const { accepted, rejected } = compileRules([
      { cwd: WS, deny: ['write'] },
      { cwd: WS, allow: ['a'], deny: ['b'] },
      { cwd: PARENT, allow: ['pwsh', 'read'] },
    ])
    assert.equal(accepted.length, 2)
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].index, 1)
    assert.match(rejected[0].reason, /二选一/)
  })

  it('空/缺省 = 没有任何规则', () => {
    assert.deepEqual(compileRules(undefined), { accepted: [], rejected: [] })
    assert.deepEqual(compileRules(null), { accepted: [], rejected: [] })
    assert.deepEqual(compileRules([]), { accepted: [], rejected: [] })
  })

  it('不是数组 = 一条拒绝记录', () => {
    const { accepted, rejected } = compileRules('nope')
    assert.equal(accepted.length, 0)
    assert.equal(rejected.length, 1)
    assert.match(rejected[0].reason, /数组/)
  })
})

describe('findMatch —— 规则命中', () => {
  const { accepted } = compileRules([
    { cwd: String.raw`E:\work\demo\dsh_plugins`, allow: ['pwsh'] },
    { cwd: WS, deny: ['write', 'edit'] },
    { cwd: 'D:\\other', allow: ['read'] },
  ])

  it('allow 规则命中（会话在更深的子目录）', () => {
    const hit = findMatch(accepted, String.raw`E:\work\demo\dsh_plugins\dsh-tool-scope`)
    assert.equal(hit.mode, 'allow')
    assert.deepEqual(hit.names, ['pwsh'])
  })

  it('deny 规则命中（会话目录与 cwd 相同）', () => {
    const hit = findMatch(accepted, WS)
    assert.equal(hit.mode, 'deny')
    assert.deepEqual(hit.names, ['write', 'edit'])
  })

  it('配置顺序优先：先命中的那条胜出', () => {
    const hit = findMatch(accepted, String.raw`E:\work\demo\dsh_plugins\x`)
    assert.equal(hit.mode, 'allow')
  })

  it('大小写与尾斜杠不影响命中', () => {
    const hit = findMatch(accepted, 'e:\\WORK\\DEMO\\')
    assert.equal(hit.mode, 'deny')
  })

  it('未命中返回 null', () => {
    assert.equal(findMatch(accepted, 'C:\\Windows'), null)
    assert.equal(findMatch(accepted, PARENT), null)
    assert.equal(findMatch(accepted, SIBLING), null)
  })

  it('拿不到工作目录（空串/undefined）也不命中', () => {
    assert.equal(findMatch(accepted, ''), null)
    assert.equal(findMatch(accepted, undefined), null)
    assert.equal(findMatch(accepted, null), null)
  })

  it('规则为空或不是数组时安全返回 null', () => {
    assert.equal(findMatch([], WS), null)
    assert.equal(findMatch(undefined, WS), null)
  })
})

describe('buildRestriction —— 构造 restrict 过滤器', () => {
  it('allow 规则产出 { allow }', () => {
    const { rule } = compileRule({ cwd: WS, allow: ['pwsh', 'read'] })
    assert.deepEqual(buildRestriction(rule), { allow: ['pwsh', 'read'] })
  })

  it('deny 规则产出 { deny }', () => {
    const { rule } = compileRule({ cwd: WS, deny: ['write'] })
    assert.deepEqual(buildRestriction(rule), { deny: ['write'] })
  })

  it('永远不产出空过滤器（restrict 会拒绝空过滤器）', () => {
    assert.equal(buildRestriction(null), null)
    assert.equal(buildRestriction({ mode: 'allow', names: [] }), null)
    assert.equal(buildRestriction({ mode: 'deny', names: [] }), null)
    assert.equal(buildRestriction({ mode: 'unknown', names: ['x'] }), null)
  })
})
