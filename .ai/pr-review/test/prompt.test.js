import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { renderPrompt } from '../src/prompt.js'

describe('renderPrompt', () => {
  it('fills known placeholders and leaves unknown ones', () => {
    assert.equal(
      renderPrompt({
        template: 'Review {{url}} in {{path}}',
        values: { url: 'u' }
      }),
      'Review u in {{path}}'
    )
  })
})
