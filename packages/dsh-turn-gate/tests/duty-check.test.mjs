import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CODE_ORDER,
  CODES,
  changelogHasVersion,
  checkVersionDuty,
  ledgerHasVersion,
  mentionsVersion,
  packageVersion,
  renderDutyNotice,
  touchedPackages,
} from '../lib/duty-check.js'

// ---------------------------------------------------------------------------
// 第一组：从 package.json 抠版本号
// ---------------------------------------------------------------------------

test('抠出版本号', () => {
  const text = '{\n  "name": "dsh-turn-gate",\n  "version": "1.6.0",\n  "type": "module"\n}'
  assert.equal(packageVersion(text), '1.6.0')
})

test('没有 version 字段就叫没版本号，不是报错', () => {
  assert.equal(packageVersion('{ "name": "x" }'), '')
})

test('读失败传空串、传 null 都返回空串', () => {
  assert.equal(packageVersion(''), '')
  assert.equal(packageVersion(null), '')
  assert.equal(packageVersion(undefined), '')
})

test('反例：版本号长得像但少了引号的不认', () => {
  assert.equal(packageVersion('{ version: 1.6.0 }'), '')
})

// ---------------------------------------------------------------------------
// 第二组：CHANGELOG 里有没有这一版那一段
// ---------------------------------------------------------------------------

test('认「## 1.5.2」这种光秃秃的写法', () => {
  assert.equal(changelogHasVersion('# 变更\n\n## 1.5.2\n\n- 改了点什么\n', '1.5.2'), true)
})

test('认「## 1.5.2 — 2026-12-05」带日期', () => {
  assert.equal(changelogHasVersion('# 变更\n\n## 1.5.2 — 2026-12-05\n\n- 改了点什么\n', '1.5.2'), true)
})

test('认「## v1.5.2」带 v', () => {
  assert.equal(changelogHasVersion('## v1.5.2\n', '1.5.2'), true)
})

test('反例：「### 1.5.2」是小节不是版本段', () => {
  assert.equal(changelogHasVersion('## 1.5.1\n\n### 1.5.2\n', '1.5.2'), false)
})

test('反例：「## 11.5.2」不是 1.5.2', () => {
  assert.equal(changelogHasVersion('## 11.5.2\n', '1.5.2'), false)
})

test('反例：「## 1.5.20」不是 1.5.2', () => {
  assert.equal(changelogHasVersion('## 1.5.20\n', '1.5.2'), false)
})

test('反例：写在正文里、不在标题行上的不算', () => {
  assert.equal(changelogHasVersion('这一版到 1.5.2 为止\n', '1.5.2'), false)
})

// ---------------------------------------------------------------------------
// 第三组：任意文本里提没提到这个版本号
// ---------------------------------------------------------------------------

test('交接里写了「1.6.0」就算提到', () => {
  assert.equal(mentionsVersion('| dsh-turn-gate | 1.6.0 | 空口完成打回 |', '1.6.0'), true)
})

test('带 v 前缀也算提到', () => {
  assert.equal(mentionsVersion('最新发版 v1.6.0，commit 64fcc21', '1.6.0'), true)
})

test('反例：1.5.20 不算提到 1.5.2', () => {
  assert.equal(mentionsVersion('现在跑的是 1.5.20', '1.5.2'), false)
})

test('反例：11.5.2 不算提到 1.5.2', () => {
  assert.equal(mentionsVersion('版本 11.5.2', '1.5.2'), false)
})

test('反例：1.5 不算提到 1.5.2', () => {
  assert.equal(mentionsVersion('版本 1.5', '1.5.2'), false)
})

// ---------------------------------------------------------------------------
// 第四组：账本里有没有这一版的记录
// ---------------------------------------------------------------------------

test('账本是数组，按 version 字段认', () => {
  const ledger = JSON.stringify([
    { kind: 'change', package: 'dsh-turn-gate', version: '1.5.2' },
    { kind: 'change', package: 'dsh-turn-gate', version: '1.6.0' },
  ])
  assert.equal(ledgerHasVersion(ledger, '1.6.0'), true)
})

test('账本包在 { records: [...] } 里也认', () => {
  assert.equal(ledgerHasVersion(JSON.stringify({ records: [{ to: '1.6.0' }] }), '1.6.0'), true)
})

