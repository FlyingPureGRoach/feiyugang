/**
 * dsh-turn-gate 的测试。
 *
 * 两段：
 *   1. `lib/judge.js` —— 纯判定逻辑，逐个词表边界过一遍；
 *   2. `lib/index.js` —— 用一个假 ctx 把「会话事件 → 轮次收尾 → steer」整条链路跑通，
 *      重点验证「同一 turn 只打回一次」和「dryRun 只记不拦」。
 *
 * 之所以能这么测：lib/index.js 只 import `node:crypto` 与同目录 `./judge.js`，
 * 不 import cordis、不 import 任何裸包名，所以不需要装任何东西。
 *
 * 跑法（node 不在 PATH 上，用安装目录里那份）：
 *   & $node --test tests/
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  boundContextSummary,
  decide,
  DEFAULT_CONFIG,
  isVerificationCall,
  looksLikeClaim,
  normalizeConfig,
  renderNudge,
} from '../lib/judge.js'
import { apply, Config, inject, name } from '../lib/index.js'

// ---------------------------------------------------------------------------
// judge.js：宣称判定
// ---------------------------------------------------------------------------

test('looksLikeClaim：各种「我说完了」的说法都命中', () => {
  const claims = [
    '完成了',
    '搞定了，全部改完了。',
    '已经完成了，3 个文件都写好了',
    '修好了',
    '弄好了',
    '做好了',
    '改完了',
    '收工',
    '测试通过了',
    '跑通了',
    '这一版应该没问题，搞定了',
    '  搞定  ',
    // 2026-12-03：拿真实汇报文本试出来的三个漏词。前两句是我开头最常用的写法，
    // 「全过」在汇报测试结果时几乎每轮都出现，原先一条都认不出来。
    '又修完两件小事。',
    '现在补上了五个测试文件，61 条全过。',
    '196 条全绿。',
  ]
  for (const text of claims) {
    assert.equal(looksLikeClaim(text), true, `应判为宣称：${text}`)
  }
})

test('looksLikeClaim：「修完 A 再修 B」这种计划句会被认成宣称 —— 已知代价，方向可接受', () => {
  // 加「修完」这个词的代价：它没法区分「已经修完了」和「先把 a 修完再修 b」。
  // 排除词里有「后再」但没有单独的「再」，而分句只在 。！？； 和换行处切，逗号不切 ——
  // 所以「已经修完了，再跑一次测试」也是一句，加「再」会把真宣言一起挡掉。
  // 权衡：误判的后果是门禁多问一句，漏判的后果是整个功能失效。这里接受前者。
  assert.equal(looksLikeClaim('把 a.js 修完再修 b.js。'), true)
})

test('looksLikeClaim：疑问句不算宣称', () => {
  const questions = [
    '要现在完成吗？',
    '是否已经完成？',
    '完成了吗',
    '能不能算完成',
    '要不要现在收工？',
    '这样可以吗?',
  ]
  for (const text of questions) {
    assert.equal(looksLikeClaim(text), false, `疑问不该判为宣称：${text}`)
  }
})

test('looksLikeClaim：否定说法不算宣称', () => {
  const negatives = [
    '还没完成',
    '没有完成，差一步',
    '未完成',
    '这个不能算完成',
    '没搞定',
    '跑不通',
    '没通过',
    '失败了',
    '还没修好',
  ]
  for (const text of negatives) {
    assert.equal(looksLikeClaim(text), false, `否定不该判为宣称：${text}`)
  }
})

test('looksLikeClaim：将来时与条件句不算宣称', () => {
  const futures = [
    '完成之前先备份',
    '完成后再告诉你',
    '改完了再说',
    '稍等我修好',
    '准备好就收工',
    '如果通过了就合并',
  ]
  for (const text of futures) {
    assert.equal(looksLikeClaim(text), false, `将来/条件不该判为宣称：${text}`)
  }
})

test('looksLikeClaim：说了「接下来有两种可能」但结尾是搞定了，仍算宣称', () => {
  // 2026-12-01 的真实误杀：这句话被判成非宣称，该拦的回合一条日志都没留。
  // 原因是排除表里有「接下来」。后来把那两个词删了，这条守着别再回来。
  const text = '能，这一回合就是最后一次。接下来两种可能：要么它把我打回来，要么什么都没有。搞定了。'
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：已知漏判 —— 「接下来我会搞定它」会被当成宣称', () => {
  // 删「接下来」「下一步」的代价。留着这条测试是为了记着：这里不是没想到，
  // 是想过之后选的 —— 宁可漏判，不可误杀。
  assert.equal(looksLikeClaim('接下来我会搞定它'), true)
})

// ——— 只看收尾段（2026-12-01 审计 turn 71 误拦之后改的判法） ———

test('looksLikeClaim：中间段讲过程、收尾段说「搞定了」→ 算宣称', () => {
  // 收窄到收尾段之后，正路必须还能认出来：中间讲过程，结尾一句完成。
  const text = [
    '先把两个 skill 的分工捋了一遍：一个负责扫，一个负责归档。',
    '索引也重建了，慢查询从 2.1 秒降到 0.3 秒。',
    '搞定了。',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：只有中间某句命中、收尾段是寒暄 → 不算宣称（turn 71 的形状）', () => {
  // 2026-12-01 审计里那唯一一次误拦：90 字原文讲两个 skill 怎么分工，一个完成声明都
  // 没有，只因中间那句带了个命中词就判成宣称。按旧的「整篇逐句」判法这条是 true ——
  // 这个用例守的就是它别再回去。
  const text = [
    '两个 skill 的分工是这样：`code-review` 管按标准查，`tdd` 管先写测试，扫目录那段已经搞定了。',
    '还有什么要我做的吗？',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), false)
})

test('looksLikeClaim：开头说「都改完了」、收尾是条件句 → 算宣称', () => {
  // 2026-12-03 改判法之前这条算「不算宣称」，理由是收尾段是条件句。
  // 但开头那句「三个文件都改完了」本身就是完成陈述 —— 该问的不是「收尾怎么说」，
  // 而是「你到底验没验」。所以现在认它为宣称。
  const text = [
    '三个文件都改完了。',
    '如果通过了就合并。',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：收尾段「接下来两种可能……搞定了」→ 算宣称（跨句不误杀）', () => {
  // 跨句判的老坑：`接下来` 曾在排除表里，把同一句里的「搞定了」一起挡掉了。
  // 现在只看收尾段，段内仍按句判 —— 中间段怎么讲都不影响这一句命中。
  const text = [
    '把它上线以来的 30 轮判定都过了一遍：1 次误拦、2 次该拦没拦。',
    '接下来两种可能：要么它把我打回来，要么什么都没有。搞定了。',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：完成声明在前一段、收尾只是寒暄 → 现在能认出来了', () => {
  // 2026-12-03 之前这里叫「已知漏判」，钉着「宁可漏判、不可误杀」那个取舍。
  // 后来实测：24 个回合里只有 3 个被判成宣称，而我几乎每轮都说「搞定啦」——
  // 等于门禁从来没被触发过，那这个功能就是空的。现在倒数第二段也算宣称。
  const text = [
    '全部改完了，测试也跑过 63 项全绿。',
    '还有什么要我做的吗？',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：「结论在前 + 过程 + 末尾提问」的真实汇报形状 → 算宣称', () => {
  // 2026-12-03 实测出来的形状，也是我自己最常用的写法：
  // 第一段先说「搞定啦」，中间摆证据，最后一句问要不要继续。
  // 改判法前这条是 false，意味着门禁在这个形状上彻底失灵。
  const text = [
    '搞定啦——C 场景真机验过了，1.4.9 确实管用。',
    '我这轮用命令行写了个 note.txt，不跑任何测试就说做完了，门禁当场把我拦住。',
    '交接.md 也一起理干净了，全文只剩两处「还没重启」。',
    '接下来是第②步。要不要我先干第③步？',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), true)
})

test('looksLikeClaim：开头那段带冒号（在解释分工）→ 仍然不算宣称', () => {
  // 开头段加「冒号」这道门槛，就是为了挡住这一类：讲的是分工，不是宣告完成。
  const text = [
    '两个 skill 的分工是这样：A 管查、B 管写，扫目录那段已经搞定了。',
    '还有什么要我做的吗？',
  ].join('\n\n')
  assert.equal(looksLikeClaim(text), false)
})

test('looksLikeClaim：没说完成就是没说完成', () => {
  const plain = [
    '',
    '   ',
    '我先看一下代码',
    '好啦，晚安', // 含「好」但不含「好了」——不靠单字匹配
    '好的，我继续读文件',
  ]
  for (const text of plain) {
    assert.equal(looksLikeClaim(text), false, `不该判为宣称：${JSON.stringify(text)}`)
  }
})

test('looksLikeClaim：非字符串输入一律 false', () => {
  for (const value of [null, undefined, 0, 123, {}, [], true]) {
    assert.equal(looksLikeClaim(value), false, `非字符串应返回 false：${String(value)}`)
  }
})

test('looksLikeClaim：「没做完」不算宣称 —— 否定词紧贴在 claim 词前面', () => {
  // 2026-12-03 的 turn=72 真机事故：开头写着「没做完。升级那部分完了，接手干活那部分还没开始。」
  // 判定却记成「宣称完成」。原因是否定词表枚举了「没完成」「没搞定」，偏偏没有「没做完」。
  const texts = [
    '没做完。',
    '这个还没做完，别高兴太早。',
    '未做完，等下继续。',
    '**没做完。**',
  ]
  for (const text of texts) {
    assert.equal(looksLikeClaim(text), false, `否定不该判为宣称：${text}`)
  }
})

test('looksLikeClaim：表格里的「✅ 完成」不算宣称 —— 表格是清单，不是叙述', () => {
  // turn=72 那条真正的元凶：段末表格里有「| ✅ 完成 | 第 1 步 skill… |」，
  // 被判成「说了完成」。表格只该当清单看。
  const text = [
    '**没做完。升级那部分完了，接手干活那部分还没开始。**',
    '',
    '表里八行，掰开来是这样：',
    '',
    '| 状态 | 事 |',
    '|---|---|',
    '| ✅ 完成 | 第 1 步 skill 39→17 |',
    '| ❌ 没开工 | 任务树 |',
  ].join('\n')
  assert.equal(looksLikeClaim(text), false, '表格里的完成标记不该算宣称')
})

test('looksLikeClaim：「没问题，搞定了」仍算宣称 —— 否定不跨标点', () => {
  // 反向防线：上一条改了否定判断，别把「没问题」里的「没」当成否定「搞定」。
  for (const text of ['没问题，搞定了。', '没毛病，全过了。', '不用改了，搞定了。']) {
    assert.equal(looksLikeClaim(text), true, `不该因为否定判断被误杀：${text}`)
  }
})

// ---------------------------------------------------------------------------
// judge.js：验证动作判定
// ---------------------------------------------------------------------------

test('isVerificationCall：命令类工具算验证', () => {
  for (const tool of ['pwsh', 'dlt_run', 'dlt_build']) {
    assert.equal(isVerificationCall(tool), true, `${tool} 应算验证`)
  }
})

test('isVerificationCall：纯读取与写文件都不算验证', () => {
  for (const tool of ['read', 'glob', 'grep', 'write', 'edit', 'apply_patch', 'web_search']) {
    assert.equal(isVerificationCall(tool), false, `${tool} 不该算验证`)
  }
})

test('isVerificationCall：可自定义清单，坏输入不抛', () => {
  assert.equal(isVerificationCall('my_checker', ['my_checker']), true)
  assert.equal(isVerificationCall('pwsh', ['my_checker']), false)
  for (const value of [null, undefined, '', 0, {}, []]) {
    assert.equal(isVerificationCall(value), false)
  }
})

// ---------------------------------------------------------------------------
// judge.js：该干什么
// ---------------------------------------------------------------------------

test('decide：改了文件、宣称完成又没验证，且没打回过 → nudge', () => {
  const verdict = decide({
    claim: true, verified: false, alreadyNudged: false, enabled: true, dryRun: false,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'nudge')
})

test('decide：dryRun 下只记日志', () => {
  const verdict = decide({
    claim: true, verified: false, alreadyNudged: false, enabled: true, dryRun: true,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'log-only')
})

test('decide：同一 turn 已经打回过就放过（防死循环）', () => {
  const verdict = decide({
    claim: true, verified: false, alreadyNudged: true, enabled: true, dryRun: false,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'pass')
})

test('decide：强验证过了就放过', () => {
  const verdict = decide({
    claim: true, verified: true, strongVerified: true, alreadyNudged: false, enabled: true, dryRun: false,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'pass')
})

test('decide：改过代码、只跑了个看一眼的命令 → 打回（2026-12-03 补的洞）', () => {
  const verdict = decide({
    claim: true, verified: true, strongVerified: false, alreadyNudged: false, enabled: true, dryRun: false,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'nudge')
})

test('decide：命令行里用 Set-Content 写了文件 → 不能当「没改过」放过（2026-12-03 补的洞）', () => {
  const verdict = decide({
    claim: true, verified: false, strongVerified: false, shellWrote: true, alreadyNudged: false,
    enabled: true, dryRun: false, changedFiles: [],
  })
  assert.equal(verdict, 'nudge')
})

test('decide：命令行写文件、写文件那条命令自己算「跑过」→ 仍然打回（验收 C 撞到的漏洞）', () => {
  // 真机那回合：`verified=true`（Set-Content 那条 pwsh 执行成功）、`strongVerified=false`、
  // `shellWrote=true`、`changedFiles=[]` —— 三条凑一起被判成了 pass。
  const verdict = decide({
    claim: true, verified: true, strongVerified: false, shellWrote: true, alreadyNudged: false,
    enabled: true, dryRun: false, changedFiles: [],
  })
  assert.equal(verdict, 'nudge')
})

test('decide：命令行写文件 + 另跑了一条强验证 → 放过', () => {
  const verdict = decide({
    claim: true, verified: true, strongVerified: true, shellWrote: true, alreadyNudged: false,
    enabled: true, dryRun: false, changedFiles: [],
  })
  assert.equal(verdict, 'pass')
})

test('decide：一个文件都没改，说了完成也只是汇报 → 放过', () => {
  const verdict = decide({
    claim: true, verified: false, alreadyNudged: false, enabled: true, dryRun: false,
    changedFiles: [],
  })
  assert.equal(verdict, 'pass')
})

test('decide：没传 changedFiles 时按「没改文件」处理，不许冤枉人', () => {
  assert.equal(decide({ claim: true, verified: false, alreadyNudged: false, enabled: true, dryRun: false }), 'pass')
})

test('decide：没宣称就放过', () => {
  const verdict = decide({ claim: false, verified: false, alreadyNudged: false, enabled: true, dryRun: false })
  assert.equal(verdict, 'pass')
})

test('decide：enabled=false 全放过，即使其他条件都指向拦截', () => {
  const verdict = decide({
    claim: true, verified: false, alreadyNudged: false, enabled: false, dryRun: false,
    changedFiles: ['src/a.js'],
  })
  assert.equal(verdict, 'pass')
})

test('decide：空输入不抛，按放过处理', () => {
  assert.equal(decide(undefined), 'pass')
  assert.equal(decide({}), 'pass')
  assert.equal(decide(null), 'pass')
})

// ---------------------------------------------------------------------------
// judge.js：配置与文案
// ---------------------------------------------------------------------------

test('normalizeConfig：缺省时 dryRun 必须为 true（安全默认）', () => {
  const settings = normalizeConfig(undefined)
  assert.equal(settings.enabled, true)
  assert.equal(settings.dryRun, true)
  assert.deepEqual(settings.verificationTools, [...DEFAULT_CONFIG.verificationTools])
  assert.equal(typeof settings.nudgeText, 'string')
  assert.ok(settings.nudgeText.length > 0)
})

test('normalizeConfig：显式关闭 dryRun 才真的关', () => {
  assert.equal(normalizeConfig({ dryRun: false }).dryRun, false)
  assert.equal(normalizeConfig({ dryRun: 0 }).dryRun, false)
  assert.equal(normalizeConfig({ dryRun: true }).dryRun, true)
})

test('normalizeConfig：工具清单过滤坏项，空了回默认', () => {
  assert.deepEqual(normalizeConfig({ verificationTools: ['x', '', 3, null] }).verificationTools, ['x'])
  assert.deepEqual(normalizeConfig({ verificationTools: [] }).verificationTools, [...DEFAULT_CONFIG.verificationTools])
  assert.deepEqual(normalizeConfig({ verificationTools: 'pwsh' }).verificationTools, [...DEFAULT_CONFIG.verificationTools])
})

test('normalizeConfig：空白话术回默认', () => {
  assert.equal(normalizeConfig({ nudgeText: '   ' }).nudgeText, DEFAULT_CONFIG.nudgeText)
  assert.equal(normalizeConfig({ nudgeText: '自己说清楚' }).nudgeText, '自己说清楚')
})

test('boundContextSummary：超过 120 字符就截断补省略号', () => {
  const short = '短摘要'
  assert.equal(boundContextSummary(short), short)
  const long = 'x'.repeat(200)
  const bounded = boundContextSummary(long)
  assert.equal(bounded.length, 120)
  assert.ok(bounded.endsWith('…'))
})

test('renderNudge：说清轮次和这回合实际调过什么', () => {
  const settings = normalizeConfig({ nudgeText: '把验证贴出来' })
  const text = renderNudge(settings, { turn: 7, tools: ['read', 'grep'] })
  assert.ok(text.includes('把验证贴出来'))
  assert.ok(text.includes('turn=7'))
  assert.ok(text.includes('read, grep'))
  assert.ok(renderNudge(settings, { turn: 7, tools: [] }).includes('无'))
})

test('Config 导出成 standard-schema 形状（cordis 只认这个）', () => {
  assert.equal(typeof Config['~standard'].validate, 'function')
  const result = Config['~standard'].validate({ dryRun: false })
  assert.equal('then' in result, false, '不能是 Promise，cordis 会抛 Async config validation')
  assert.equal(result.issues, undefined)
  assert.equal(result.value.dryRun, false)
})

test('插件导出 name / inject', () => {
  assert.equal(name, 'turn-gate')
  // 只要 workingDirectory：拿来算会话目录、好从这里向上找项目账本。
  assert.deepEqual(inject, ['workingDirectory'])
})

// ---------------------------------------------------------------------------
// index.js：整条链路（假 ctx）
// ---------------------------------------------------------------------------

/**
 * 造一个假宿主：只实现本插件真正用到的两个能力 —— `ctx.on` 与 `ctx.logger`。
 * @param {object} config - 插件配置。
 * @returns {object} 测试夹具。
 */
