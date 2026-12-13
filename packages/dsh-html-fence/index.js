/**
 * dsh-html-fence 的 Host 半身。
 *
 * 渲染本身在 client.js：它注册一个 Markdown 围栏渲染层，把 ```html 代码块
 * 画成沙箱 iframe。Host 这边不做渲染，只做**说明** —— 往系统提示里注册一段
 * 「这台机器的对话里可以写 html 围栏」。
 *
 * 为什么要这一段：纯客户端插件对模型是完全隐形的。不注入的话，模型只知道
 * 「我收到了一个 Markdown 渲染器」这件事不存在，于是永远不写围栏 —— 换个
 * 工作区、换个会话，就等于插件不存在。说明必须由插件自己带，不能靠人抄到
 * 某个工作区的 AGENT.md 里（那样只有那一个目录看得见）。
 *
 * 这段注入是全局的：任何工作区、任何会话装配提示词时都会带上。
 */

export const name = 'html-fence'

/**
 * 声明式依赖：cordis 会等 `systemPrompt` 服务就绪之后才调 `apply`。
 *
 * 不声明就会踩时序：本包在 profile 的 bundle 里排得比 systemPrompt 早，
 * apply 那一刻 `ctx.get('systemPrompt')` 是 undefined，注入被静默跳过 ——
 * 渲染照旧、说明书永远缺席、还不报错。2026-12-13 的 1.2.0 就是这么丢的：
 * 代码没错，注册也没报错，系统提示里一段都没出现。
 */
export const inject = ['systemPrompt']

/**
 * 系统提示里的说明书。改这里 = 改模型看到的东西。
 *
 * 只写「什么时候用、硬限制、有什么类名」三件，不写实现细节 —— 这是一份
 * 给模型的说明书，不是给维护者的注释。
 */
const PROMPT_TEXT = [
  '# 画图：html 围栏',
  '',
  '对话里写 ```html 代码块会渲染成一个沙箱网页（自动跟随深浅色）。要对比数据、画流程、看进度、摆卡片时优先用它，比 Markdown 表格直观；纯解释和简单表格留给 Markdown。',
  '',
  '硬限制：自包含，不许 CDN / 外链图片 / 外链字体（CSP 会拦成空白页）；宽度上限 900px，超高在框内滚动；流式输出期间显示的仍是代码块，这一段说完才渲染成网页。',
  '',
  '可用类名：dsh-grid、dsh-row、dsh-stack、dsh-card、dsh-metric、dsh-muted、dsh-progress、dsh-badge、dsh-table、dsh-button、dsh-input、dsh-control。',
  '可用变量：--dsh-bg、--dsh-text、--dsh-accent、--dsh-border（深浅色自动切换）。',
].join('\n')

/**
 * @param {object} ctx Cordis 上下文
 */
export function apply(ctx) {
  ctx.effect(() => {
    try {
      // inject 已声明，正常宿主走到这里服务必然就绪；get 兜底只是防老宿主。
      const prompt = ctx.systemPrompt ?? (typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined)
      if (!prompt || typeof prompt.section !== 'function') return () => {}
      // order 205：排在 DLT（140）之后、人格（260）之前 —— 先是能力，再说你是谁。
      return prompt.section({
        name: 'tool:html-fence',
        order: 205,
        text: PROMPT_TEXT,
      })
    } catch (error) {
      // 与 agent-md 同理：DSH 的 loader 可能把插件装配两次，
      // 同名重复注册会抛 "already registered"。命中时安静跳过，别让插件整个失效。
      if (error instanceof Error && error.message.includes('already registered')) {
        console.warn('[html-fence] tool:html-fence 已注册，跳过重复注册')
        return () => {}
      }
      throw error
    }
  }, 'dsh-html-fence: prompt section')
}
