/**
 * 记忆文件的测试。
 *
 * 跑法（沙箱里 `node --test` 会 spawn EPERM，必须单进程）：
 *   node --test --test-isolation=none tests/store.test.mjs
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_STORE_PATH,
  DEFAULT_USAGE_PATH,
  MAX_DISABLED,
  STORE_VERSION,
  cleanDisabled,
  emptyStore,
  loadStore,
  lookupDisabled,
  lookupPreset,
  parseStore,
  pathKey,
  rememberDisabled,
  rememberPreset,
  saveStore,
  serializeStore,
} from '../lib/store.js'

/** 假 fs：内存里挂一个文件表。 */
function fakeFs(initial = {}) {
  const files = { ...initial }
  const dirs = new Set()
  return {
    files,
    dirs,
    existsSync: (path) => Object.prototype.hasOwnProperty.call(files, path),
    readFileSync: (path) => {
      if (!Object.prototype.hasOwnProperty.call(files, path)) {
        const error = new Error('ENOENT')
        error.code = 'ENOENT'
        throw error
      }
      return files[path]
    },
    writeFileSync: (path, text) => { files[path] = text },
    mkdirSync: (path) => { dirs.add(path) },
  }
}

describe('pathKey', () => {
  it('正反斜杠、大小写、尾斜杠都归一', () => {
    const expected = pathKey('E:\\work\\demo')
    assert.equal(pathKey('e:/work/demo'), expected)
    assert.equal(pathKey('E:\\work\\demo\\'), expected)
    assert.equal(pathKey('E:\\work\\demo/'), expected)
    assert.equal(pathKey('  E:\\work\\demo  '), expected)
  })

  it('非字符串返回空串', () => {
    assert.equal(pathKey(null), '')
    assert.equal(pathKey(undefined), '')
    assert.equal(pathKey(42), '')
  })
})