test('认 bump.cjs 的真实写法 —— 版本号只在 what 文本里', () => {
  // tools\bump.cjs 追进账本的是 { kind: 'change', what: 'dsh-turn-gate 升到 1.7.0' }，
  // 既没有 version 也没有 to。不认它，账本这一项永远判缺。
  const ledger = JSON.stringify([{ kind: 'change', what: 'dsh-turn-gate 升到 1.7.0' }])
  assert.equal(ledgerHasVersion(ledger, '1.7.0'), true)
})

test('账本的数组字段叫 log —— 本项目 ledger.json 就是这个名字', () => {
  // 真实文件顶层是 { version, project, objective, constraints, log }，
  // 记录在 log 里。原先只认 records，于是六个包全部误报「缺 ledger.json」。
  const ledger = JSON.stringify({
    version: 1, project: 'deep_one', objective: 'x', constraints: [],
    log: [{ kind: 'change', what: 'dsh-turn-gate 升到 1.7.0' }],
  })
  assert.equal(ledgerHasVersion(ledger, '1.7.0'), true)
})

test('反例：「从 1.6.0 升到 1.7.0」只认 1.7.0', () => {
  const ledger = JSON.stringify([{ kind: 'change', what: 'dsh-turn-gate 从 1.6.0 升到 1.7.0' }])
  assert.equal(ledgerHasVersion(ledger, '1.7.0'), true)
  assert.equal(ledgerHasVersion(ledger, '1.6.0'), false)
})

test('反例：账本里只有更早的版本', () => {
  const ledger = JSON.stringify([{ version: '1.5.2' }])
  assert.equal(ledgerHasVersion(ledger, '1.6.0'), false)
})

test('反例：账本不是合法 JSON 就当没有，不抛', () => {
  assert.equal(ledgerHasVersion('{ 坏掉的', '1.6.0'), false)
})

// ---------------------------------------------------------------------------
// 第五组：对账
// ---------------------------------------------------------------------------

const PKG = '{"name":"dsh-turn-gate","version":"1.6.0"}'
const CHANGELOG_OK = '## 1.6.0 — 2026-12-05\n\n- 文档长度提醒\n'
const HANDOFF_OK = '| dsh-turn-gate | **1.6.0** | 265 条测试 |'
const LEDGER_OK = JSON.stringify([{ kind: 'change', package: 'dsh-turn-gate', version: '1.6.0' }])

test('三处都齐了，missing 是空数组', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: HANDOFF_OK,
    ledger: LEDGER_OK,
  })
  assert.equal(result.version, '1.6.0')
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.checked, ['CHANGELOG.md', '交接.md', 'ledger.json'])
})

test('只有 CHANGELOG 对得上，另外两处点名', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: '| dsh-turn-gate | **1.5.2** | 旧的 |',
    ledger: JSON.stringify([{ version: '1.5.2' }]),
  })
  assert.deepEqual(result.missing, ['交接.md', 'ledger.json'])
})

test('三处全没跟上', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: '',
    handoff: '',
    ledger: '',
  })
  assert.deepEqual(result.missing, ['CHANGELOG.md', '交接.md', 'ledger.json'])
})

test('没有版本号的包（比如只是个目录）不参与对账', () => {
  const result = checkVersionDuty({ packageJson: '{"name":"x"}' })
  assert.equal(result.version, '')
  assert.deepEqual(result.missing, [])
})

test('输入全是垃圾也不抛', () => {
  // 没有版本号就没有码可报，但四个字段照样齐全，调用方不必判 undefined。
  const emptyResult = { version: '', missing: [], checked: [], codes: [] }
  assert.deepEqual(checkVersionDuty(null), emptyResult)
  assert.deepEqual(checkVersionDuty(undefined), emptyResult)
  assert.equal(checkVersionDuty({ packageJson: '{"version":"2.0.0"}' }).missing.length, 3)
})

// ---------------------------------------------------------------------------
// 第六组：说成人话
// ---------------------------------------------------------------------------

test('齐了返回 null，不啰嗦', () => {
  assert.equal(renderDutyNotice({ version: '1.6.0', missing: [] }, 'dsh-turn-gate'), null)
})

