/**
 * dsh-html-fence 的纯逻辑测试。
 *
 * client.js 是给浏览器用的普通脚本（走 `window.__ModuleLoader__`），Node 不能直接
 * import 它。所以它的纯逻辑集中在一个用注释划出的区块里，这里把那段文本抽出来
 * 执行 —— 测的是真源码，不是复制品。
 *
 * 这几条测试只碰纯函数：不依赖 React、不依赖 window、不碰 DOM。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(HERE, '..', 'client.js')

const BEGIN = '// ==== 纯逻辑区开始 ===='
const END = '// ==== 纯逻辑区结束 ===='

/** 把 client.js 里标记区块的源码抽出来。 */
function pureSauce() {
  const source = readFileSync(CLIENT, 'utf8')
  const start = source.indexOf(BEGIN)
  const stop = source.indexOf(END)
  assert.ok(start >= 0, `client.js 里找不到起始标记「${BEGIN}」`)
  assert.ok(stop > start, `client.js 里找不到结束标记「${END}」`)
  return source.slice(start + BEGIN.length, stop)
}

/** 执行区块源码，拿到里面声明的名字。 */
function loadPure(names) {
  const body = pureSauce()
  const factory = new Function(`${body}\nreturn { ${names.join(', ')} }`)
  return factory()
}

test('纯逻辑区能被抽出来并执行', () => {
  const pure = loadPure(['MIN_HEIGHT'])
  assert.equal(typeof pure.MIN_HEIGHT, 'number')
})

// ---- 接缝一：渲染降级 ----

test('空内容退回代码块', () => {
  const { decideRender } = loadPure(['decideRender'])
  assert.equal(decideRender({ code: '', streaming: false }), 'codeblock')
})

test('只有空白也退回代码块', () => {
  const { decideRender } = loadPure(['decideRender'])
  assert.equal(decideRender({ code: '   \n\t  ', streaming: false }), 'codeblock')
})

test('流式生成期间退回代码块', () => {
  const { decideRender } = loadPure(['decideRender'])
  assert.equal(decideRender({ code: '<div>写到一半</div>', streaming: true }), 'codeblock')
})

test('正常情况下画 iframe', () => {
  const { decideRender } = loadPure(['decideRender'])
  assert.equal(decideRender({ code: '<div>好了</div>', streaming: false }), 'frame')
})

test('props 缺失或畸形时退回代码块', () => {
  const { decideRender } = loadPure(['decideRender'])
  assert.equal(decideRender(undefined), 'codeblock')
  assert.equal(decideRender(null), 'codeblock')
  assert.equal(decideRender({ code: 42 }), 'codeblock')
})

// ---- 接缝二：消息接收校验 ----

const MSG_TYPE = 'dsh-html-fence-height'

/** 造一条高度消息的输入。默认是「自家 iframe 发来的、类型对、高度合法」。 */
function heightInput(overrides = {}) {
  const frameWindow = {}
  return {
    source: frameWindow,
    frameWindow,
    data: { type: MSG_TYPE, height: 300 },
    ...overrides,
  }
}

test('来源不是自家 iframe 的消息一律忽略', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ source: {} })), null)
})

test('消息类型不匹配就忽略', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: '别的组件', height: 300 } })), null)
})

test('缺 height、缺 data、缺 frameWindow 都忽略', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE } })), null)
  assert.equal(readHeightMessage(heightInput({ data: null })), null)
  assert.equal(readHeightMessage(heightInput({ frameWindow: null })), null)
  assert.equal(readHeightMessage(undefined), null)
})

test('height 是字符串不接受', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: '300' } })), null)
})

test('height 是 NaN 或 Infinity 不接受', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: NaN } })), null)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: Infinity } })), null)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: -5 } })), null)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 0 } })), null)
})

test('合法高度原样通过（取整）', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 300 } })), 300)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 300.6 } })), 301)
})

