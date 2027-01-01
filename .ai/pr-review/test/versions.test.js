import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isOlder, versionIn } from '../src/versions.js'

describe('isOlder', () => {
  it('compares each part as a number, a missing one as 0', () => {
    for (const [version, than, expected] of [
      ['0.9.0', '0.10.0', true],
      ['0.10.0', '0.9.0', false],
      ['6', '6.1', true],
      ['6.0', '6', false],
      ['2.1.3', '2.1.3', false]
    ]) {
      assert.equal(isOlder({ version, than }), expected, `${version}, ${than}`)
    }
  })
})

describe('versionIn', () => {
  it('finds the version in what a command says', () => {
    assert.equal(versionIn('2.1.337 (Claude Code)'), '2.1.337')
    assert.equal(versionIn(''), undefined)
  })
})