test('缺两处就点名这两处', () => {
  const text = renderDutyNotice({ version: '1.6.0', missing: ['交接.md', 'ledger.json'] }, 'dsh-turn-gate')
  assert.match(text, /\[版本对账\] dsh-turn-gate 已经是 1\.6\.0/)
  assert.match(text, /交接\.md、ledger\.json还没跟上/)
  assert.match(text, /补完这几处再算收工/)
})

test('没版本号的不提醒', () => {
  assert.equal(renderDutyNotice({ version: '', missing: ['交接.md'] }, 'x'), null)
})

// ---------------------------------------------------------------------------
// 第七组：从改动里认出改过哪些自维护包
// ---------------------------------------------------------------------------

test('反斜杠路径能认出包名', () => {
  const files = [
    'E:\\work\\dsh_plugins\\dsh-turn-gate\\lib\\judge.js',
    'E:\\work\\dsh_plugins\\dsh-turn-gate\\tests\\judge.test.mjs',
  ]
  assert.deepEqual(touchedPackages(files), ['dsh-turn-gate'])
})

test('同一个包改了几个文件也只算一个', () => {
  const files = [
    '/w/dsh_plugins/dsh-html-fence/client.js',
    '/w/dsh_plugins/dsh-html-fence/README.md',
    '/w/dsh_plugins/dsh-html-fence/tests/a.test.mjs',
  ]
  assert.deepEqual(touchedPackages(files), ['dsh-html-fence'])
})

test('两个包按出现顺序排', () => {
  const files = [
    '/w/dsh_plugins/dsh-tool-scope/lib/a.js',
    '/w/dsh_plugins/dsh-turn-gate/lib/b.js',
  ]
  assert.deepEqual(touchedPackages(files), ['dsh-tool-scope', 'dsh-turn-gate'])
})

test('反例：不在 dsh_plugins 下面的文件不算', () => {
  const files = [
    'E:\\work\\AGENT.md',
    'E:\\work\\demo\\packages\\dsh-turn-gate\\lib\\judge.js',
    'E:\\work\\dsh_plugins_old\\x\\a.js',
  ]
  assert.deepEqual(touchedPackages(files), [])
})

test('反例：dsh_plugins 目录本身被读成文件时不认', () => {
  assert.deepEqual(touchedPackages(['E:\\work\\dsh_plugins']), [])
})

test('输入不是数组就返回空', () => {
  assert.deepEqual(touchedPackages(null), [])
  assert.deepEqual(touchedPackages('x'), [])
})

// ---------------------------------------------------------------------------
// 第八组：错误码表（E1001–E1007）
//
// 每个码一条命中用例。关键是把「文件不在」与「文件在但没跟上」分开：
// 调用方读失败传空串，所以空串一律当「读不到」，不能混成「没这一版」。
// ---------------------------------------------------------------------------

/** 从对账结果里取码，方便逐条断言。 */
function codesOf(result) {
  return result.codes.map(item => item.code)
}

test('码表七个码齐全，每个都有「哪里错」和「怎么修」', () => {
  const expected = ['E1001', 'E1002', 'E1003', 'E1004', 'E1005', 'E1006', 'E1007']
  assert.deepEqual(CODE_ORDER, expected)
  for (const code of expected) {
    assert.ok(CODES[code], `${code} 应在表里`)
    assert.equal(typeof CODES[code].what, 'string')
    assert.equal(typeof CODES[code].fix, 'string')
    assert.ok(CODES[code].what.length > 0, `${code} 要有 what`)
    assert.ok(CODES[code].fix.length > 0, `${code} 要有 fix`)
  }
})

test('E1001：CHANGELOG 在，但没有这一版那一段', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: '## 1.5.2 — 2026-12-01\n\n- 上一版\n',
    handoff: HANDOFF_OK,
    ledger: LEDGER_OK,
  })
  assert.deepEqual(codesOf(result), ['E1001'])
  assert.deepEqual(result.missing, ['CHANGELOG.md'])
})

test('E1002：交接.md 有内容，但没提这个版本', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: '| dsh-turn-gate | **1.5.2** | 旧的 |',
    ledger: LEDGER_OK,
  })
  assert.deepEqual(codesOf(result), ['E1002'])
  assert.deepEqual(result.missing, ['交接.md'])
})

test('E1003：账本合法，但没有这一版', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: HANDOFF_OK,
    ledger: JSON.stringify([{ kind: 'change', what: 'dsh-turn-gate 升到 1.5.2' }]),
  })
  assert.deepEqual(codesOf(result), ['E1003'])
  assert.deepEqual(result.missing, ['ledger.json'])
})

