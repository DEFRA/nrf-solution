import { describe, expect, it } from 'vitest'
import { invoiceFileSchema, invoiceLineFields, invoiceLineSchema, toInvoiceFileLines } from './sscl-invoice-spec.js'
import { buildInvoiceFile, buildInvoiceLine } from './test-utils/fixtures.js'

const INVOICE_LINE_FIELD_COUNT = 85

describe('invoiceLineSchema', () => {
  it('accepts a valid line', () => {
    expect(invoiceLineSchema.validate(buildInvoiceLine()).error).toBeUndefined()
  })

  it('accepts a credit note line with a negative amount', () => {
    const line = buildInvoiceLine({ trxType: 'NRL Credit Note', lineUnitPrice: -145, amount: -145 })
    expect(invoiceLineSchema.validate(line).error).toBeUndefined()
  })

  it('accepts a line with a salesperson name but no number', () => {
    const line = buildInvoiceLine({ salespersonNumber: '', salespersonName: 'Finance Team' })
    expect(invoiceLineSchema.validate(line).error).toBeUndefined()
  })

  it('rejects an amount that does not equal quantity times unit price', () => {
    const line = buildInvoiceLine({ lineQuantity: 2, lineUnitPrice: 145, amount: 145 })
    expect(invoiceLineSchema.validate(line).error.message).toBe('amount must equal lineQuantity × lineUnitPrice')
  })

  it('rejects a line with neither a salesperson number nor a name', () => {
    const line = buildInvoiceLine({ salespersonNumber: '', salespersonName: '' })
    expect(invoiceLineSchema.validate(line).error.message).toBe('salespersonNumber or salespersonName is required')
  })

  it.each([
    ['a currency other than GBP', { trxCurrency: 'EUR' }],
    ['an unknown VAT code', { taxCode: 'UK STANDARD' }],
    ['an unknown transaction category', { headerAttributeCategory: 'NRL Refund' }],
    ['a line description with a line break', { lineDescription: 'Nature Restoration\nLevy' }],
    ['a customer reference without the NRL- prefix', { custAccountRef: '123456' }]
  ])('rejects %s', (_, overrides) => {
    expect(invoiceLineSchema.validate(buildInvoiceLine(overrides)).error).toBeDefined()
  })
})

describe('invoiceFileSchema', () => {
  it('accepts a valid file with two transactions', () => {
    const file = buildInvoiceFile({
      lines: [
        buildInvoiceLine(),
        buildInvoiceLine({ lineNumber: 2, lineUnitPrice: 29, amount: 29 }),
        buildInvoiceLine({ trxNumber: 'NRLINV3' })
      ]
    })
    expect(invoiceFileSchema.validate(file).error).toBeUndefined()
  })

  it('rejects a trailer line count that does not equal the number of lines', () => {
    const file = buildInvoiceFile({ trailer: { trxLineCount: 2 } })
    expect(invoiceFileSchema.validate(file).error.message).toBe(
      'trailer trxLineCount must equal the number of line records'
    )
  })

  it('rejects a trailer amount that does not equal the sum of the lines', () => {
    const file = buildInvoiceFile({ trailer: { trxAmount: 146 } })
    expect(invoiceFileSchema.validate(file).error.message).toBe('trailer trxAmount must equal the sum of line amounts')
  })

  it('rejects a line that carries another batch ID', () => {
    const file = buildInvoiceFile({ lines: [buildInvoiceLine({ batchId: 'NRLINV000000002' })] })
    expect(invoiceFileSchema.validate(file).error.message).toBe('every record must carry the header batchId')
  })

  it('rejects line numbers that do not run from 1', () => {
    const file = buildInvoiceFile({ lines: [buildInvoiceLine({ lineNumber: 2 })] })
    expect(invoiceFileSchema.validate(file).error.message).toBe('transaction NRLINV2 line numbers must run 1..n')
  })

  it('rejects lines of one transaction with different header values', () => {
    const file = buildInvoiceFile({
      lines: [buildInvoiceLine(), buildInvoiceLine({ lineNumber: 2, headerAttribute11: 'NRL-999999' })]
    })
    expect(invoiceFileSchema.validate(file).error.message).toBe(
      'transaction NRLINV2 lines must share the same header-level values'
    )
  })
})

describe('toInvoiceFileLines', () => {
  it('writes the header and trailer with a trailing pipe, and totals the lines', () => {
    const { header, lines } = buildInvoiceFile({
      lines: [buildInvoiceLine(), buildInvoiceLine({ lineNumber: 2, lineUnitPrice: 0.1, amount: 0.1 })]
    })
    const fileLines = toInvoiceFileLines({ header, lines })

    expect(fileLines).toHaveLength(4)
    expect(fileLines[0]).toBe('B|NRLINV000000001|25-Nov-2026|NRL|')
    expect(fileLines[1].split('|')).toHaveLength(INVOICE_LINE_FIELD_COUNT)
    expect(fileLines[3]).toBe('T|NRLINV000000001|2|145.1|0|')
  })

  it('has one field spec per column in the example file', () => {
    expect(invoiceLineFields).toHaveLength(INVOICE_LINE_FIELD_COUNT)
  })
})
