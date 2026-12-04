/**
 * 强验证与命令行写文件的判定。
 *
 * 2026-12-03 诊断的两条 P0 都出在「跑过 pwsh 就算验过」上，这里把判据钉死：
 * 看一眼目录不算验，跑测试才算；`Set-Content` 没走 write 工具，但也算改过东西。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { SHELL_TOOL_NAMES, classifyVerification, collectChangedFiles, isCodeFile, looksLikeClaim, looksLikeShellWrite } from '../lib/judge.js'
import { rememberCall, stateFor } from '../lib/tracking.js'

const TOOLS = ['pwsh', 'dlt_run', 'dlt_build']

test('classifyVerification：看一眼目录算只读，不算验证', () => {
  assert.equal(classifyVerification('pwsh', { command: 'Get-ChildItem' }, TOOLS), 'readonly')
  assert.equal(classifyVerification('pwsh', { command: 'ls -la' }, TOOLS), 'readonly')
  assert.equal(classifyVerification('pwsh', { command: 'git status' }, TOOLS), 'readonly')
  assert.equal(classifyVerification('pwsh', { command: 'grep -n foo src/app.js' }, TOOLS), 'readonly')
})

test('classifyVerification：跑测试、构建、语法检查算强验证', () => {
  assert.equal(classifyVerification('pwsh', { command: 'node --test tests/x.test.mjs' }, TOOLS), 'strong')
  assert.equal(classifyVerification('pwsh', { command: '.\\test-all.cmd' }, TOOLS), 'strong')
  assert.equal(classifyVerification('pwsh', { command: 'pnpm run build' }, TOOLS), 'strong')
  assert.equal(classifyVerification('pwsh', { command: 'node --check lib/index.js' }, TOOLS), 'strong')
  assert.equal(classifyVerification('pwsh', { command: 'tsc --noEmit' }, TOOLS), 'strong')
})

test('classifyVerification：dlt_build 本身就是构建，直接算强验证', () => {
  assert.equal(classifyVerification('dlt_build', {}, TOOLS), 'strong')
})

test('classifyVerification：看不出在检查什么 → weak', () => {
  assert.equal(classifyVerification('pwsh', { command: 'node -e "console.log(1)"' }, TOOLS), 'weak')
  assert.equal(classifyVerification('pwsh', { command: 'npm run dev' }, TOOLS), 'weak')
  assert.equal(classifyVerification('pwsh', {}, TOOLS), 'weak')
})

test('classifyVerification：不是验证工具 → readonly（它压根不算验证）', () => {
  assert.equal(classifyVerification('read', { file_path: 'a.md' }, TOOLS), 'readonly')
  assert.equal(classifyVerification('edit', { file_path: 'a.js' }, TOOLS), 'readonly')
})

test('classifyVerification：一长串里夹着只读命令，就不算只读', () => {
  assert.equal(classifyVerification('pwsh', { command: 'Get-ChildItem; node --test' }, TOOLS), 'strong')
  assert.equal(classifyVerification('pwsh', { command: 'Get-ChildItem; Write-Host 1' }, TOOLS), 'weak')
})

test('looksLikeShellWrite：Set-Content / 重定向算写文件', () => {
  assert.equal(looksLikeShellWrite({ command: 'Set-Content -Path a.txt -Value hi' }), true)
  assert.equal(looksLikeShellWrite({ command: 'echo hi > a.txt' }), true)
  assert.equal(looksLikeShellWrite({ command: 'echo hi >> a.txt' }), true)
  assert.equal(looksLikeShellWrite({ command: 'Out-File -FilePath a.txt' }), true)
  assert.equal(looksLikeShellWrite({ command: 'rm -rf dist' }), true)
})

test('looksLikeShellWrite：2>&1 和比较符不是重定向', () => {
  assert.equal(looksLikeShellWrite({ command: 'node --test 2>&1' }), false)
  assert.equal(looksLikeShellWrite({ command: 'if ($a >= $b) { echo x }' }), false)
  assert.equal(looksLikeShellWrite({ command: 'Get-ChildItem' }), false)
  assert.equal(looksLikeShellWrite({}), false)
})

test('looksLikeClaim：做完 / 改好 / 验过 也算宣称', () => {
  assert.equal(looksLikeClaim('做完了'), true)
  assert.equal(looksLikeClaim('改好了，你看下'), true)
  assert.equal(looksLikeClaim('我验过了'), true)
})

test('looksLikeClaim：没验过 / 还没验 不算宣称', () => {
  assert.equal(looksLikeClaim('还没验过'), false)
  assert.equal(looksLikeClaim('这个没验过'), false)
})

test('collectChangedFiles：Office 的生成 / 转换也算改文件（12-03 补的两个）', () => {
  // 这两个原先不在 FILE_WRITING_TOOLS 里。漏认的代价不是「少记一条」，
  // 而是 changedFiles 变成空数组 → 门禁直接放过 —— 假绿。
  const files = collectChangedFiles([
    { name: 'office_fill_docx_template', arguments: { output_path: 'E:\\p\\合同.docx' } },
    { name: 'office_convert', arguments: { output: 'E:\\p\\报告.pdf' } },
  ])
  assert.deepEqual(files, ['E:\\p\\合同.docx', 'E:\\p\\报告.pdf'])
})

test('collectChangedFiles：read / grep 不算改文件', () => {
  assert.deepEqual(collectChangedFiles([
    { name: 'read', arguments: { file_path: 'E:\\p\\a.js' } },
    { name: 'grep', arguments: { path: 'E:\\p\\a.js' } },
  ]), [])
})
test('isCodeFile：脚本和编译语言的源码都算代码', () => {
  // `.cmd` / `.bat` / `.sh` 是脚本，改了必须重跑；`.kt` / `.dart` / `.swift` / `.sql`
  // 是别人的主力语言，2026-12-03 补名单时一起加上的。
  for (const file of ['build.cmd', 'run.bat', 'lib.psm1', 'deploy.sh', 'Main.kt', 'app.dart', 'Tool.swift', 'schema.sql']) {
    assert.equal(isCodeFile(file), true, `${file} 应该算代码`)
  }
})

test('isCodeFile：文档和数据文件不算代码，但改依赖配置算', () => {
  for (const file of ['README.md', 'ledger.json', 'note.txt', 'debug.log']) {
    assert.equal(isCodeFile(file), false, `${file} 不该算代码`)
  }
  // 改一行依赖版本就能换掉整个运行行为。它虽然不是代码扩展名，也得算代码——
  // 不然改完 `package.json` 跑个 Get-ChildItem 就能宣布完成。
  assert.equal(isCodeFile('E:\\p\\package.json'), true)
  assert.equal(isCodeFile('tsconfig.json'), true)
})

test('SHELL_TOOL_NAMES：只把真能起进程的工具当命令源', () => {
  // 2026-12-03 turn=55 的教训：1.4.10 为了抓 dlt_run 放开到「所有工具」，可
  // `commandTextOf` 兼容 JSON 字符串参数，compress 的 content 里写一句
  // 「Set-Content、> 这类」就会被当成命令，一个纯聊天的回合被判成「命令行里写了文件」。
  for (const name of ['pwsh', 'dlt_run', 'cmd', 'bash']) {
    assert.ok(SHELL_TOOL_NAMES.includes(name), `${name} 应该算命令工具`)
  }
  for (const name of ['write', 'edit', 'compress', 'grep', 'read']) {
    assert.equal(SHELL_TOOL_NAMES.includes(name), false, `${name} 不该算命令工具`)
  }
})

test('rememberCall：聊天工具的参数里出现 Set-Content 字样，不算命令行写文件', () => {
  // 对象参数
  const boxedStates = new WeakMap()
  const boxed = stateFor(boxedStates, {})
  rememberCall(boxed, {
    name: 'compress',
    callId: 'c1',
    arguments: { content: '要么改用 write / edit，要么贴输出（Set-Content、> 这类）' },
  })
  assert.equal(boxed.shellWrote, false)

  // JSON 字符串参数 —— 宿主有时就是这么传的，这才是 turn=55 真正的触发路径
  const textualStates = new WeakMap()
  const textual = stateFor(textualStates, {})
  rememberCall(textual, {
    name: 'compress',
    callId: 'c2',
    arguments: '{"content":"要么改用 write / edit，要么贴输出（Set-Content、> 这类）"}',
  })
  assert.equal(textual.shellWrote, false)
})

test('rememberCall：命令行工具真写了文件，照样记上', () => {
  const cases = [
    ['pwsh', { command: 'Set-Content -Path note.txt -Value hi' }],
    ['dlt_run', { program: 'cmd.exe', args: ['/c', 'echo hi > note.txt'] }],
    ['bash', 'echo hi > note.txt'],
  ]
  for (const [name, args] of cases) {
    const states = new WeakMap()
    const state = stateFor(states, {})
    rememberCall(state, { name, callId: `c-${name}`, arguments: args })
    assert.equal(state.shellWrote, true, `${name} 写文件应该被记上`)
  }
})