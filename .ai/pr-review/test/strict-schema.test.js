import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  fitsSchema,
  strictSchema,
  withoutUnasked
} from '../src/strict-schema.js'

const schema = {
  type: 'object',
  required: ['findings', 'outcome'],
  properties: {
    outcome: { enum: ['fixed', null] },
    dependsOn: { type: 'array', items: { type: 'string' } },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['line'],
        properties: {
          line: { type: ['integer', 'null'] },
          severity: { enum: ['nit'] }
        }
      }
    }
  }
}

describe('strictSchema', () => {
  it('requires every property, allows no others, types each enum and lets what was optional be null', () => {
    assert.deepEqual(strictSchema(schema), {
      type: 'object',
      required: ['outcome', 'dependsOn', 'findings'],
      additionalProperties: false,
      properties: {
        outcome: { enum: ['fixed', null], type: ['string', 'null'] },
        dependsOn: { type: ['array', 'null'], items: { type: 'string' } },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            required: ['line', 'severity'],
            additionalProperties: false,
            properties: {
              line: { type: ['integer', 'null'] },
              severity: { enum: ['nit', null], type: ['string', 'null'] }
            }
          }
        }
      }
    })
  })
})

describe('withoutUnasked', () => {
  it('takes out nulls for optional properties, and keeps those the schema asked for', () => {
    const answer = {
      outcome: null,
      dependsOn: null,
      findings: [
        { line: null, severity: null },
        { line: 3, severity: 'nit' }
      ]
    }

    assert.deepEqual(withoutUnasked({ answer, schema }), {
      outcome: null,
      findings: [{ line: null }, { line: 3, severity: 'nit' }]
    })
  })
})

describe('fitsSchema', () => {
  const finding = { line: 3, severity: 'nit' }
  const answer = { outcome: 'fixed', findings: [finding] }

  it('accepts an answer in the shape, with or without optional properties', () => {
    for (const given of [
      answer,
      { ...answer, outcome: null, dependsOn: ['a'] },
      { ...answer, findings: [{ line: null }] }
    ]) {
      assert.ok(fitsSchema({ answer: given, schema }), JSON.stringify(given))
    }
  })

  it('refuses one with something missing, of the wrong type, or not in a list of values', () => {
    for (const given of [
      null,
      [],
      { outcome: 'fixed' },
      { ...answer, outcome: 'done' },
      { ...answer, dependsOn: 'a' },
      { ...answer, findings: [{ ...finding, line: '3' }] },
      { ...answer, findings: [{ severity: 'nit' }] }
    ]) {
      assert.ok(!fitsSchema({ answer: given, schema }), JSON.stringify(given))
    }
  })
})
