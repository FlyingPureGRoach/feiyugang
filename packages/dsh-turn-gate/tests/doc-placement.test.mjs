/**
 * `lib/doc-placement.js` 的测试 —— 文档归属核验器。
 *
 * 只测一个接缝：`checkPlacement(filePath, content, rules)`。
 * 它是纯函数，不读文件系统、不读配置、不碰 ctx，所以这里不需要假 ctx。
 *
 * 打回时机、整轮一票、dryRun 那些在 `judge.test.mjs` 测（那是 S2 接缝）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { checkPlacement } from '../lib/doc-placement.js'

// 1.1 开缝：这一条只为坐实「测试能跑、模块能被 import」。
test('checkPlacement：正文干净时返回空数组', () => {
  const content = '# 交接\n\n这里只有正常的一段话，没有日期，也没有代码块。\n'
  assert.deepEqual(checkPlacement('交接.md', content), [])
})

// 1.2 R1 命中：交接.md 里出现一行「日期开头 + 完成态」的流水。
test('R1：交接.md 里日期开头的完成流水要被抓出来', () => {
  const content = [
    '# 交接',
    '',
    '- **2026-12-04** 修好了日志轮转，改成按大小切。',
    '',
    '## 待办',
  ].join('\n')
  const found = checkPlacement('交接.md', content)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R1')
  assert.equal(found[0].line, 3)
  // 1.5.2 起去向从「工作区变动记录.md」改成 logs/：旧结构废弃，流水按天进日志目录。
assert.equal(found[0].suggestedPath, 'logs/')
  assert.equal(found[0].level, 'block')
})

// 1.3 R1 只认行首：日期夹在句子中间不算流水。
test('R1：日期出现在行内时不算流水', () => {
  const content = '这条待办参考 **2026-12-04** 修好了日志轮转那次的结论。\n'
  assert.deepEqual(checkPlacement('交接.md', content), [])
})

// 1.4–1.6 R1 排除词：未来计划、否定句、条件句都不该被抓。
test('R1：日期开头的未来计划、否定句、条件句都要放行', () => {
  const cases = [
    '- **2026-12-04** 下次提交代码时检查配置',
    '- **2026-12-04** 不要改成旧版本',
    '- **2026-12-04** 修好之前先不要上线',
  ]
  for (const line of cases) {
    assert.deepEqual(checkPlacement('交接.md', `${line}\n`), [], `不该报：${line}`)
  }
})

// 1.7 R1 不查围栏代码块内：树里举例子写流水，是教学示例不是流水。
test('R1：围栏代码块里的流水示例要放行', () => {
  const content = [
    '知识树里举例写法：',
    '',
    '```markdown',
    '- **2026-12-03** 修好了某个问题',
    '```',
  ].join('\n')
  assert.deepEqual(checkPlacement('knowledge-trees/dsh-plugins/local-05.md', content), [])
})

// 1.8 R2：正文里**裸写**（不在行内反引号里）的完整 .NET 调用。
// 包进反引号算引述，裸写才算「这文件在教你照着敲」。
test('R2：AGENT.md 正文裸写的完整 .NET 调用要被抓出来', () => {
  const content = '读文件用 [System.IO.File]::ReadAllBytes($p) 这一句就够。\n'
  const found = checkPlacement('AGENT.md', content)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R2')
  assert.equal(found[0].line, 1)
  assert.equal(found[0].suggestedPath, 'knowledge-trees/')
})

// 1.9 R2：四行以上围栏块里出现绝对路径。
test('R2：四行以上围栏块里的绝对路径要被抓出来', () => {
  const content = [
    '# 项目',
    '',
    '```powershell',
    "$node = 'E:\\DeepSeek_haenrss_1\\runtime\\node.exe'",
    '& $node --version',
    '& $node tools\\x.mjs',
    'Write-Host done',
    '```',
  ].join('\n')
  const found = checkPlacement('AGENT.md', content)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'R2')
  assert.equal(found[0].suggestedPath, 'knowledge-trees/')
})

// 1.10 R2 行数门槛：三行块不算「一长段操作步骤」。
test('R2：不足四行的围栏块即使含绝对路径也放行', () => {
  const content = [
    '```powershell',
    "& 'E:\\DeepSeek\\node.exe' --version",
    'Write-Host done',
    '```',
  ].join('\n')
  assert.deepEqual(checkPlacement('AGENT.md', content), [])
})

// 1.11 R2 路径门槛：四行块但没有绝对路径，是正常代码示例。
test('R2：四行围栏块但没有绝对路径要放行', () => {
  const content = [
    '```js',
    'const a = 1',
    'const b = 2',
    'export const sum = a + b',
    '```',
  ].join('\n')
  assert.deepEqual(checkPlacement('AGENT.md', content), [])
})

// 1.12 R2 只认围栏块：四空格缩进块不查（`AGENT.md` 的「开新项目」就是这种）。
test('R2：四空格缩进块里的绝对路径要放行', () => {
  const content = [
    '铺好项目：',
    '',
    "    & 'E:\\DeepSeek_haenrss_1\\runtime\\node.exe' tools\\new-workspace.mjs x",
    "    & 'E:\\DeepSeek_haenrss_1\\runtime\\node.exe' tools\\new-workspace.mjs y",
    '',
  ].join('\n')
  assert.deepEqual(checkPlacement('AGENT.md', content), [])
})

// 1.13 R2 不解析行内反引号：引述一段路径不是「跟着敲的操作细节」。
test('R2：行内反引号里的绝对路径要放行', () => {
  const content = '那台机器上 node 在 `E:\\DeepSeek_haenrss_1\\runtime\\node.exe` 这里。\n'
  assert.deepEqual(checkPlacement('AGENT.md', content), [])
})

// 1.14 R1 只管真流水文件：hook 说明里写历史不算错位。
test('R1：hook 文件里写历史流水要放行', () => {
  const content = '- **2026-12-03** 重建了映射表\n'
  assert.deepEqual(checkPlacement('hooks/foo.md', content), [])
})

// 1.15 R2 不管社区约定文件：README 本来就该写怎么跑。
test('R2：根目录 README 里写排查步骤要放行', () => {
  const content = [
    '## 排查',
    '',
    '```powershell',
    "$node = 'E:\\DeepSeek_haenrss_1\\runtime\\node.exe'",
    '& $node --version',
    '& $node tools\\check.mjs',
    'Write-Host done',
    '```',
  ].join('\n')
  assert.deepEqual(checkPlacement('README.md', content), [])
})

// 2.1 豁免表：变动记录是流水账，写日期是它的职责。
test('豁免：工作区变动记录.md 写历史流水要放行', () => {
  const content = '- **2026-12-04** 把交接.md 瘦身到 4984 字符\n'
  assert.deepEqual(checkPlacement('工作区变动记录.md', content), [])
})

// 2.2 豁免表：一次性方案（specs/）不归文档纪律管。
test('豁免：specs 目录下写历史流水要放行', () => {
  const content = '- **2026-12-03** 定下四张票\n'
  assert.deepEqual(checkPlacement('specs/文档位置核验-工单.md', content), [])
})

// 2.3 豁免表：归档区（_archive_*）写历史要放行，绝对路径也要认。
test('豁免：_archive_ 归档区的绝对路径也要放行', () => {
  const content = '- **2026-12-03** 归档了一堆脚本\n'
  assert.deepEqual(checkPlacement('E:\\work\\demo\\_archive_temp\\x.md', content), [])
})

// 2.4 豁免表：开源镜像 feiyugang/ 的文档不查（它有自己的 README）。
test('豁免：feiyugang 镜像目录写历史流水要放行', () => {
  const content = '- **2026-12-03** 提交了 818952d\n'
  assert.deepEqual(checkPlacement('feiyugang/packages/dsh-turn-gate/NOTES.md', content), [])
})

// 2.5 只管 Markdown：txt / js 不查。
test('边界：非 .md 文件不查', () => {
  const content = '- **2026-12-03** 改成新版本\n'
  assert.deepEqual(checkPlacement('notes.txt', content), [])
  assert.deepEqual(checkPlacement('lib/index.js', content), [])
})

// 2.6 脏输入不许崩：空串、null、非数组规则都当「没意见」。
test('边界：空路径 / 空内容 / 坏规则都返回空数组且不抛', () => {
  assert.deepEqual(checkPlacement('', '- **2026-12-03** 修好'), [])
  assert.deepEqual(checkPlacement('AGENT.md', ''), [])
  assert.deepEqual(checkPlacement('AGENT.md', '- **2026-12-03** 修好', null), [])
  assert.deepEqual(checkPlacement('AGENT.md', '- **2026-12-03** 修好', [null, 42, {}, { type: 'line' }]), [])
})

// 2.7 规则不匹配本文件就当没这条规则。
test('边界：规则 files 不匹配本文件时不生效', () => {
  const content = '- **2026-12-03** 修好\n'
  const onlyNotes = [{
    id: 'R1',
    type: 'line',
    files: ['notes-guide.md'],
    verbs: ['修好'],
    excludes: [],
    codeBlock: 'skip',
    suggestedPath: '工作区变动记录.md',
    level: 'block',
  }]
  assert.deepEqual(checkPlacement('AGENT.md', content, onlyNotes), [])
})

// 2.8 未闭合围栏：脏文件不许崩，也不许把后面的真流水当成块内。
test('边界：未闭合的围栏块按到文件末尾算，划水行仍要被抓', () => {
  const content = [
    '```powershell',
    'Write-Host 开始',
    '```',
    '',
    '- **2026-12-03** 改成新版本',
    '',
  ].join('\n')
  const found = checkPlacement('交接.md', content)
  assert.equal(found.length, 1)
  assert.equal(found[0].line, 5)
})

// ── 3. 表格形态的历史流水（1.5.2）────────────────────────────────────────
// 缘起：毕业项目的交接.md 里有一张 24 行的「## 已完成」表，每行 `| 2026-11-21 | … |`。
// 旧判据只认行首 `- 日期` / `日期`，表格行首是竖线，**一处都没抓到**。
// 而且那张表里大半行不含完成态动词（「选题确认」「训练代码」），所以光加日期形态
// 还不够 —— 表格第一格是日期这个事实本身就是强信号，不再额外要求动词。

// 3.1 表格行首日期 → 命中（样例直接抄毕业项目的真实内容）
test('R1：表格第一格是日期就算流水，不要求行里有完成态动词', () => {
  const content = [
    '## 已完成',
    '',
    '| 日期 | 内容 | 产物 |',
    '|---|---|---|',
    '| 2026-11-21 | 选题确认 | 题目与导师信息记入 README |',
    '| 2026-11-24 | 训练代码 | src/：解码、字符表、数据、模型 |',
  ].join('\n')
  const found = checkPlacement('交接.md', content)
  assert.equal(found.length, 2)
  assert.deepEqual(found.map(item => item.line), [5, 6])
  assert.equal(found[0].rule, 'R1')
})

// 3.2 反例：表头、分隔线、日期不在第一格 —— 都不许报
test('R1 反例：表头 / 分隔线 / 日期在第二格 —— 都不算流水', () => {
  const content = [
    '| 日期 | 内容 | 产物 |',
    '|---|---|---|',
    '| 备注 | 2026-11-21 | 这条的日期不在第一格 |',
    '| 待定 | 见 2026-12-03 那条 |',
  ].join('\n')
  assert.deepEqual(checkPlacement('交接.md', content), [])
})

// 3.3 反例：表格行里有排除词就放行（将来时、否定句不该被打回）
test('R1 反例：表格行里出现排除词，即使第一格是日期也放行', () => {
  const content = [
    '| 2026-12-10 | 下次再定 | 还没开始 |',
    '| 2026-12-11 | 之前讨论过，是否要做 |',
  ].join('\n')
  assert.deepEqual(checkPlacement('交接.md', content), [])
})

// 3.4 判定出来的去处要指向 logs/，不再是旧的「工作区变动记录.md」
test('R1：历史流水的去向是 logs/，不是旧的 工作区变动记录.md', () => {
  const content = '- **2026-12-04** 改成新版本\n'
  const found = checkPlacement('交接.md', content)
  assert.equal(found.length, 1)
  assert.equal(found[0].suggestedPath, 'logs/')
})