test('高度按 80–900 钳制', () => {
  const { readHeightMessage } = loadPure(['readHeightMessage'])
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 10 } })), 80)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 5000 } })), 900)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 80 } })), 80)
  assert.equal(readHeightMessage(heightInput({ data: { type: MSG_TYPE, height: 900 } })), 900)
})

// ---- 接缝一补：构建失败也要降级，不能把消息炸掉 ----

test('文档构建失败时返回 null，不抛', () => {
  const { safeBuildDocument } = loadPure(['safeBuildDocument'])
  assert.equal(safeBuildDocument(Symbol('坏输入')), null)
  assert.equal(safeBuildDocument(null), null)
  assert.equal(safeBuildDocument(undefined), null)
  assert.equal(safeBuildDocument(42), null)
})

// ---- 接缝三：样式注入结果（对产物做文本断言）----

const SAMPLE = '<p id="probe">你好</p>'

test('产物带完整文档骨架与内容安全策略', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  assert.match(doc, /^<!doctype html>/i)
  assert.match(doc, /<meta charset="utf-8">/)
  assert.match(doc, /Content-Security-Policy/)
  assert.match(doc, /default-src 'none'/)
})

test('产物含深浅色两套主题规则', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  assert.match(doc, /color-scheme:light dark/)
  assert.match(doc, /prefers-color-scheme\s*:\s*dark/)
})

test('产物含基础排版规则', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  assert.match(doc, /font:/)
  assert.match(doc, /table\{border-collapse/)
  assert.match(doc, /overflow-wrap:break-word/)
})

test('产物不引用任何外部资源', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  assert.ok(!/https?:\/\//i.test(doc), '不该出现 http(s) 地址')
  assert.ok(!/@import/i.test(doc), '不该有 @import')
  assert.ok(!/<link\b/i.test(doc), '不该有 <link>')
  assert.ok(!/\bsrc\s*=\s*["']\/\//i.test(doc), '不该有协议相对地址')
})

test('产物尾部带高度上报，消息类型与常量一致', () => {
  const { buildDocument, MSG_TYPE } = loadPure(['buildDocument', 'MSG_TYPE'])
  const doc = buildDocument(SAMPLE)
  assert.ok(doc.includes(`'${MSG_TYPE}'`), '上报用的类型要和接收端一致')
  assert.match(doc, /parent\.postMessage/)
  assert.match(doc, /ResizeObserver/)
})

test('内容原样嵌进 body', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  assert.ok(buildDocument(SAMPLE).includes(SAMPLE))
})

// ---- 接缝三补：高度上报的收件人 ----
// targetOrigin 指的是「收消息那一方」的源，也就是宿主页面；不是 iframe 自己。
// 宿主有正常源时就该精确发，只有拿不到可靠源（file:// 或不透明源）才退回通配符。

test('父页面有正常源时，高度上报只发给它', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const origin = 'http://127.0.0.1:8080'
  const doc = buildDocument(SAMPLE, origin)
  assert.ok(doc.includes(origin), '应该带精确的目标源')
  assert.ok(!/,\s*['"]\*['"]\s*\)/.test(doc), '不该再用通配符')
})

test('拿不到可靠源时才退回通配符', () => {
  const { documentTargetOrigin } = loadPure(['documentTargetOrigin'])
  assert.equal(documentTargetOrigin('null'), '*')
  assert.equal(documentTargetOrigin(''), '*')
  assert.equal(documentTargetOrigin(undefined), '*')
  assert.equal(documentTargetOrigin('file://'), '*')
  assert.equal(documentTargetOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.equal(documentTargetOrigin('https://example.test'), 'https://example.test')
})

// ---- 接缝三补：样式词汇表（1.1.0）----
// 目标是「模型写类名而不是内联样式」。这些测试锁的是词汇表存在、完整、可解析，
// 不锁每个类名的具体颜色值 —— 那是设计问题，改了不该红。

const UI_CLASSES = [
  'dsh-grid', 'dsh-row', 'dsh-stack', 'dsh-card',
  'dsh-metric', 'dsh-muted', 'dsh-progress', 'dsh-badge', 'dsh-table',
  'dsh-button', 'dsh-input', 'dsh-control',
]

const UI_VARS = [
  '--dsh-bg', '--dsh-surface', '--dsh-text', '--dsh-muted',
  '--dsh-border', '--dsh-accent', '--dsh-radius',
]

test('带版本标记，能认出是哪一版', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  assert.match(buildDocument(SAMPLE), /dsh-ui\/1/)
})

test('四组类名一个不缺', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  for (const name of UI_CLASSES) {
    assert.ok(doc.includes('.' + name), `缺类名 .${name}`)
  }
})

test('每个类名都真有样式块，不是光占名字', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  for (const name of UI_CLASSES) {
    const re = new RegExp('\\.' + name + '\\s*(?:,|\\{)')
    assert.match(doc, re, `.${name} 没有声明块`)
  }
})

