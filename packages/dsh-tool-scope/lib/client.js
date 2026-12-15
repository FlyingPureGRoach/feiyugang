/**
 * dsh-tool-scope 的浏览器半身 —— 设置页「工具收窄」。
 *
 * 只做一件事：把当前工具清单按使用频次排出来，勾选后写回 Host 的禁用名单。
 * 判定/收窄全在 Host（lib/index.js），这里只是那张表的界面，不参与任何放行逻辑。
 *
 * 加载方式与 dsh-light-tool 一致：宿主扫 dsh.client 声明，用
 * window.__ModuleLoader__.load 注入 ESM，再按 exports.apply / inject 执行。
 */
window.__ModuleLoader__.load({
  // id 必须是【包名】：宿主按 package.json 名生成模块图行（dsh-client-modules 的
  // graphRow(packageName, ...)），写成 cordis entry 的 id（tool-scope）会挂不上。
  id: 'dsh-tool-scope',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var React = require('react')

    function warn(msg, error) {
      try {
        // 宿主控制台能看到；不抛错，界面坏了不能连累会话。
        console.warn('[tool-scope] ' + msg, error || '')
      } catch (e) { /* 忽略 */ }
    }

    // ── 样式（用宿主主题变量，深浅色自动跟）──────────────────────────────
    var CSS = '' +
      '.tset{display:flex;flex-direction:column;gap:12px;padding:4px 0 8px}' +
      '.tset-head{display:flex;flex-direction:column;gap:4px}' +
      '.tset-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}' +
      '.tset-note{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}' +
      '.tset-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}' +
      '.tset-input{flex:1;min-width:160px;height:28px;padding:0 8px;font-size:12px;border-radius:6px;' +
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}' +
      '.tset-btn{height:28px;padding:0 10px;font-size:12px;border-radius:6px;cursor:pointer;' +
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}' +
      '.tset-btn:hover{background:var(--dsw-alias-bg-layer-1)}' +
      '.tset-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600}' +
      '.tset-btn:disabled{opacity:.45;cursor:default}' +
      '.tset-list{max-height:52vh;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}' +
      '.tset-row{display:flex;align-items:center;gap:10px;padding:7px 10px;font-size:12.5px;cursor:pointer;' +
      'border-bottom:1px solid var(--dsw-alias-border-l1)}' +
      '.tset-row:last-child{border-bottom:0}' +
      '.tset-row:hover{background:var(--dsw-alias-bg-layer-1)}' +
      '.tset-row-checked .tset-name{text-decoration:line-through;opacity:.55}' +
      '.tset-name{flex:1;font-family:var(--dsw-alias-font-mono, ui-monospace, monospace);word-break:break-all}' +
      '.tset-count{font-size:11px;color:var(--dsw-alias-label-tertiary);min-width:52px;text-align:right}' +
      '.tset-ghost{font-size:10.5px;color:var(--dsw-alias-state-warning-primary)}' +
      '.tset-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}' +
      '.tset-sub{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}' +
      '.tset-msg{font-size:12px;color:var(--dsw-alias-state-success-primary)}' +
      '.tset-err{font-size:12px;color:var(--dsw-alias-state-error-primary);word-break:break-word}' +
      '.tset-path{font-size:10.5px;color:var(--dsw-alias-label-tertiary);word-break:break-all}'

    var styleInjected = false
    function injectStyle() {
      if (styleInjected || typeof document === 'undefined') return
      styleInjected = true
      try {
        if (document.getElementById('tool-scope-style')) return
        var el = document.createElement('style')
        el.id = 'tool-scope-style'
        el.textContent = CSS
        document.head.appendChild(el)
      } catch (error) {
        warn('样式注入失败', error)
      }
    }

    // ── Host RPC ─────────────────────────────────────────────────────────
    function makeCaller(getConnection) {
      return function call(method, args) {
        var connection = getConnection()
        if (!connection || typeof connection.rpc !== 'object' || typeof connection.rpc.call !== 'function') {
          return Promise.reject(new Error('connection 服务不可用（tool-scope）'))
        }
        return connection.rpc.call('/api', 'tool-scope/' + method, { args: { args: args || {} } }).then(function (r) {
          if (r && r.ok) return r.value
          var err = (r && r.error) || {}
          throw new Error(err.message || ('调用失败: ' + method))
        })
      }
    }

    function objOf(list) {
      var out = {}
      ;(list || []).forEach(function (name) {
        if (typeof name === 'string' && name.length > 0) out[name] = true
      })
      return out
    }

    // ── 设置页 ───────────────────────────────────────────────────────────
    function createSection(call) {
      return function ToolScopeSection() {
        var pair = React.useState({
          phase: 'loading',
          error: '',
          tools: [],
          selected: {},
          dirty: false,
          saving: false,
          message: '',
          query: '',
          sort: 'usage',
          onlyOff: false,
          storePath: '',
          usagePath: '',
        })
        var st = pair[0]
        var setSt = pair[1]

        var merge = function (patch) {
          setSt(function (prev) { return Object.assign({}, prev, patch) })
        }

        var load = function () {
          merge({ phase: 'loading', error: '', message: '' })
          call('list', {}).then(function (value) {
            var tools = (value && value.tools) || []
            var disabled = (value && value.disabled) || []
            return merge({
              phase: 'ready',
              tools: tools,
              selected: objOf(disabled),
              dirty: false,
              storePath: (value && value.storePath) || '',
              usagePath: (value && value.usagePath) || '',
            })
          }).catch(function (error) {
            merge({ phase: 'error', error: String((error && error.message) || error) })
          })
        }

        React.useEffect(function () { load() }, [])

        var toggle = function (name) {
          setSt(function (prev) {
            var selected = Object.assign({}, prev.selected)
            if (selected[name]) delete selected[name]
            else selected[name] = true
            return Object.assign({}, prev, { selected: selected, dirty: true, message: '' })
          })
        }

        var selectedNames = function () {
          return Object.keys(st.selected).filter(function (name) { return st.selected[name] })
        }

        var save = function () {
          var names = selectedNames()
          merge({ saving: true, message: '' })
          call('setDisabled', { tools: names }).then(function (value) {
            var count = (value && Array.isArray(value.disabled)) ? value.disabled.length : names.length
            merge({
              saving: false,
              dirty: false,
              message: '已保存：' + count + ' 个工具关闭（下一次挂限制起生效，已开的会话下一轮跟上）',
            })
          }).catch(function (error) {
            merge({ saving: false, message: '保存失败：' + String((error && error.message) || error) })
          })
        }

        var allNames = st.tools.map(function (item) { return item.name })
        var onCount = selectedNames().length

        var filtered = st.tools.filter(function (item) {
          if (st.onlyOff && !st.selected[item.name]) return false
          if (st.query.length > 0) {
            var q = st.query.toLowerCase()
            if (item.name.toLowerCase().indexOf(q) === -1) return false
          }
          return true
        })

        var ordered = st.sort === 'name'
          ? filtered.slice().sort(function (a, b) { return a.name.localeCompare(b.name) })
          : filtered

        var rows = ordered.map(function (item) {
          var checked = !!st.selected[item.name]
          return React.createElement('label', {
            key: item.name,
            className: 'tset-row' + (checked ? ' tset-row-checked' : ''),
            title: checked ? '点击恢复' : '点击关闭',
          },
            React.createElement('input', {
              type: 'checkbox',
              checked: checked,
              onChange: function () { toggle(item.name) },
            }),
            React.createElement('span', { className: 'tset-name' }, item.name),
            item.available === false
              ? React.createElement('span', { className: 'tset-ghost' }, '当前不可用')
              : null,
            React.createElement('span', { className: 'tset-count' }, item.count > 0 ? item.count + ' 次' : '—')
          )
        })

        return React.createElement('div', { className: 'tset' },
          React.createElement('div', { className: 'tset-head' },
            React.createElement('div', { className: 'tset-title' }, '工具收窄 · 手动关闭'),
            React.createElement('div', { className: 'tset-note' },
              '这里关掉的工具，所有会话都看不见（叠加在「写代码 / 写文档 / 全开」档位之上）。' +
              '按使用频次排序：次数来自 turn-gate 的逐回合记录，读不到就全按名字排。' +
              '关掉的工具不会被执行 —— 模型连调用它的机会都没有。')
          ),

          st.phase === 'error'
            ? React.createElement('div', { className: 'tset-err' }, '读不到清单：' + st.error)
            : null,

          React.createElement('div', { className: 'tset-bar' },
            React.createElement('input', {
              className: 'tset-input',
              placeholder: '按名字过滤…',
              value: st.query,
              onChange: function (event) { merge({ query: event.target.value }) },
            }),
            React.createElement('button', {
              className: 'tset-btn',
              onClick: function () { merge({ sort: st.sort === 'usage' ? 'name' : 'usage' }) },
            }, st.sort === 'usage' ? '排序：按频次' : '排序：按名字'),
            React.createElement('button', {
              className: 'tset-btn',
              onClick: function () { merge({ onlyOff: !st.onlyOff }) },
            }, st.onlyOff ? '只看已关' : '看全部'),
            React.createElement('button', {
              className: 'tset-btn',
              onClick: function () {
                var selected = {}
                ;(st.onlyOff ? filtered : st.tools).forEach(function (item) { selected[item.name] = true })
                merge({ selected: Object.assign({}, st.selected, selected), dirty: true, message: '' })
              },
            }, '全选'),
            React.createElement('button', {
              className: 'tset-btn',
              onClick: function () { merge({ selected: {}, dirty: true, message: '' }) },
            }, '全不选')
          ),

          st.phase === 'loading'
            ? React.createElement('div', { className: 'tset-sub' }, '正在读工具清单…')
            : null,

          st.phase === 'ready'
            ? React.createElement('div', {
                className: 'tset-list',
                style: st.sort === 'name'
                  ? null
                  : null,
              }, rows.length > 0 ? rows : React.createElement('div', { className: 'tset-sub', style: { padding: '10px' } }, '没有匹配的工具'))
            : null,

          React.createElement('div', { className: 'tset-foot' },
            React.createElement('span', { className: 'tset-sub' },
              '已关 ' + onCount + ' / 共 ' + st.tools.length + ' 个工具' + (st.dirty ? ' · 有未保存的改动' : '')),
            React.createElement('span', { style: { flex: 1 } }),
            React.createElement('button', {
              className: 'tset-btn',
              onClick: load,
              disabled: st.saving,
            }, '重新读取'),
            React.createElement('button', {
              className: 'tset-btn tset-btn-primary',
              onClick: save,
              disabled: st.saving || !st.dirty,
            }, st.saving ? '保存中…' : '保存')
          ),

          st.message ? React.createElement('div', { className: 'tset-msg' }, st.message) : null,
          st.storePath ? React.createElement('div', { className: 'tset-path' }, '名单文件：' + st.storePath) : null,
          st.usagePath ? React.createElement('div', { className: 'tset-path' }, '频次来源：' + st.usagePath) : null
        )
      }
    }

    // ── 挂载 ─────────────────────────────────────────────────────────────
    function apply(ctx) {
      injectStyle()
      var call = makeCaller(function () { return ctx.get('connection') })
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'tool-scope',
          order: 88,
          label: function () { return '工具收窄' },
        }, createSection(call))
      })
      warn('已挂载：设置页「工具收窄」')
    }

    exports.apply = apply
    exports.inject = ['slots']
    exports.name = 'tool-scope'
    return module.exports
  },
})
