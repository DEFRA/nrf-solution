/**
 * Flags a function with more than `max` lines of its own: non-blank lines
 * that aren't only a comment, leaving out the functions defined inside it.
 * Those are checked on their own, so a factory that returns many short
 * functions passes, and a long function can't hide in one.
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Functions stay short, not counting nested ones' },
    schema: [
      {
        type: 'object',
        properties: { max: { type: 'integer', minimum: 1 } },
        additionalProperties: false
      }
    ],
    messages: {
      tooLong:
        '{{name}} has {{count}} lines of its own (max {{max}}): move some into a named helper'
    }
  },
  create(context) {
    const max = context.options[0]?.max ?? 40
    const { sourceCode } = context
    const commentLines = new Set(
      sourceCode
        .getAllComments()
        .flatMap(({ loc }) =>
          Array.from(
            { length: loc.end.line - loc.start.line + 1 },
            (_, offset) => loc.start.line + offset
          )
        )
    )
    const isCode = (line) => {
      const text = sourceCode.lines[line - 1].trim()
      return text !== '' && !(commentLines.has(line) && isOnlyComment(text))
    }
    const functions = []
    const collect = (node) => functions.push(node)
    return {
      FunctionDeclaration: collect,
      FunctionExpression: collect,
      ArrowFunctionExpression: collect,
      'Program:exit'() {
        for (const node of functions) {
          const count = ownLines({ node, functions }).filter(isCode).length
          if (count > max) {
            context.report({
              node,
              messageId: 'tooLong',
              data: {
                name: nameOf(node),
                count: String(count),
                max: String(max)
              }
            })
          }
        }
      }
    }
  }
}

/**
 * @param {string} text - A trimmed line
 * @returns {boolean} Whether it holds only a comment
 */
const isOnlyComment = (text) =>
  text.startsWith('//') ||
  text.startsWith('/*') ||
  text.startsWith('*') ||
  text.endsWith('*/')

/**
 * @param {{ node: import('estree').Node & { loc: import('estree').SourceLocation, range: [number, number] }, functions: Array<import('estree').Node & { loc: import('estree').SourceLocation, range: [number, number] }> }} scope - A function, and every function in the file
 * @returns {number[]} Its line numbers, without those of functions inside it
 */
function ownLines({ node, functions }) {
  const nested = new Set()
  for (const other of functions) {
    const isInside =
      other !== node &&
      other.range[0] >= node.range[0] &&
      other.range[1] <= node.range[1]
    if (isInside) {
      for (
        let line = other.loc.start.line;
        line <= other.loc.end.line;
        line++
      ) {
        nested.add(line)
      }
    }
  }
  const lines = []
  for (let line = node.loc.start.line; line <= node.loc.end.line; line++) {
    if (!nested.has(line)) {
      lines.push(line)
    }
  }
  return lines
}

/**
 * @param {import('estree').Node & { parent?: any }} node - A function
 * @returns {string} Its name, or what it's assigned to
 */
const nameOf = (node) =>
  node.id?.name ??
  node.parent?.id?.name ??
  node.parent?.key?.name ??
  'This function'

export const maxOwnLinesPlugin = { rules: { 'max-own-lines': rule } }