test('七个主题变量都在 :root 里定义', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  const rootBlock = doc.slice(doc.indexOf(':root'), doc.indexOf('}', doc.indexOf(':root')))
  for (const v of UI_VARS) {
    assert.ok(rootBlock.includes(v + ':'), `:root 里缺 ${v}`)
  }
})

test('深色偏好下替换取值，不是只把浅色的抄一遍', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  const found = /prefers-color-scheme\s*:\s*dark/.exec(doc)
  assert.ok(found, '没有深色偏好规则')
  const darkBlock = doc.slice(found.index, doc.indexOf('}', found.index))
  // 至少 --dsh-bg 与 --dsh-surface 在深色块里被重新赋值
  assert.ok(darkBlock.includes('--dsh-bg:'), '深色块没重设 --dsh-bg')
  assert.ok(darkBlock.includes('--dsh-surface:'), '深色块没重设 --dsh-surface')
})

test('样式先于内容存在，类名才可能生效', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  const styleAt = doc.indexOf('dsh-ui/1')
  const bodyAt = doc.indexOf(SAMPLE)
  assert.ok(styleAt !== -1, '产物里找不到样式表版本标记')
  assert.ok(bodyAt !== -1, '产物里找不到内容')
  assert.ok(styleAt < bodyAt, '样式表必须排在内容之前')
})

// ---- 接缝三补：高度上报稳定性（1.1.0）----
// 响应式内容会因容器高度变化而重排，重排又触发高度变化 —— 不设门槛就会来回抖。
// 规则：第一次必报；之后差值小于阈值就不报。

test('第一次一定上报，哪怕高度是 0', () => {
  const { shouldUpdateHeight } = loadPure(['shouldUpdateHeight'])
  assert.equal(shouldUpdateHeight(null, 0), true)
  assert.equal(shouldUpdateHeight(undefined, 240), true)
})

test('差值小于阈值不上报，免得来回抖', () => {
  const { shouldUpdateHeight } = loadPure(['shouldUpdateHeight'])
  assert.equal(shouldUpdateHeight(300, 300), false)
  assert.equal(shouldUpdateHeight(300, 301), false)
  assert.equal(shouldUpdateHeight(300, 299), false)
})

test('差值到阈值就报，大的变化不能被吞掉', () => {
  const { shouldUpdateHeight } = loadPure(['shouldUpdateHeight'])
  assert.equal(shouldUpdateHeight(300, 302), true)
  assert.equal(shouldUpdateHeight(300, 800), true)
  assert.equal(shouldUpdateHeight(800, 300), true)
})

test('高度读数不是有限数字时不当真', () => {
  const { shouldUpdateHeight } = loadPure(['shouldUpdateHeight'])
  assert.equal(shouldUpdateHeight(300, NaN), false)
  assert.equal(shouldUpdateHeight(300, Infinity), false)
  assert.equal(shouldUpdateHeight(NaN, 300), true, '之前没报过就报')
})

test('产物用逐帧合并，不靠延时采样兜底', () => {
  const { buildDocument } = loadPure(['buildDocument'])
  const doc = buildDocument(SAMPLE)
  assert.match(doc, /requestAnimationFrame/)
})
