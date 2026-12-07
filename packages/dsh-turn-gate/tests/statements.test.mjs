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
  commandResultOf,
  describeCall,
  describeStatements,
  exitMarkerOf,
  redactCommand,
  splitSegments,
  splitStatements,
} from '../lib/statements.js'
import { classifyVerification, commandTextOf, extractCommand } from '../lib/judge-commands.js'
import { rememberCall, settleCall } from '../lib/tracking.js'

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
    args: { command: `npm test ${'x'.repeat(600)}` },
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
    args: { command: 'npm test && npm run build' },
    content: [{ type: 'text', text: 'ok\n\n[exit code: 1]' }],
    isError: false,
  })
  assert.equal(call.callId, 'call-1')
  assert.equal(call.tool, 'pwsh')
  assert.equal(call.commandState, 'ok')
  assert.equal(call.command, 'npm test && npm run build')
  assert.equal(call.truncated, false)
  assert.equal(call.statements.length, 2)
  assert.deepEqual(call.hostResult, { isError: false, exitCode: 1, marker: '[exit code: 1]' })
})

test('describeCall: JSON 字符串参数 —— 取顶层 command，不把整段 JSON 当命令（1.12.1 修复）', () => {
  const call = describeCall({
    callId: 'call-json',
    tool: 'pwsh',
    args: '{"command":"node --test tests/a.test.mjs","description":"跑测试","timeoutMs":120000}',
    content: [{ type: 'text', text: 'pass' }],
    isError: false,
  })
  assert.equal(call.commandState, 'ok')
  assert.equal(call.command, 'node --test tests/a.test.mjs')
  assert.equal(call.truncated, false)
  assert.equal(call.statements.length, 1)
  assert.equal(call.statements[0].text, 'node --test tests/a.test.mjs')
})

test('describeCall: JSON 字符串里的 && 正常拆成两条语句', () => {
  const call = describeCall({
    callId: 'call-json2',
    tool: 'pwsh',
    args: '{"command":"npm test && npm run build"}',
    content: [],
    isError: false,
  })
  assert.equal(call.command, 'npm test && npm run build')
  assert.equal(call.statements.length, 2)
})

test('describeCall: JSON 解析失败 / 没有 command —— 显式 unknown，不拿整段 JSON 冒充命令', () => {
  const broken = describeCall({
    callId: 'call-broken',
    tool: 'pwsh',
    args: '{"command": "node --test"',
    content: [],
    isError: false,
  })
  assert.equal(broken.commandState, 'unknown')
  assert.equal(broken.command, null)
  assert.deepEqual(broken.statements, [])

  const noCommand = describeCall({
    callId: 'call-no-command',
    tool: 'pwsh',
    args: '{"foo":"bar"}',
    content: [],
    isError: false,
  })
  assert.equal(noCommand.commandState, 'missing')
  assert.equal(noCommand.command, null)
  assert.deepEqual(noCommand.statements, [])
})

test('describeCall: 嵌套对象里的 command 不被提取（不递归搜）', () => {
  const call = describeCall({
    callId: 'call-nested',
    tool: 'pwsh',
    args: { params: { command: 'node --test' } },
    content: [],
    isError: false,
  })
  assert.equal(call.command, null)
  assert.deepEqual(call.statements, [])
})

test('describeCall: 普通命令字符串原样进证据', () => {
  const call = describeCall({
    callId: 'call-plain',
    tool: 'pwsh',
    args: 'node --test tests/a.test.mjs',
    content: [],
    isError: false,
  })
  assert.equal(call.commandState, 'ok')
  assert.equal(call.command, 'node --test tests/a.test.mjs')
})

test('describeCall: JSON 字符串里的密钥入库前已打码', () => {
  const call = describeCall({
    callId: 'call-secret-json',
    tool: 'pwsh',
    args: '{"command":"curl -H \\"Authorization: Bearer sk-abcdef123456\\" https://x"}',
    content: [],
    isError: false,
  })
  assert.equal(call.commandState, 'ok')
  assert.ok(!call.command.includes('sk-abcdef123456'))
  assert.ok(call.command.includes('<redacted>'))
})

test('观测层与判定层用同一份规范化结果（同一个 JSON 字符串）', () => {
  const json = '{"command":"node --test tests/a.test.mjs"}'
  assert.equal(commandTextOf(json), 'node --test tests/a.test.mjs')
  assert.deepEqual(extractCommand(json), { command: 'node --test tests/a.test.mjs', state: 'ok' })
  assert.equal(classifyVerification('pwsh', json), 'strong')
  assert.equal(classifyVerification('pwsh', '{"command":"Get-ChildItem"}'), 'readonly')
  assert.equal(classifyVerification('pwsh', '{"command":"node -e \\"process.exit(0)\\""}'), 'weak')
  // 半截 JSON 不许当命令去匹配强 token —— 宁可判 weak，也不许假 strong。
  assert.equal(classifyVerification('pwsh', '{"command": "node --test"'), 'weak')
})

test('extractCommand: dlt_run 的 program + args 仍能拼出命令（修 JSON 不退化）', () => {
  assert.deepEqual(extractCommand({ program: 'cl', args: ['/nologo'] }), {
    command: 'cl /nologo',
    state: 'ok',
  })
  assert.deepEqual(extractCommand('{"program":"cmake","args":["--build","."]}'), {
    command: 'cmake --build .',
    state: 'ok',
  })
})