describe('parseStore', () => {
  it('空文本给空记忆', () => {
    assert.deepEqual(parseStore(''), emptyStore())
    assert.deepEqual(parseStore(undefined), emptyStore())
  })

  it('坏 json 退回空记忆，不抛错', () => {
    assert.deepEqual(parseStore('{ 坏掉了'), emptyStore())
    assert.deepEqual(parseStore('[]'), emptyStore())
    assert.deepEqual(parseStore('null'), emptyStore())
  })

  it('读对象形式的条目', () => {
    const store = parseStore(JSON.stringify({
      version: 1,
      dirs: { 'E:\\a': { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' } },
    }))
    assert.deepEqual(store.dirs['E:\\a'], { preset: 'code', decidedAt: '2026-12-01T00:00:00Z' })
  })

  it('也认手写的字符串形式', () => {
    const store = parseStore(JSON.stringify({ dirs: { 'E:\\a': 'doc' } }))
    assert.equal(store.dirs['E:\\a'].preset, 'doc')
    assert.equal(store.dirs['E:\\a'].decidedAt, '')
  })

  it('丢掉没有 preset 的脏条目', () => {
    const store = parseStore(JSON.stringify({ dirs: { 'E:\\a': {}, 'E:\\b': null, 'E:\\c': 'code' } }))
    assert.deepEqual(Object.keys(store.dirs), ['E:\\c'])
  })
})

describe('serializeStore', () => {
  it('按目录名排序、缩进两格、末尾换行', () => {
    const text = serializeStore({ dirs: { 'E:\\z': { preset: 'all', decidedAt: '' }, 'E:\\a': { preset: 'code', decidedAt: '' } } })
    assert.ok(text.endsWith('\n'))
    assert.ok(text.includes('"version": 1'))
    assert.ok(text.indexOf('E:\\\\a') < text.indexOf('E:\\\\z'))
  })

  it('空记忆也能序列化', () => {
    const parsed = JSON.parse(serializeStore(emptyStore()))
    assert.equal(parsed.version, STORE_VERSION)
    assert.deepEqual(parsed.dirs, {})
  })
})

describe('lookupPreset', () => {
  const store = { dirs: { 'E:\\Work\\App': { preset: 'code', decidedAt: '' } } }

  it('写法不同也能命中', () => {
    assert.equal(lookupPreset(store, 'E:\\Work\\App'), 'code')
    assert.equal(lookupPreset(store, 'e:/work/app'), 'code')
    assert.equal(lookupPreset(store, 'E:\\Work\\App\\'), 'code')
  })

  it('没配过的目录返回 undefined', () => {
    assert.equal(lookupPreset(store, 'E:\\Other'), undefined)
    assert.equal(lookupPreset(store, ''), undefined)
    assert.equal(lookupPreset(emptyStore(), 'E:\\Work\\App'), undefined)
  })
})

describe('rememberPreset', () => {
  it('新增一条，原对象不被改', () => {
    const before = emptyStore()
    const after = rememberPreset(before, 'E:\\Work\\App', 'code', '2026-12-01T00:00:00Z')
    assert.deepEqual(before.dirs, {})
    assert.equal(after.dirs['E:\\Work\\App'].preset, 'code')
  })

  it('同一目录换写法时不留两条', () => {
    const first = rememberPreset(emptyStore(), 'E:\\Work\\App', 'code', '')
    const second = rememberPreset(first, 'e:/work/app', 'doc', '')
    assert.equal(Object.keys(second.dirs).length, 1)
    assert.equal(lookupPreset(second, 'E:\\Work\\App'), 'doc')
  })

  it('去掉尾斜杠再记', () => {
    const store = rememberPreset(emptyStore(), 'E:\\Work\\App\\\\', 'code', '')
    assert.deepEqual(Object.keys(store.dirs), ['E:\\Work\\App'])
  })

  it('空目录名不记', () => {
    assert.deepEqual(rememberPreset(emptyStore(), '', 'code', '').dirs, {})
    assert.deepEqual(rememberPreset(emptyStore(), null, 'code', '').dirs, {})
  })
})

describe('loadStore / saveStore', () => {
  it('文件不存在给空记忆', () => {
    assert.deepEqual(loadStore(fakeFs(), DEFAULT_STORE_PATH), emptyStore())
  })

  it('读不到也不抛错', () => {
    const throwing = {
      existsSync: () => { throw new Error('boom') },
      readFileSync: () => { throw new Error('boom') },
    }
    assert.deepEqual(loadStore(throwing, DEFAULT_STORE_PATH), emptyStore())
  })

  it('存了能读回来', () => {
    const fs = fakeFs()
    const store = rememberPreset(emptyStore(), 'E:\\Work\\App', 'doc', '2026-12-01T00:00:00Z')
    assert.equal(saveStore(fs, DEFAULT_STORE_PATH, store), true)
    assert.deepEqual(loadStore(fs, DEFAULT_STORE_PATH).dirs, store.dirs)
  })

  it('写失败只返回 false，不抛错', () => {
    const fs = { writeFileSync: () => { throw new Error('boom') }, mkdirSync: () => {} }
    assert.equal(saveStore(fs, DEFAULT_STORE_PATH, emptyStore()), false)
  })

  it('写之前会建目录', () => {
    const fs = fakeFs()
    saveStore(fs, DEFAULT_STORE_PATH, emptyStore())
    assert.ok(fs.dirs.has('C:\\Users\\user\\.dsh'))
  })
})

describe('全局禁用名单（disabled）', () => {
  it('空记忆带空名单', () => {
    assert.deepEqual(emptyStore().disabled, [])
  })

  it('默认频次来源指向 turn-gate 证据日志', () => {
    assert.equal(DEFAULT_USAGE_PATH, 'C:\\Users\\user\\.dsh\\turn-gate.jsonl')
  })

  it('旧文件没有 disabled 字段也当空名单，档位不受影响', () => {
    const store = parseStore('{"version":1,"dirs":{"E:\\\\Work":{"preset":"code"}}}')
    assert.deepEqual(store.disabled, [])
    assert.equal(lookupPreset(store, 'E:\\Work'), 'code')
  })

  it('读回手写名单，清洗掉脏项', () => {
    const store = parseStore('{"version":1,"dirs":{},"disabled":["b"," a ","",42,"a"]}')
    assert.deepEqual(lookupDisabled(store), ['a', 'b'])
  })

  it('序列化后能再读回来，且字段排在 dirs 之后', () => {
    const store = rememberDisabled(emptyStore(), ['z', 'a'])
    const text = serializeStore(store)
    assert.ok(text.indexOf('"dirs"') < text.indexOf('"disabled"'))
    assert.deepEqual(parseStore(text).disabled, ['a', 'z'])
  })

  it('rememberDisabled 不改原对象，保留 dirs', () => {
    const before = rememberPreset(emptyStore(), 'E:\\Work', 'doc', '')
    const after = rememberDisabled(before, ['x'])
    assert.deepEqual(before.disabled, [])
    assert.deepEqual(after.disabled, ['x'])
    assert.equal(lookupPreset(after, 'E:\\Work'), 'doc')
  })

  it('rememberPreset 不会把 disabled 冲掉', () => {
    const withDisabled = rememberDisabled(emptyStore(), ['x'])
    const after = rememberPreset(withDisabled, 'E:\\Work', 'code', '')
    assert.deepEqual(after.disabled, ['x'])
  })

  it('超过上限只留前 MAX_DISABLED 条', () => {
    const many = Array.from({ length: MAX_DISABLED + 10 }, (_, index) => 'tool-' + index)
    assert.equal(cleanDisabled(many).length, MAX_DISABLED)
  })

  it('超长名字与空串被丢掉', () => {
    const long = 'a'.repeat(201)
    assert.deepEqual(cleanDisabled(['ok', long, '  ', null]), ['ok'])
  })

  it('非数组一律空名单（手改坏了不炸）', () => {
    assert.deepEqual(cleanDisabled(null), [])
    assert.deepEqual(cleanDisabled('a,b'), [])
    assert.deepEqual(cleanDisabled({ a: 1 }), [])
  })
})
