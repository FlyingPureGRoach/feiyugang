/**
 * 「验证对象要对得上」的测试。
 *
 * 缘起（2026-12-02 retro P0）：我在一回合里把 `AGENT.md` 的某一节改掉了，
 * 结尾说「砍成 6 行，已经写进去了」。下一回合我 grep 才发现——那节根本没落地，
 * 我描述了它、但没有真的写。turn-gate 当时放过了我，因为那回合跑过 `pwsh` 查 BOM，
 * `verified = true`。
 *
 * 病根：**「跑过命令」不等于「验了被声明的那个东西」**。我要验的是「文件里到底有没有那段」，
 * 而跑的是另一件事。这一组测试把「验证对象要对得上」钉死：
 *
 *   - 改过文件 → 必须有 read / grep 命中**同一个路径**，才算回头看过
 *   - 改的是代码文件 → read 回来仍然不够，必须真跑命令（读一眼证明不了它能跑）
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  collectCheckedTargets,
  verifiedSameTarget,
  decide,
  deriveStatus,
} from '../lib/judge.js'

/** 拼一条工具调用。`args` 可以是对象也可以是 JSON 字符串，两种都要认。 */
function call(name, args) {
  return { name, arguments: args }
}

describe('collectCheckedTargets：认出 read / grep 摸过哪些路径', () => {
  it('read 的 file_path 会被收进来', () => {
    const calls = [call('read', { file_path: 'E:\\a\\AGENT.md' })]
    assert.deepEqual(collectCheckedTargets(calls), ['E:\\a\\AGENT.md'])
  })

  it('grep 的 path 会被收进来', () => {
    const calls = [call('grep', { pattern: 'x', path: 'E:\\a\\b.mjs' })]
    assert.deepEqual(collectCheckedTargets(calls), ['E:\\a\\b.mjs'])
  })

  it('write / edit 不算「看过」，那是改过', () => {
    const calls = [call('write', { file_path: 'E:\\a\\x.md' })]
    assert.deepEqual(collectCheckedTargets(calls), [])
  })

  it('JSON 字符串形态的 arguments 也要认', () => {
    const calls = [call('read', '{"file_path":"E:\\\\a\\\\y.md"}')]
    assert.deepEqual(collectCheckedTargets(calls), ['E:\\a\\y.md'])
  })

  it('坏输入不抛：null、非数组、缺参数', () => {
    assert.deepEqual(collectCheckedTargets(null), [])
    assert.deepEqual(collectCheckedTargets('x'), [])
    assert.deepEqual(collectCheckedTargets([null, 42, {}]), [])
    assert.deepEqual(collectCheckedTargets([call('read', {})]), [])
  })
})

describe('verifiedSameTarget：路径要真对上，大小写和斜杠都不能绊倒', () => {
  it('完全一致算对上', () => {
    const checked = ['E:\\a\\AGENT.md']
    assert.equal(verifiedSameTarget(checked, ['E:\\a\\AGENT.md']), true)
  })

  it('大小写不同仍然算（Windows 路径不分大小写）', () => {
    const checked = ['E:\\A\\agent.MD']
    assert.equal(verifiedSameTarget(checked, ['e:\\a\\AGENT.md']), true)
  })

  it('正反斜杠不同仍然算', () => {
    const checked = ['E:/a/AGENT.md']
    assert.equal(verifiedSameTarget(checked, ['E:\\a\\AGENT.md']), true)
  })

  it('看过的是别的文件，不算', () => {
    const checked = ['E:\\a\\OTHER.md']
    assert.equal(verifiedSameTarget(checked, ['E:\\a\\AGENT.md']), false)
  })

  it('一个都没看过，不算', () => {
    assert.equal(verifiedSameTarget([], ['E:\\a\\AGENT.md']), false)
  })
})

describe('decide：改了文件又宣称完成，必须有对得上的验证', () => {
  const base = { claim: true, alreadyNudged: false, enabled: true, dryRun: false }

  it('改了文件、read 回来、宣称完成 → 放过', () => {
    const verdict = decide({
      ...base,
      changedFiles: ['E:\\a\\AGENT.md'],
      verified: false,
      sameTargetChecked: true,
    })
    assert.equal(verdict, 'pass')
  })

  it('改了文件、跑过强验证、宣称完成 → 放过', () => {
    const verdict = decide({
      ...base,
      changedFiles: ['E:\\a\\x.js'],
      verified: true,
      strongVerified: true,
      sameTargetChecked: false,
    })
    assert.equal(verdict, 'pass')
  })

  it('改了文件、只跑了个看一眼的命令 → 打回（2026-12-03 起不再算数）', () => {
    const verdict = decide({
      ...base,
      changedFiles: ['E:\\a\\x.js'],
      verified: true,
      strongVerified: false,
      sameTargetChecked: false,
    })
    assert.equal(verdict, 'nudge')
  })

  it('改了文件、没跑命令、也没回头读 → 打回', () => {
    const verdict = decide({
      ...base,
      changedFiles: ['E:\\a\\AGENT.md'],
      verified: false,
      sameTargetChecked: false,
    })
    assert.equal(verdict, 'nudge')
  })

  it('同一个 turn 已经打过一次，第二次放过', () => {
    const verdict = decide({
      ...base,
      changedFiles: ['E:\\a\\AGENT.md'],
      verified: false,
      sameTargetChecked: false,
      alreadyNudged: true,
    })
    assert.equal(verdict, 'pass')
  })
})

describe('deriveStatus：改过代码的回合，读回来也仍然不算验过', () => {
  it('只改了文档、没验证 → UNVERIFIED', () => {
    assert.equal(deriveStatus({ changedFiles: ['E:\\a\\x.md'], verifications: [] }), 'UNVERIFIED')
  })

  it('只改了文档、回头读过 → PASS', () => {
    const status = deriveStatus({
      changedFiles: ['E:\\a\\x.md'],
      verifications: [],
      sameTargetChecked: true,
    })
    assert.equal(status, 'PASS')
  })

  it('改了代码、回头读过但没跑命令 → 仍然 UNVERIFIED', () => {
    const status = deriveStatus({
      changedFiles: ['E:\\a\\x.js'],
      verifications: [],
      sameTargetChecked: true,
    })
    assert.equal(status, 'UNVERIFIED')
  })

  it('改了代码、跑过强验证 → PASS', () => {
    const status = deriveStatus({
      changedFiles: ['E:\\a\\x.js'],
      verifications: [{ tool: 'pwsh', ok: true, strength: 'strong' }],
    })
    assert.equal(status, 'PASS')
  })

  it('改了代码、只跑过弱验证 → UNVERIFIED（2026-12-03 起）', () => {
    const status = deriveStatus({
      changedFiles: ['E:\\a\\x.js'],
      verifications: [{ tool: 'pwsh', ok: true, strength: 'weak' }],
    })
    assert.equal(status, 'UNVERIFIED')
  })

  it('跑了命令但报错 → INCOMPLETE', () => {
    const status = deriveStatus({
      changedFiles: ['E:\\a\\x.md'],
      verifications: [{ tool: 'pwsh', ok: false }],
    })
    assert.equal(status, 'INCOMPLETE')
  })
})