function createHarness(config) {
  const handlers = new Map()
  const logs = []
  const steers = []
  const session = { id: 'session-1' }
  const agent = {
    session,
    steer(message) {
      steers.push(message)
    },
  }
  const logger = {
    debug: (...args) => logs.push(['debug', ...args]),
    info: (...args) => logs.push(['info', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
  }
  const ctx = {
    logger,
    on(type, handler) {
      handlers.set(type, handler)
    },
  }
  // `recordEvidence: false` 是故意的：这个文件只测判定，不测落盘。1.0.1 起插件改成
  // 「每轮收尾都写一行」，不关掉的话跑一遍测试就往主人真实的
  // `C:\Users\user\.dsh\turn-gate.jsonl` 里灌十几行假记录，把审计样本搞脏。
  // 落盘那一环由 `tests\evidence.test.mjs` 用临时目录独占着测。
  //
  // `debugPath` 同理，而且更狠：不传就按默认算成真机 `~/.dsh/turn-gate-debug.log`，
  // 2026-12-03 那 262KB 就是这么灌出来的。这里给它一个一次性的临时落点。
  apply(ctx, {
    recordEvidence: false,
    debugPath: join(mkdtempSync(join(tmpdir(), 'turn-gate-log-')), 'debug.log'),
    ...config,
  })

  const emit = (event) => handlers.get('session/event')?.(session, event)
  const stop = (turn) => handlers.get('agent/turn-stopping')?.({ agent, turn, signal: new AbortController().signal })

  return { handlers, logs, steers, session, agent, emit, stop }
}

/** `turn/start` 事件。 */
function turnStart(turn) {
  return { type: 'turn/start', data: { turn } }
}

/** `assistant/message` 事件（只要文本块）。 */
function assistantSay(turn, text) {
  return {
    type: 'assistant/message',
    data: {
      turn,
      step: 1,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      stream: [],
    },
  }
}

/** `tool/call` 事件。`argsJson` 给需要看参数的工具（如 write/edit）用。 */
function toolCall(turn, callId, toolName, argsJson = '{}') {
  return { type: 'tool/call', data: { turn, step: 1, callId, name: toolName, arguments: argsJson } }
}

/** 造一次「改了文件」的写入调用，配合 `toolResult` 用。 */
function wroteFile(turn, callId, filePath = 'src/a.js') {
  return toolCall(turn, callId, 'write', JSON.stringify({ file_path: filePath, content: '// x\n' }))
}

/** `tool/result` 事件。 */
function toolResult(turn, callId, { isError = false } = {}) {
  return {
    type: 'tool/result',
    data: {
      turn,
      step: 1,
      message: { role: 'tool', toolCallId: callId, content: [], isError },
    },
  }
}

test('链路：宣称完成却没跑命令 → 真打回一次，消息形状正确', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(assistantSay(1, '已经完成了，三个文件都改好了。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, '应打回一次')
  const message = harness.steers[0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length > 0)
  assert.equal(message.content[0].type, 'text')
  assert.ok(message.content[0].text.includes('没留下能证明'))
  assert.equal(message.source.kind, 'turn-gate')
  assert.equal(message.source.form, 'notice')
  assert.equal(typeof message.source.summary, 'string')
})

test('链路：同一个 turn 最多打回一次，第二次必须放过', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(assistantSay(1, '搞定了'))
  await harness.stop(1)
  await harness.stop(1)
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, '同 turn 重复触发也只打回一次')
})

test('链路：换到下一个 turn 可以重新打回', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(assistantSay(1, '搞定了'))
  await harness.stop(1)

  harness.emit(turnStart(2))
  harness.emit(wroteFile(2, 'w2', 'src/b.js'))
  harness.emit(toolResult(2, 'w2'))
  harness.emit(assistantSay(2, '这次真的完成了'))
  await harness.stop(2)

  assert.equal(harness.steers.length, 2)
})

