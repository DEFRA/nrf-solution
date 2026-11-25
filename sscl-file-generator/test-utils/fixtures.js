export const CUSTOMER_BATCH_ID = 'NRLCUST00000001'
export const INVOICE_BATCH_ID = 'NRLINV000000001'
export const CUSTOMER_NUMBER = 'NRL-123456'

/**
 * @param {Record<string, string>} [overrides]
 * @returns {Record<string, string>}
 */
export const buildCustomerLine = (overrides = {}) => ({
  recordType: 'L',
  batchId: CUSTOMER_BATCH_ID,
  customerNumber: CUSTOMER_NUMBER,
  deptCode: '',
  customerNumberAlt: '',
  customerName: 'Millbrook Homes Ltd',
  customerAddressRef: CUSTOMER_NUMBER,
  primarySiteFlag: 'Y',
  address1: '12 Mill Lane',
  townOrCity: 'Norwich',
  postCode: 'NR1 3XU',
  telNo: '01632960488',
  contactName: 'Fatima Hughes',
  profileClass: 'NRL Standard',
  countryCode: 'GB',
  emailAddress: 'fatima.hughes@example.com',
  ...overrides
})

/**
 * @param {object} [params]
 * @param {Record<string, string>[]} [params.lines]
 * @param {Record<string, string | number>} [params.trailer] - fields that override the matching trailer
 * @returns {{ header: Record<string, string>, lines: Record<string, string>[], trailer: Record<string, string | number> }}
 */
export const buildCustomerFile = ({ lines = [buildCustomerLine()], trailer = {} } = {}) => ({
  header: { recordType: 'B', batchId: CUSTOMER_BATCH_ID, source: 'NRL', batchDate: '25-SEP-2026' },
  lines,
  trailer: { recordType: 'T', batchId: CUSTOMER_BATCH_ID, recordCount: lines.length + 2, ...trailer }
})

/**
 * @param {Record<string, string | number>} [overrides]
 * @returns {Record<string, string | number>}
 */
export const buildInvoiceLine = (overrides = {}) => ({
  recordType: 'L',
  batchId: INVOICE_BATCH_ID,
  trxNumber: 'NRLINV2',
  trxDate: '25-Nov-2026',
  trxCurrency: 'GBP',
  trxType: 'NRL Invoice',
  trxComments: 'Invoice Additional Information (Printed on Invoice)',
  taxCode: 'UK OUT OF SCOPE',
  lineNumber: 1,
  lineQuantity: 1,
  lineUom: 'Ea',
  lineUnitPrice: 145,
  lineDescription: 'Nature Restoration Levy',
  memoLineName: 'NRL001',
  custAccountRef: CUSTOMER_NUMBER,
  printingOption: 'PRI',
  lineType: 'LINE',
  amount: 145,
  salespersonNumber: '99999999',
  headerAttributeCategory: 'NRL Invoice',
  headerAttribute11: 'NRL-307519',
  ...overrides
})

/**
 * @param {object} [params]
 * @param {Record<string, string | number>[]} [params.lines]
 * @param {Record<string, string | number>} [params.trailer] - fields that override the matching trailer
 * @returns {{ header: Record<string, string>, lines: Record<string, string | number>[], trailer: Record<string, string | number> }}
 */
export const buildInvoiceFile = ({ lines = [buildInvoiceLine()], trailer = {} } = {}) => ({
  header: { recordType: 'B', batchId: INVOICE_BATCH_ID, batchDate: '25-Nov-2026', source: 'NRL' },
  lines,
  trailer: {
    recordType: 'T',
    batchId: INVOICE_BATCH_ID,
    trxLineCount: lines.length,
    trxAmount: lines.reduce((sum, line) => sum + Number(line.amount), 0),
    trxDistCount: 0,
    ...trailer
  }
})
