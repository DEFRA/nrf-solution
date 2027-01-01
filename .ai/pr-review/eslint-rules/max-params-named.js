/**
 * Flags a named function (a declaration, or a function or arrow assigned to a
 * name or object key) with more than one param: the team's rule is one
 * object param instead. Callbacks passed straight to a call, such as sort
 * comparators or an HTTP handler, are left alone: their caller sets the
 * params.
 */

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression'
])

/**
 * @param {import('eslint').Rule.Node} node - A function
 * @returns {boolean} Whether it's named rather than passed straight to a call
 */
const isNamed = (node) => {
  if (node.type === 'FunctionDeclaration') {
    return true
  }
  const { parent } = node
  return (
    parent.type === 'VariableDeclarator' ||
    parent.type === 'MethodDefinition' ||
    (parent.type === 'Property' && parent.value === node)
  )
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'One object param, not several, on named functions' },
    schema: [],
    messages: {
      tooMany:
        '{{name}} takes {{count}} params: take one object param instead, e.g. fn({ a, b })'
    }
  },
  create(context) {
    const check = (node) => {
      if (node.params.length > 1 && isNamed(node)) {
        const name =
          node.id?.name ??
          node.parent.id?.name ??
          node.parent.key?.name ??
          'This function'
        context.report({
          node,
          messageId: 'tooMany',
          data: { name, count: String(node.params.length) }
        })
      }
    }
    return Object.fromEntries([...FUNCTION_TYPES].map((type) => [type, check]))
  }
}

export const maxParamsPlugin = { rules: { 'max-params-named': rule } }
