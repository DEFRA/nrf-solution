/**
 * @typedef {Record<string, any>} JsonSchema
 */

/**
 * @param {unknown} value - A value an enum lists
 * @returns {string} Its JSON type
 */
const typeOf = (value) => (value === null ? 'null' : typeof value)

/**
 * @param {JsonSchema} schema - A value's schema
 * @returns {JsonSchema} It, allowing null too
 */
const orNull = (schema) => ({
  ...schema,
  type: [...new Set([schema.type, 'null'].flat())],
  ...(schema.enum && { enum: [...new Set([...schema.enum, null])] })
})

/**
 * Rewrites a JSON schema in the strict form Codex's models need: every
 * property required, no others allowed, and a type on every enum. A property
 * that was optional can be null instead (see withoutUnasked).
 * @param {JsonSchema} schema - The schema
 * @returns {JsonSchema} It in the strict form
 */
export function strictSchema(schema) {
  if (schema.enum) {
    return { ...schema, type: [...new Set(schema.enum.map(typeOf))] }
  }
  if (schema.type === 'array') {
    return { ...schema, items: strictSchema(schema.items) }
  }
  if (schema.type !== 'object') return schema
  const required = schema.required ?? []
  return {
    ...schema,
    required: Object.keys(schema.properties),
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => {
        const strict = strictSchema(property)
        return [name, required.includes(name) ? strict : orNull(strict)]
      })
    )
  }
}

/**
 * Takes out of an answer each null that stands for an optional property left
 * out, so it's as the schema first asked for.
 * @param {{ answer: any, schema: JsonSchema }} given - An answer in a schema's strict form, and the schema
 * @returns {any} The answer
 */
export function withoutUnasked({ answer, schema }) {
  if (schema.type === 'array') {
    return answer.map((item) =>
      withoutUnasked({ answer: item, schema: schema.items })
    )
  }
  if (schema.type !== 'object') return answer
  const required = schema.required ?? []
  return Object.fromEntries(
    Object.entries(answer)
      .filter(([name, value]) => value !== null || required.includes(name))
      .map(([name, value]) => [
        name,
        withoutUnasked({ answer: value, schema: schema.properties[name] })
      ])
  )
}

/**
 * Whether a value is each JSON type the bridge's schemas use.
 * @type {Map<string, (value: any) => boolean>}
 */
const TYPES = new Map([
  ['null', (value) => value === null],
  ['string', (value) => typeof value === 'string'],
  ['boolean', (value) => typeof value === 'boolean'],
  ['integer', Number.isInteger],
  ['array', Array.isArray],
  [
    'object',
    (value) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
  ]
])

/**
 * Whether an answer is in the shape asked for, for a model that isn't held to
 * it. It knows only what the bridge's schemas use.
 * @param {{ answer: any, schema: JsonSchema }} given - The answer, and its schema
 * @returns {boolean} Whether it fits
 */
export function fitsSchema({ answer, schema }) {
  if (schema.enum) return schema.enum.includes(answer)
  const types = [schema.type].flat()
  if (!types.some((type) => TYPES.get(type)?.(answer))) return false
  if (Array.isArray(answer)) {
    return answer.every((item) =>
      fitsSchema({ answer: item, schema: schema.items })
    )
  }
  if (!schema.properties) return true
  return Object.entries(schema.properties).every(([name, property]) =>
    Object.hasOwn(answer, name)
      ? fitsSchema({ answer: answer[name], schema: property })
      : !schema.required?.includes(name)
  )
}
