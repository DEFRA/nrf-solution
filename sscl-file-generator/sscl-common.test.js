import { describe, expect, it } from 'vitest'
import joi from 'joi'
import { blankField, oracleDate, optionalText, sharesHeaderBatchId, text, toDelimitedLine } from './sscl-common.js'

const fields = [
  { key: 'recordType', column: 'RECORD_TYPE', schema: joi.string() },
  { key: 'batchId', column: 'BATCH_ID', schema: joi.string() },
  { key: 'amount', column: 'AMOUNT', schema: joi.number() }
]

describe('text', () => {
  it('accepts a value within the length limit', () => {
    expect(text(10).validate('Acme Ltd').error).toBeUndefined()
  })

  it('rejects a value over the length limit', () => {
    expect(text(3).validate('Acme').error).toBeDefined()
  })

  it.each([
    ['a pipe', 'Acme | Ltd'],
    ['a line feed', 'Acme\nLtd'],
    ['a carriage return', 'Acme\rLtd']
  ])('rejects a value containing %s', (_, value) => {
    expect(text(240).validate(value).error.message).toContain('no pipe or line break')
  })
})

describe('optionalText', () => {
  it('accepts an empty value', () => {
    expect(optionalText(10).validate('').error).toBeUndefined()
  })

  it('rejects a pipe', () => {
    expect(optionalText(10).validate('a|b').error).toBeDefined()
  })
})

describe('oracleDate', () => {
  it.each(['25-SEP-2026', '25-Nov-2026', '25-Sep-26', '25-SEP-2026 14:30:00'])('accepts %s', (value) => {
    expect(oracleDate.validate(value).error).toBeUndefined()
  })

  it.each(['2026-09-25', '25/09/2026', '25-SEPT-2026', '25-SEP-226'])('rejects %s', (value) => {
    expect(oracleDate.validate(value).error).toBeDefined()
  })
})

describe('blankField', () => {
  it('accepts only an empty value', () => {
    const { schema } = blankField('deptCode', 'DEPT_CODE')
    expect(schema.validate('').error).toBeUndefined()
    expect(schema.validate('X').error).toBeDefined()
  })
})

describe('toDelimitedLine', () => {
  it('joins the values in field order and blanks missing ones', () => {
    expect(toDelimitedLine({ fields, record: { amount: 12.5, recordType: 'L' } })).toBe('L||12.5')
  })

  it('adds a trailing pipe when asked', () => {
    expect(toDelimitedLine({ fields, record: { recordType: 'B', batchId: 'B1' }, trailingDelimiter: true })).toBe('B|B1||')
  })
})

describe('sharesHeaderBatchId', () => {
  it('is true when every record carries the header batch ID', () => {
    expect(sharesHeaderBatchId({ header: { batchId: 'B1' }, records: [{ batchId: 'B1' }, { batchId: 'B1' }] })).toBe(true)
  })

  it('is false when a record carries another batch ID', () => {
    expect(sharesHeaderBatchId({ header: { batchId: 'B1' }, records: [{ batchId: 'B1' }, { batchId: 'B2' }] })).toBe(false)
  })
})
