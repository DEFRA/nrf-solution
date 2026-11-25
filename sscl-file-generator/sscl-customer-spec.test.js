import { describe, expect, it } from 'vitest'
import { customerFileSchema, customerLineFields, customerLineSchema, toCustomerFileLines } from './sscl-customer-spec.js'
import { buildCustomerFile, buildCustomerLine } from './test-utils/fixtures.js'

const CUSTOMER_LINE_FIELD_COUNT = 34

describe('customerLineSchema', () => {
  it('accepts a valid line', () => {
    expect(customerLineSchema.validate(buildCustomerLine()).error).toBeUndefined()
  })

  it('accepts a line with no phone, email or contact name', () => {
    const line = buildCustomerLine({ telNo: '', emailAddress: '', contactName: '' })
    expect(customerLineSchema.validate(line).error).toBeUndefined()
  })

  it.each([
    ['a phone number', { telNo: '01632960488', emailAddress: '' }],
    ['an email address', { telNo: '', emailAddress: 'fatima.hughes@example.com' }]
  ])('requires a contact name when the line has %s', (_, overrides) => {
    const line = buildCustomerLine({ ...overrides, contactName: '' })
    expect(customerLineSchema.validate(line).error.message).toBe(
      'contactName is required when telNo or emailAddress is provided'
    )
  })

  it.each([
    ['a customer number without the NRL- prefix', { customerNumber: '123456' }],
    ['a customer name with a pipe', { customerName: 'Millbrook | Homes' }],
    ['an email address with a pipe', { emailAddress: 'a|b@example.com' }],
    ['a country code that is not two capital letters', { countryCode: 'gb' }],
    ['a value in a column that must be blank', { deptCode: 'X' }]
  ])('rejects %s', (_, overrides) => {
    expect(customerLineSchema.validate(buildCustomerLine(overrides)).error).toBeDefined()
  })
})

describe('customerFileSchema', () => {
  it('accepts a valid file', () => {
    expect(customerFileSchema.validate(buildCustomerFile()).error).toBeUndefined()
  })

  it('rejects a trailer record count that does not equal the lines plus header and trailer', () => {
    const file = buildCustomerFile({ trailer: { recordCount: 4 } })
    expect(customerFileSchema.validate(file).error.message).toBe(
      'trailer recordCount must equal lines + header + trailer'
    )
  })

  it('rejects a line that carries another batch ID', () => {
    const file = buildCustomerFile({ lines: [buildCustomerLine({ batchId: 'NRLCUST00000002' })] })
    expect(customerFileSchema.validate(file).error.message).toBe('every record must carry the header batchId')
  })
})

describe('toCustomerFileLines', () => {
  it('writes the header, one row per line and a trailer counting all records', () => {
    const { header, lines } = buildCustomerFile({ lines: [buildCustomerLine(), buildCustomerLine()] })
    const fileLines = toCustomerFileLines({ header, lines })

    expect(fileLines).toHaveLength(4)
    expect(fileLines[0]).toBe('B|NRLCUST00000001|NRL|25-SEP-2026')
    expect(fileLines[1].split('|')).toHaveLength(CUSTOMER_LINE_FIELD_COUNT)
    expect(fileLines[3]).toBe('T|NRLCUST00000001|4')
  })

  it('has one field spec per SOP column', () => {
    expect(customerLineFields).toHaveLength(CUSTOMER_LINE_FIELD_COUNT)
  })
})
