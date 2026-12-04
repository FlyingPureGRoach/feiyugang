/**
 * 复刻宿主对「工具 output.schema」的校验规则，用来在测试里提前拦住不合规的写法。
 *
 * 为什么要有这个文件：2026-12-01 之前连着三个版本，`tool_scope` 工具一次都没注册成功，
 * 因为我在 property 里写了 `required: true`。插件自己的 96 个测试全绿，一个都没拦住——
 * 它们验的是逻辑，验不了「宿主认不认这个 schema」。而那份校验代码在 asar 里，
 * 抽出来也 import 不动（有相对依赖），只能照抄一份：
 *
 *   CONSTRAINT_KEYWORDS = type / oneOf / properties / required / additionalProperties / items / enum / const
 *   ANNOTATION_KEYWORDS = description / title / default / examples
 *   SCHEMA_TYPES        = object / array / string / number / integer / boolean / null
 *
 * 抄自 `@deepseek-ai/dsh-tools` 的 `shared-DGx6D7zk.js`（`checkSchemaNode` 与
 * `checkObjectSchemaTail`）。规则不对了要重新抄，别凭记忆改。
 *
 * 注意：工具的 `parameters` 走另一套校验，那里 `required: true` 是合法的（`dlt_run` 就这么写）。
 * 这份只管 `output.schema`。
 */

const CONSTRAINT_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
])

const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples'])

const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']

/** 和 oneOf 同层就报错的关键字 */
const ONE_OF_SIBLING_KEYWORDS = [
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
]

/** 各关键字只允许出现在哪些 type 上 */
const KEYWORD_TYPES = {
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  items: ['array'],
  enum: ['string', 'number', 'integer', 'boolean', 'null'],
  const: ['string', 'number', 'integer', 'boolean', 'null'],
}

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasOwn = (node, key) => Object.prototype.hasOwnProperty.call(node, key)

function scalarMatches(type, value) {
  if (type === 'null') return value === null
  if (type === 'string') return typeof value === 'string'
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (type === 'number') return typeof value === 'number'
  return false
}

/**
 * 收集一个 schema 树里所有不合规的地方。
 *
 * @param {unknown} root 根 schema
 * @param {string} [rootPath] 报错信息里的前缀
 * @returns {string[]} 违规描述；空数组表示合规
 */
export function collectSchemaViolations(root, rootPath = 'schema') {
  const violations = []
  const seen = new Set()

  const walk = (node, path) => {
    if (!isRecord(node)) {
      violations.push(`${path} must be a schema object`)
      return
    }
    if (seen.has(node)) {
      violations.push(`${path} is circular`)
      return
    }
    seen.add(node)
    try {
      for (const key of Object.keys(node)) {
        if (CONSTRAINT_KEYWORDS.has(key)) continue
        if (ANNOTATION_KEYWORDS.has(key)) continue
        violations.push(
          `${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`,
        )
      }
      if (hasOwn(node, 'description') && typeof node.description !== 'string') {
        violations.push(`${path}.description must be a string`)
      }
      if (hasOwn(node, 'title') && typeof node.title !== 'string') {
        violations.push(`${path}.title must be a string`)
      }

      const hasType = hasOwn(node, 'type')
      const hasOneOf = hasOwn(node, 'oneOf')
      if (hasType && hasOneOf) {
        violations.push(`${path} cannot declare both type and oneOf`)
        return
      }
      if (!hasType && !hasOneOf) {
        for (const key of ONE_OF_SIBLING_KEYWORDS) {
          if (hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`)
        }
        return
      }

      if (hasOneOf) {
        for (const key of ONE_OF_SIBLING_KEYWORDS) {
          if (hasOwn(node, key)) violations.push(`${path}.${key} is not supported beside oneOf`)
        }
        const oneOf = node.oneOf
        if (!Array.isArray(oneOf) || oneOf.length < 2) {
          violations.push(`${path}.oneOf must be an array of at least two schemas`)
        } else {
          oneOf.forEach((sub, index) => walk(sub, `${path}.oneOf[${index}]`))
        }
        return
      }

      const type = node.type
      if (typeof type !== 'string' || !SCHEMA_TYPES.includes(type)) {
        violations.push(
          Array.isArray(type)
            ? `${path}.type must be a single type string (type arrays are not supported)`
            : `${path}.type must be one of ${SCHEMA_TYPES.join('/')}`,
        )
        return
      }

      for (const [key, types] of Object.entries(KEYWORD_TYPES)) {
        if (hasOwn(node, key) && !types.includes(type)) {
          violations.push(`${path}.${key} is not supported on type "${type}"`)
        }
      }

      if (type === 'object') {
        const properties = hasOwn(node, 'properties') ? node.properties : undefined
        if (hasOwn(node, 'properties')) {
          if (!isRecord(properties)) {
            violations.push(`${path}.properties must be an object of schemas`)
          } else {
            for (const [name, sub] of Object.entries(properties)) {
              walk(sub, `${path}.properties.${name}`)
            }
          }
        }
        if (hasOwn(node, 'required')) {
          const required = node.required
          if (!Array.isArray(required) || required.some(entry => typeof entry !== 'string')) {
            violations.push(`${path}.required must be an array of strings`)
          } else {
            const declared = isRecord(properties) ? properties : {}
            for (const key of required) {
              if (!hasOwn(declared, key)) {
                violations.push(`${path}.required names "${key}" which is not in properties`)
              }
            }
          }
        }
        if (hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') {
          violations.push(`${path}.additionalProperties must be a boolean`)
        }
      }

      if (type === 'array' && hasOwn(node, 'items')) {
        walk(node.items, `${path}.items`)
      }

      if (type === 'string' || type === 'number' || type === 'integer' || type === 'boolean' || type === 'null') {
        let enumValid = false
        if (hasOwn(node, 'enum')) {
          const list = node.enum
          enumValid = Array.isArray(list) && list.length > 0 && list.every(entry => scalarMatches(type, entry))
          if (!enumValid) violations.push(`${path}.enum must be a non-empty array of ${type} values`)
        }
        if (hasOwn(node, 'const')) {
          const value = node.const
          if (!scalarMatches(type, value)) {
            violations.push(`${path}.const must be a ${type} value`)
          } else if (enumValid && !node.enum.includes(value)) {
            violations.push(`${path}.const must be one of ${path}.enum when both are declared`)
          }
        }
      }
    } finally {
      seen.delete(node)
    }
  }

  walk(root, rootPath)
  return violations
}

/**
 * 断言一份 schema 宿主会收。不合规就抛错，错误里带全部违规点。
 *
 * @param {unknown} root
 * @param {string} [label]
 */
export function assertSupportedSchema(root, label = 'schema') {
  const violations = collectSchemaViolations(root, label)
  if (violations.length > 0) {
    const error = new Error(
      `${label} 宿主不会收（${violations.length} 处不合规）：\n  - ${violations.join('\n  - ')}`,
    )
    error.violations = violations
    throw error
  }
}
