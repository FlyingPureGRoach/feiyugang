/**
 * 工作区简报（DSH 第三步干跑）测试。
 *
 * 干跑模式只生成并向 JSONL 记录「本来会注入什么」，provider 返回空串；
 * 只有显式 mode: 'on' 才真的把文字交给 systemPrompt.context。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import {
  DEFAULT_WORKSPACE_BRIEF,
  normalizeWorkspaceBrief,
  renderWorkspaceBrief,
} from '../lib/workspace-brief.js'

const DEFAULT_HANDOFF = [
  '# 交接',
  '',
  '## 现在做到哪',
  '- 底座已经接入',
  '- 正在做简报干跑',
  '',
  '## 自动状态',
  '> 自动生成区不该进简报',
  '',
  '## 下次先干',
  '| # | 活 | 状态 |',
  '|---|---|---|',
  '| 1 | 跑一周干跑看记录 | 待办 |',
  '| 2 | 已经做完的旧事 | 已完成 |',
  '',
  '## 常用命令',
  '- 这一节是给人看的，不进简报',
  '',
].join('\n')

function makeWorkspace(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tg-wbrief-'))
  mkdirSync(join(dir, '.workspace', 'cache'), { recursive: true })
  writeFileSync(join(dir, 'workspace.json'), JSON.stringify({ schemaVersion: 1, preset: 'all' }), 'utf8')
  writeFileSync(join(dir, '交接.md'), options.handoff ?? DEFAULT_HANDOFF, 'utf8')
  if (options.state !== null) {
    writeFileSync(join(dir, '.workspace', 'cache', 'state.json'), JSON.stringify(options.state ?? {
      schemaVersion: 1,
      verifiedAt: '2026-12-16T00:00:00.000Z',
      files: { 'AGENT.md': 'abc' },
    }), 'utf8')
  }
  if (options.tests !== null) {
    writeFileSync(join(dir, '.workspace', 'cache', 'tests.json'), JSON.stringify(options.tests ?? {
      finishedAt: '2026-12-16T00:00:00.000Z',
      exit: 0,
      failed: 0,
      passed: 10,
      files: {},
    }), 'utf8')
  }
  return dir
}

test('workspace-brief: 只带现在/下一步，丢掉已完成行与无关章节', () => {
  const dir = makeWorkspace()
  try {
    const text = renderWorkspaceBrief(dir)
    assert.match(text, /底座已经接入/)
    assert.match(text, /正在做简报干跑/)
    assert.match(text, /跑一周干跑看记录/)
    assert.doesNotMatch(text, /已经做完的旧事/)
    assert.doesNotMatch(text, /自动生成区/)
    assert.doesNotMatch(text, /常用命令/)
    assert.equal(text, renderWorkspaceBrief(dir), '同一份文件必须生成同一段文字')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace-brief: 不是工作区或文件缺失时返回空串，不抛错', () => {
  const plain = mkdtempSync(join(tmpdir(), 'tg-wbrief-plain-'))
  const broken = mkdtempSync(join(tmpdir(), 'tg-wbrief-broken-'))
  try {
    writeFileSync(join(plain, '交接.md'), DEFAULT_HANDOFF, 'utf8')
    assert.equal(renderWorkspaceBrief(plain), '')

    writeFileSync(join(broken, 'workspace.json'), '{bad json', 'utf8')
    assert.equal(renderWorkspaceBrief(broken), '')
    assert.equal(renderWorkspaceBrief(join(broken, 'does-not-exist')), '')
  } finally {
    rmSync(plain, { recursive: true, force: true })
    rmSync(broken, { recursive: true, force: true })
  }
})

test('workspace-brief: 内容再长也完整保留，不再按字数硬截断', () => {
  const handoff = [
    '# 交接',
    '## 现在做到哪',
    `- ${'很长'.repeat(200)}`,
    '## 下次先干',
    '- 下一步',
  ].join('\n')
  const dir = makeWorkspace({ handoff })
  try {
    const text = renderWorkspaceBrief(dir)
    assert.ok(text.length > 400, `应保留全文，实际 ${text.length} 字符`)
    assert.ok(text.includes('很长'.repeat(200)), '「现在」长句不能被剪短')
    assert.match(text, /下一步：下一步/)
    assert.equal(text, renderWorkspaceBrief(dir, { maxChars: 80 }), '旧配置里的 maxChars 不得再截字')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace-brief: 缓存缺失或测试失败时带提醒摘要', () => {
  const missing = makeWorkspace({ state: null, tests: null })
  const failing = makeWorkspace({
    tests: { finishedAt: '2026-12-16T00:00:00.000Z', exit: 1, failed: 2, passed: 8, files: {} },
  })
  const broken = makeWorkspace()
  try {
    const missingText = renderWorkspaceBrief(missing)
    assert.match(missingText, /还没有成功校验记录/)
    assert.match(missingText, /还没有测试快照/)

    const failingText = renderWorkspaceBrief(failing)
    assert.match(failingText, /最近测试未通过/)
    assert.match(failingText, /exit=1/)
    assert.match(failingText, /failed=2/)

    writeFileSync(join(broken, '.workspace', 'cache', 'tests.json'), '{oops', 'utf8')
    assert.match(renderWorkspaceBrief(broken), /测试快照无法解析/)
  } finally {
    rmSync(missing, { recursive: true, force: true })
    rmSync(failing, { recursive: true, force: true })
    rmSync(broken, { recursive: true, force: true })
  }
})

test('workspace-brief: 配置规范化守住模式与序号，旧 maxChars 不再生效', () => {
  assert.equal(DEFAULT_WORKSPACE_BRIEF.mode, 'dry-run')
  assert.equal(normalizeWorkspaceBrief(undefined).mode, 'dry-run')
  assert.equal(normalizeWorkspaceBrief({ mode: 'off' }).mode, 'off')
  assert.equal(normalizeWorkspaceBrief({ mode: 'on' }).mode, 'on')
  assert.equal(normalizeWorkspaceBrief({ mode: '乱写' }).mode, 'dry-run')
  assert.equal('maxChars' in DEFAULT_WORKSPACE_BRIEF, false)
  assert.equal('maxChars' in normalizeWorkspaceBrief({ maxChars: 80 }), false)
  assert.equal(normalizeWorkspaceBrief({ order: 'x' }).order, DEFAULT_WORKSPACE_BRIEF.order)
  assert.equal(normalizeWorkspaceBrief({ logPath: '  x.jsonl  ' }).logPath, 'x.jsonl')
})

function fakeHost({ root, withContext = true, workingDirectory } = {}) {
  const contexts = []
  const listeners = new Map()
  const session = { id: 'session-1' }
  const ctx = {
    logger: { debug() {}, info() {}, warn() {} },
    effect(fn) {
      return fn()
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
    get(name) {
      if (name !== 'systemPrompt') return undefined
      return {
        section() {
          return () => {}
        },
        ...(withContext
          ? {
              context(entry) {
                contexts.push(entry)
                return () => {}
              },
            }
          : {}),
      }
    },
    workingDirectory: workingDirectory ?? {
      get() {
        return root
      },
    },
  }
  function emit(name, ...args) {
    for (const fn of listeners.get(name) ?? []) fn(...args)
  }
  return { ctx, contexts, listeners, emit, session }
}

function readJsonLines(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
}

test('workspace-brief: 干跑只记录、不注入；同时记下 usage 供比较缓存', () => {
  const dir = makeWorkspace()
  const logPath = join(dir, 'workspace-brief.jsonl')
  const debugPath = join(dir, 'debug.log')
  try {
    const host = fakeHost({ root: dir })
    apply(host.ctx, {
      debugPath,
      recordEvidence: false,
      ledger: false,
      docLengthNotice: false,
      workspaceBrief: { mode: 'dry-run', logPath },
    })
    assert.equal(host.contexts.length, 1)
    assert.equal(host.contexts[0].name, 'workspace-brief')
    assert.equal(host.contexts[0].order, DEFAULT_WORKSPACE_BRIEF.order)

    const returned = host.contexts[0].text({ session: host.session })
    assert.equal(returned, '', '干跑必须返回空串，一个字都不能进上下文')
    const briefs = readJsonLines(logPath)
    assert.equal(briefs.length, 1)
    assert.equal(briefs[0].kind, 'brief')
    assert.equal(briefs[0].mode, 'dry-run')
    assert.equal(briefs[0].injected, false)
    assert.ok(briefs[0].chars > 0)
    assert.match(briefs[0].sha256, /^[0-9a-f]{16}$/)
    assert.equal(typeof briefs[0].durationMs, 'number')
    assert.match(briefs[0].text, /跑一周干跑看记录/)

    host.emit('session/event', host.session, {
      type: 'assistant/message',
      data: {
        turn: 1,
        usage: { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 20 },
        message: { content: [{ type: 'text', text: '完成' }] },
      },
    })
    const usage = readJsonLines(logPath).find(line => line.kind === 'usage')
    assert.ok(usage)
    assert.equal(usage.inputTokens, 100)
    assert.equal(usage.cacheReadTokens, 900)
    assert.equal(usage.outputTokens, 20)
    assert.equal(typeof usage.cacheHitRate, 'number')
    assert.equal(usage.cacheHitRate, 0.9)
    assert.equal(host.contexts[0].text({ session: host.session }).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace-brief: 显式 on 才真的返回文字；两次生成一致', () => {
  const dir = makeWorkspace()
  const logPath = join(dir, 'workspace-brief.jsonl')
  try {
    const host = fakeHost({ root: dir })
    apply(host.ctx, {
      debugPath: join(dir, 'debug.log'),
      recordEvidence: false,
      ledger: false,
      docLengthNotice: false,
      workspaceBrief: { mode: 'on', logPath },
    })
    const first = host.contexts[0].text({ session: host.session })
    const second = host.contexts[0].text({ session: host.session })
    assert.ok(first.length > 0)
    assert.equal(first, second)
    const records = readJsonLines(logPath).filter(line => line.kind === 'brief')
    assert.equal(records.length, 2)
    assert.equal(records[0].injected, true)
    assert.equal(records[0].sha256, records[1].sha256)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('workspace-brief: off 不注册；缺 systemPrompt.context 或取目录出错都不崩', () => {
  const dir = makeWorkspace()
  try {
    const offHost = fakeHost({ root: dir })
    apply(offHost.ctx, {
      debugPath: join(dir, 'debug.log'),
      recordEvidence: false,
      ledger: false,
      docLengthNotice: false,
      workspaceBrief: { mode: 'off', logPath: join(dir, 'off.jsonl') },
    })
    assert.equal(offHost.contexts.length, 0)
    assert.equal(existsSync(join(dir, 'off.jsonl')), false)

    const noContext = fakeHost({ root: dir, withContext: false })
    assert.doesNotThrow(() => apply(noContext.ctx, {
      debugPath: join(dir, 'debug2.log'),
      recordEvidence: false,
      ledger: false,
      docLengthNotice: false,
      workspaceBrief: { mode: 'on' },
    }))
    assert.equal(noContext.contexts.length, 0)

    const throwing = fakeHost({
      root: dir,
      workingDirectory: {
        get() {
          throw new Error('service gone')
        },
      },
    })
    apply(throwing.ctx, {
      debugPath: join(dir, 'debug3.log'),
      recordEvidence: false,
      ledger: false,
      docLengthNotice: false,
      workspaceBrief: { mode: 'on', logPath: join(dir, 'throw.jsonl') },
    })
    assert.equal(throwing.contexts[0].text({ session: throwing.session }), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