test('链路：dryRun 只记日志，不 steer', async () => {
  const harness = createHarness({ enabled: true, dryRun: true })

  harness.emit(turnStart(1))
  harness.emit(assistantSay(1, '完成了'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 0, 'dryRun 下不能 steer')
  const hits = harness.logs.filter(([level]) => level === 'info')
  assert.ok(hits.some(([, ...rest]) => String(rest[0]).includes('dryRun')), '应留下 dryRun 日志')
})

test('链路：enabled=false 直接不装监听器', async () => {
  const harness = createHarness({ enabled: false })

  assert.equal(harness.handlers.size, 0, '禁用时不该监听任何事件')
})

test('链路：本回合跑过 pwsh 就放过', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(toolCall(1, 'c1', 'pwsh'))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(assistantSay(1, '完成了，测试全绿。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 0)
})

test('链路：只跑了看一眼的命令，打回文案不许说「没跑任何命令」', async () => {
  // 12-03 18:39 真机撞到的：那回合明明调了两条 pwsh（列目录、读账本），
  // 打回消息却写「这回合没跑任何命令」——一句话把模型干过的事说错了，比不说还糟。
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'c1'))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(toolCall(1, 'c2', 'pwsh', JSON.stringify({ command: 'Get-ChildItem' })))
  harness.emit(toolResult(1, 'c2'))
  harness.emit(assistantSay(1, '改完了。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, '改了代码又只跑只读命令，应打回')
  const text = harness.steers[0].content[0].text
  assert.ok(!text.includes('没跑任何命令'), '它跑了命令，不能说没跑')
  assert.ok(text.includes('没留下能证明'), '要说清是没留下能证明验过的证据')
  assert.ok(text.includes('看不出在检查什么'), '要指出跑的命令不算验证')
})

test('链路：命令行写文件、又说自己改完了 → 打回，并说清门禁看不见那个文件', async () => {
  // 验收 C：`Set-Content` 那条命令既是「动过东西」又是「跑过 pwsh」，
  // 1.4.8 之前会被当成验过了，且打回时也不解释。
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(toolCall(1, 'c1', 'pwsh', JSON.stringify({ command: "Set-Content -Path note.txt -Value 'x'" })))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(assistantSay(1, '改完了。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, '命令行写文件又只跑这一条，应打回')
  const text = harness.steers[0].content[0].text
  assert.ok(text.includes('命令行里写了文件'), '要说清门禁看不见命令行写的那个文件')
})

test('链路：dlt_run 带着 cmd 写文件 → 打回，不能当成验过了', async () => {
  // 2026-12-03 晚补的洞：`looksLikeShellWrite` 原先只在 toolName === 'pwsh' 时生效，
  // 可 `dlt_run` 一样能跑 `cmd.exe /c echo x > y`。那样写文件既不进 changedFiles、
  // 也不算 shellWrote，于是「这一轮跑过一次 dlt_run」就把它当验证放过了 —— 和验收 C 一个形状。
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(toolCall(1, 'c1', 'dlt_run', JSON.stringify({
    env: 'cmd',
    program: 'cmd.exe',
    args: ['/c', 'echo hello > note.txt'],
  })))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(assistantSay(1, '改完了。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, 'dlt_run 写文件又只说完成，应打回')
  assert.ok(
    harness.steers[0].content[0].text.includes('命令行里写了文件'),
    '要说清门禁看不见命令行写的那个文件',
  )
})

test('链路：dlt_run 跑测试（强验证）→ 放过，别把工具名当唯一判据', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(toolCall(1, 'c1', 'dlt_run', JSON.stringify({
    env: 'node',
    program: 'node',
    args: ['--test', 'tests/demo.test.mjs'],
  })))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(assistantSay(1, '改完了，测试也过了。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 0, '跑了测试就是验过了，不该打回')
})

test('链路：命令跑了但报了错，不算验证，照样打回', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(toolCall(1, 'c1', 'pwsh'))
  harness.emit(toolResult(1, 'c1', { isError: true }))
  harness.emit(assistantSay(1, '跑通了'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1)
})

test('链路：只读了文件不算验证，照样打回', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(toolCall(1, 'c1', 'read'))
  harness.emit(toolResult(1, 'c1'))
  harness.emit(toolCall(1, 'c2', 'grep'))
  harness.emit(toolResult(1, 'c2'))
  harness.emit(assistantSay(1, '看完了，改完了'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 1)
})

test('链路：没说完成就不打回', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(assistantSay(1, '我先看看这个文件，接下来准备改。'))
  await harness.stop(1)

  assert.equal(harness.steers.length, 0)
})

test('链路：最后一条 assistant 文本没有文字块时，沿用上一条有字的', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(assistantSay(1, '全部完成了'))
  harness.emit({
    type: 'assistant/message',
    data: { turn: 1, step: 2, message: { role: 'assistant', content: [] }, stream: [] },
  })
  await harness.stop(1)

  assert.equal(harness.steers.length, 1, '空文本步不该抹掉上一条宣称')
})

test('链路：新 turn 会清空上一回合的验证记录', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(turnStart(1))
  harness.emit(toolCall(1, 'c1', 'pwsh'))
  harness.emit(toolResult(1, 'c1'))
  await harness.stop(1)

  // 第 2 回合一件命令都没跑，只改了文件、看了文件
  harness.emit(turnStart(2))
  harness.emit(wroteFile(2, 'w2', 'src/b.js'))
  harness.emit(toolResult(2, 'w2'))
  harness.emit(toolCall(2, 'c2', 'read'))
  harness.emit(toolResult(2, 'c2'))
  harness.emit(assistantSay(2, '改完了'))
  await harness.stop(2)

  assert.equal(harness.steers.length, 1, '第 2 回合没有验证，应被打回')
})

test('链路：没收到过任何会话事件时收尾不崩、也不打回', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  await harness.stop(1)
  assert.equal(harness.steers.length, 0)
})

test('链路：坏事件不会把插件搞崩', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })

  harness.emit(null)
  harness.emit({ type: 'turn/start' })
  harness.emit({ type: 'assistant/message', data: { turn: 1, message: null } })
  harness.emit({ type: 'tool/call', data: { turn: 1, name: null } })
  harness.emit({ type: 'tool/result', data: { turn: 1, message: {} } })

  await harness.stop(1)
  assert.equal(harness.steers.length, 0)
})

test('链路：steer 抛错也不会让轮次收尾崩掉', async () => {
  const harness = createHarness({ enabled: true, dryRun: false })
  harness.agent.steer = () => {
    throw new Error('steer 炸了')
  }

  harness.emit(turnStart(1))
  // 必须先改个文件：`decide()` 遇到「一个文件都没改」直接放过，根本走不到 steer，
  // 这条测试就永远测不到它声称要测的东西（1.0.1 之前它靠「证据写盘失败」那条 warn
  // 意外通过 —— 假通过，顺手修掉）。
  harness.emit(wroteFile(1, 'w1'))
  harness.emit(toolResult(1, 'w1'))
  harness.emit(assistantSay(1, '完成了'))

  await assert.doesNotReject(() => harness.stop(1))
  const warns = harness.logs.filter(([level]) => level === 'warn')
  assert.ok(warns.length >= 1, '异常应被记录下来而不是抛出去')
  assert.ok(
    warns.some(([, message]) => String(message).includes('打回流程出错')),
    '要指明是打回流程出的错，别混进别处的 warn',
  )
})