test('extractCommand: command 存在但不是非空字符串 → unknown', () => {
  assert.deepEqual(extractCommand({ command: 42 }), { command: '', state: 'unknown' })
  assert.deepEqual(extractCommand({ command: '   ' }), { command: '', state: 'unknown' })
})

test('describeCall: 失败调用照样进 transcript，hostResult.isError 如实记录', () => {
  const call = describeCall({
    callId: 'call-failed',
    tool: 'pwsh',
    args: '{"command":"node --test tests/broken.test.mjs"}',
    content: [{ type: 'text', text: 'boom\n\n[exit code: 1]' }],
    isError: true,
  })
  assert.equal(call.commandState, 'ok')
  assert.equal(call.command, 'node --test tests/broken.test.mjs')
  assert.equal(call.statements.length, 1)
  assert.deepEqual(call.hostResult, { isError: true, exitCode: 1, marker: '[exit code: 1]' })
})

// —— 2026-12-07 1.12.2：两个语义边界（管道阶段 / 工具成功 ≠ 命令成功）——

test('splitSegments: 管道切出的是 pipeline-stage，不是独立语句', () => {
  assert.deepEqual(splitSegments('$out | Select-String x | Select-Object -First 1'), [
    { text: '$out', kind: 'statement' },
    { text: 'Select-String x', kind: 'pipeline-stage' },
    { text: 'Select-Object -First 1', kind: 'pipeline-stage' },
  ])
})

test('splitSegments: && 之后回到 statement，管道不传染下一句', () => {
  assert.deepEqual(splitSegments('a | b && c'), [
    { text: 'a', kind: 'statement' },
    { text: 'b', kind: 'pipeline-stage' },
    { text: 'c', kind: 'statement' },
  ])
})

test('describeStatements: 每条片段带 kind，执行态仍是 unknown（不猜执行成功）', () => {
  const items = describeStatements('Get-Content a | Select-Object -First 2')
  assert.equal(items.length, 2)
  assert.equal(items[0].kind, 'statement')
  assert.equal(items[1].kind, 'pipeline-stage')
  assert.ok(items.every(item => item.executionState === 'unknown' && item.exitCode === null))
})

test('commandResultOf: 工具成功 + 非零退出码 → failed，不升级成验证成功', () => {
  assert.equal(commandResultOf(1, false), 'failed')
  assert.equal(commandResultOf(0, false), 'ok')
  assert.equal(commandResultOf(null, true), 'failed')
  // 看不出退出码时不猜：unknown，不是 ok。
  assert.equal(commandResultOf(null, false), 'unknown')
})

test('settleCall: ok=true + exitCode=1 的强命令，记录标 commandResult=failed', () => {
  const state = {
    pending: new Map(),
    verifications: [],
    verified: false,
    strongVerified: false,
    transcript: [],
    calls: [],
    tools: new Set(),
  }
  const settings = { verificationTools: ['pwsh', 'dlt_run'] }
  rememberCall(state, { callId: 'c1', name: 'pwsh', arguments: { command: 'node --test tests/a.test.mjs' } })
  settleCall(state, {
    message: {
      toolCallId: 'c1',
      isError: false,
      content: [{ type: 'text', text: 'not ok 1\nafter 3 ms\n\n[exit code: 1]' }],
    },
  }, settings)
  assert.equal(state.verifications.length, 1)
  const item = state.verifications[0]
  assert.equal(item.ok, true, 'ok 只表示工具调用没报错')
  assert.equal(item.strength, 'strong', '文本分类仍按命令名')
  assert.equal(item.exitCode, 1)
  assert.equal(item.commandResult, 'failed', '命令进程层：非零退出码')
  const effective = item.ok === true && item.strength === 'strong' && item.commandResult !== 'failed'
  assert.equal(effective, false, '非零退出码不能被当成验证成功')
})

test('settleCall: 看不清退出码（dlt_run 无标记）→ commandResult=unknown，不猜成功', () => {
  const state = {
    pending: new Map(),
    verifications: [],
    verified: false,
    strongVerified: false,
    transcript: [],
    calls: [],
    tools: new Set(),
  }
  const settings = { verificationTools: ['pwsh', 'dlt_run'] }
  rememberCall(state, { callId: 'c2', name: 'dlt_run', arguments: { program: 'python', args: ['--version'] } })
  settleCall(state, {
    message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: 'Python 3.12.10' }] },
  }, settings)
  assert.equal(state.verifications.length, 1)
  const item = state.verifications[0]
  assert.equal(item.ok, true)
  assert.equal(item.exitCode, null)
  assert.equal(item.commandResult, 'unknown')
})

// —— 2026-12-08 1.12.3：dlt_run 空参数不留尾空格 ——

test('extractCommand: dlt_run 空 args 不留尾空格（turn=16 的尾部空格来源）', () => {
  assert.deepEqual(extractCommand({ program: 'C:\\__no_such_program__.exe', args: [] }), {
    command: 'C:\\__no_such_program__.exe',
    state: 'ok',
  })
  const call = describeCall({ callId: 'c3', tool: 'dlt_run', args: { program: 'C:\\x.exe', args: [] }, content: [] })
  assert.equal(call.command, 'C:\\x.exe')
})

test('extractCommand: args 里的空串不占位，正常参数照旧拼', () => {
  assert.deepEqual(extractCommand({ program: 'x', args: [''] }), { command: 'x', state: 'ok' })
  assert.deepEqual(extractCommand({ program: 'x', args: ['a', 'b'] }), { command: 'x a b', state: 'ok' })
})