test('E1004：版本号不是 x.y.z，只报这一条', () => {
  const result = checkVersionDuty({
    packageJson: '{"name":"dsh-turn-gate","version":"1.6"}',
    changelog: CHANGELOG_OK,
    handoff: HANDOFF_OK,
    ledger: LEDGER_OK,
  })
  assert.equal(result.version, '1.6')
  assert.deepEqual(codesOf(result), ['E1004'])
  // 版本号不可信，后面三处不再比，也就没有「没跟上」。
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.checked, [])
})

test('E1004：带 v 的 v1.6.0 也不算合法版本号', () => {
  const result = checkVersionDuty({ packageJson: '{"version":"v1.6.0"}' })
  assert.deepEqual(codesOf(result), ['E1004'])
})

test('E1005：ledger.json 读不到（空串）', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: HANDOFF_OK,
    ledger: '',
  })
  assert.deepEqual(codesOf(result), ['E1005'])
  assert.deepEqual(result.missing, ['ledger.json'])
})

test('E1005：ledger.json 不是合法 JSON', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: HANDOFF_OK,
    ledger: '{ 坏掉的',
  })
  assert.deepEqual(codesOf(result), ['E1005'])
})

test('E1006：交接.md 读不到（空串）', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: '',
    ledger: LEDGER_OK,
  })
  assert.deepEqual(codesOf(result), ['E1006'])
  assert.deepEqual(result.missing, ['交接.md'])
})

test('E1007：包目录下没有 CHANGELOG.md', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: '',
    handoff: HANDOFF_OK,
    ledger: LEDGER_OK,
  })
  assert.deepEqual(codesOf(result), ['E1007'])
  assert.deepEqual(result.missing, ['CHANGELOG.md'])
  // 三处照样都算查过，不是「没查」。
  assert.deepEqual(result.checked, ['CHANGELOG.md', '交接.md', 'ledger.json'])
})

test('多个码同时命中时全都报出来', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: '## 1.5.2\n', // E1001
    handoff: '| dsh-turn-gate | 1.5.2 |', // E1002
    ledger: '{ 坏掉的', // E1005
  })
  assert.deepEqual(codesOf(result), ['E1001', 'E1002', 'E1005'])
  assert.deepEqual(result.missing, ['CHANGELOG.md', '交接.md', 'ledger.json'])
})

test('码的顺序稳定，不随传入对象的键顺序变', () => {
  const fields = {
    packageJson: PKG,
    changelog: '',
    handoff: '',
    ledger: '',
  }
  // 同一组值，键顺序倒过来 —— 报出来的码必须一模一样。
  const reversed = {
    ledger: fields.ledger,
    handoff: fields.handoff,
    changelog: fields.changelog,
    packageJson: fields.packageJson,
  }
  const first = codesOf(checkVersionDuty(fields))
  assert.deepEqual(first, ['E1005', 'E1006', 'E1007'])
  assert.deepEqual(codesOf(checkVersionDuty(reversed)), first)
})

test('提醒文案从码表里取，逐码列出错在哪、怎么修', () => {
  const result = checkVersionDuty({
    packageJson: PKG,
    changelog: CHANGELOG_OK,
    handoff: '| dsh-turn-gate | 1.5.2 |',
    ledger: LEDGER_OK,
  })
  const text = renderDutyNotice(result, 'dsh-turn-gate')
  assert.match(text, /\[E1002\]/)
  assert.ok(text.includes(CODES.E1002.what), '要带上表里的 what')
  assert.ok(text.includes(CODES.E1002.fix), '要带上表里的 fix')
  assert.doesNotMatch(text, /\[E1001\]/)
})

test('E1004 的提醒不硬套「还没跟上」那句', () => {
  const result = checkVersionDuty({ packageJson: '{"version":"1.6"}' })
  const text = renderDutyNotice(result, 'dsh-turn-gate')
  assert.match(text, /\[版本对账\] dsh-turn-gate 的版本号「1\.6」不能直接用。/)
  assert.match(text, /\[E1004\]/)
  assert.match(text, /把 version 改成三段数字/)
  assert.match(text, /先把这个版本号改对/)
})
