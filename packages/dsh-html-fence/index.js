/**
 * dsh-html-fence 的 Host 半身。
 *
 * 这个插件全部工作都在浏览器里做：它注册一个 Markdown 围栏渲染层，
 * 把 ```html 代码块画成沙箱 iframe。Host 这边不需要做什么，
 * 但 Cordis 的补丁行必须能加载到一个模块，所以这里留一个空的 apply。
 */

export const name = 'html-fence'

export function apply() {
  // 有意为空：渲染逻辑在 client.js。
}
