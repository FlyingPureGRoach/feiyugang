/**
 * dsh-turn-gate —— 观测层（`lib/statements.js`）的测试。
 *
 * 2026-12-07 阶段 A 加的。**只补观测，不改判定**：这里测的都是纯函数，
 * 判 PASS / UNVERIFIED 的那条路一条没动。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM）：
 *   node --test --test-isolation=none tests/statements.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  COMMAND_MAX_CHARS,
  describeCall,
  describeStatements,
  exitMarkerOf,
  redactCommand,
  splitStatements,
} from '../lib/statements.js'

test('splitStatements: 按 && 拆成两条', () => {
  assert.deepEqual(splitStatements('npm test && npm run build'), ['npm test', 'npm run build'])
})

test('splitStatements: 按 ||、;、| 拆开，保留每个子句原文', () => {
  assert.deepEqual(splitStatements('a || b; c | d'), ['a', 'b', 'c', 'd'])
})

test('splitStatements: 引号里的 && 不拆 —— 那是参数不是连接符', () => {
  const parts = splitStatements('git commit -m "fix a && b"')
  assert.equal(parts.length, 1)
  assert.match(parts[0], /fix a && b/)
})

test('splitStatements: 单引号里的分号同样不拆', () => {
  assert.deepEqual(splitStatements("echo 'a;b' ; echo c"), ["echo 'a;b'", 'echo c'])
})

test('splitStatements: 行首的分隔符不产生空语句', () => {
  assert.deepEqual(splitStatements('; ; && npm test'), ['npm test'])
})

test('splitStatements: 引号没闭合也不抛，按原样返回一段', () => {
  const parts = splitStatements('echo "unterminated')
  assert.equal(parts.length, 1)
})

test('splitStatements: 非字符串、空串都返回空数组', () => {
  assert.deepEqual(splitStatements(''), [])
  assert.deepEqual(splitStatements('   '), [])
  assert.deepEqual(splitStatements(null), [])
  assert.deepEqual(splitStatements(42), [])
})

test('redactCommand: Authorization: Bearer 令牌被抹掉', () => {
  assert.equal(
    redactCommand('curl -H "Authorization: Bearer abc123def456" x'),
    'curl -H "Authorization: Bearer <redacted>" x',
  )
})

test('redactCommand: key=value 形式的密钥被抹掉', () => {
  assert.equal(redactCommand('export API_KEY=sk-live-123'), 'export API_KEY=<redacted>')
})

test('redactCommand: --password 后面的值被抹掉', () => {
  assert.equal(redactCommand('mysql --password=Hunter2 -h x'), 'mysql --password=<redacted> -h x')
})

test('redactCommand: 普通命令原样返回', () => {
  assert.equal(redactCommand('npm test'), 'npm test')
})

test('describeCall: 超长命令截到 500 字符并标 truncated（截断在 describeCall 做，不在脱敏里）', () => {
  const call = describeCall({
    callId: 'c-long',
    tool: 'pwsh',
    command: `npm test ${'x'.repeat(600)}`,
    content: [],
    isError: false,
  })
  assert.equal(call.command.length, COMMAND_MAX_CHARS)
  assert.ok(call.command.endsWith('…'))
  assert.equal(call.truncated, true)
})

test('exitMarkerOf: 认 [exit code: N]（宿主渲染非零退出时加的标记）', () => {
  assert.deepEqual(exitMarkerOf([{ type: 'text', text: 'boom\n\n[exit code: 1]' }]), {
    exitCode: 1,
    marker: '[exit code: 1]',
  })
  assert.deepEqual(exitMarkerOf([{ type: 'text', text: '[exit code: 127]' }]), {
    exitCode: 127,
    marker: '[exit code: 127]',
  })
})

test('exitMarkerOf: 干净退出没有标记 → null（宿主约定：0 不写标记）', () => {
  assert.deepEqual(exitMarkerOf([{ type: 'text', text: 'all good' }]), { exitCode: null, marker: null })
  assert.deepEqual(exitMarkerOf([]), { exitCode: null, marker: null })
  assert.deepEqual(exitMarkerOf(null), { exitCode: null, marker: null })
})

test('exitMarkerOf: 被信号杀掉 / 超时如实标出，不伪造数字退出码', () => {
  assert.deepEqual(exitMarkerOf([{ type: 'text', text: '[killed by signal: SIGKILL]' }]), {
    exitCode: null,
    marker: '[killed by signal: SIGKILL]',
  })
  assert.deepEqual(exitMarkerOf([{ type: 'text', text: '[timed out after 30000ms]' }]), {
    exitCode: null,
    marker: '[timed out after 30000ms]',
  })
})

test('describeStatements: 每条都是 unknown 执行态 —— 宿主不给逐语句结果，绝不猜成功', () => {
  const statements = describeStatements('npm test && echo a > b')
  assert.equal(statements.length, 2)
  for (const item of statements) {
    assert.equal(item.executionState, 'unknown')
    assert.equal(item.exitCode, null)
    assert.equal(typeof item.key, 'string')
    assert.ok(item.key.length > 0)
  }
})

test('describeStatements: 空命令返回空数组', () => {
  assert.deepEqual(describeStatements(''), [])
  assert.deepEqual(describeStatements(undefined), [])
})

test('describeCall: 命令原文、是否截断、拆句、宿主结果都对得上', () => {
  const call = describeCall({
    callId: 'call-1',
    tool: 'pwsh',
    startedAt: 1000,
    command: 'npm test && npm run build',
    content: [{ type: 'text', text: 'ok\n\n[exit code: 1]' }],
    isError: false,
  })
  assert.equal(call.callId, 'call-1')
  assert.equal(call.tool, 'pwsh')
  assert.equal(call.command, 'npm test && npm run build')
  assert.equal(call.truncated, false)
  assert.equal(call.statements.length, 2)
  assert.deepEqual(call.hostResult, { isError: false, exitCode: 1, marker: '[exit code: 1]' })
})

test('describeCall: 空命令返回 null —— 不往证据里塞空壳', () => {
  assert.equal(describeCall({ callId: 'x', tool: 'pwsh', command: '' }), null)
  assert.equal(describeCall({ callId: 'x', tool: 'pwsh' }), null)
})

test('describeCall: 命令行带密钥时入库前已打码', () => {
  const call = describeCall({
    callId: 'call-secret',
    tool: 'pwsh',
    command: 'curl -H "Authorization: Bearer sk-abcdef123456" https://x',
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
  })
  assert.ok(!call.command.includes('sk-abcdef123456'))
  assert.ok(call.command.includes('<redacted>'))
})
