const HOUR_MS = 60 * 60 * 1000
const ZONE = 'Europe/London'

/** The working day, UK time, in hours from midnight: 09:00 to 17:00. */
export const WORKING_DAY = { start: 9, end: 17 }

/** GOV.UK's list of UK bank holidays, by nation. */
const BANK_HOLIDAYS_URL = 'https://www.gov.uk/bank-holidays.json'

/** How long to wait for GOV.UK before going without its list. */
const BANK_HOLIDAYS_TIMEOUT_MS = 10 * 1000

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE })
const clockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric'
})

/**
 * @param {number} time - An instant (ms)
 * @returns {string} Its UK date, as YYYY-MM-DD
 */
const ukDateOf = (time) => dateFormat.format(time)

/**
 * @param {number} time - An instant (ms)
 * @returns {number} How far UK time is ahead of UTC then (ms): 0, or an hour in summer
 */
const ukOffsetAt = (time) => {
  const part = Object.fromEntries(
    clockFormat.formatToParts(time).map(({ type, value }) => [type, value])
  )
  const asUtc = Date.UTC(
    part.year,
    part.month - 1,
    part.day,
    part.hour,
    part.minute,
    part.second
  )
  return asUtc - Math.floor(time / 1000) * 1000
}

/**
 * @param {{ date: string, hours: number }} clock - A UK date (YYYY-MM-DD), and a time on it in hours from midnight
 * @returns {number} That instant (ms)
 */
const ukInstantOf = ({ date, hours }) => {
  const [year, month, day] = date.split('-').map(Number)
  const asUtc = Date.UTC(year, month - 1, day) + hours * HOUR_MS
  return asUtc - ukOffsetAt(asUtc)
}

/**
 * @param {string} date - A date (YYYY-MM-DD)
 * @returns {string} The next day's
 */
const nextDayOf = (date) => {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

/**
 * @param {string} date - A date (YYYY-MM-DD)
 * @returns {boolean} Whether it's a Saturday or Sunday
 */
const isWeekend = (date) => {
  const [year, month, day] = date.split('-').map(Number)
  return [0, 6].includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay())
}

/**
 * Counts time in the working day only: Monday to Friday, 09:00 to 17:00 UK
 * time, leaving out bank holidays. A PR raised at 16:30 on a Friday and
 * reviewed at 09:30 on the Monday waited an hour.
 * @param {Set<string>} holidays - Bank holidays (YYYY-MM-DD)
 * @returns {(span: { start: string, end: string }) => number} The working hours between two times (ISO); 0 if the end is first
 */
export function workingHoursOf(holidays) {
  return ({ start, end }) => {
    const from = Date.parse(start)
    const to = Date.parse(end)
    let total = 0
    for (
      let date = ukDateOf(from);
      date <= ukDateOf(to);
      date = nextDayOf(date)
    ) {
      if (isWeekend(date) || holidays.has(date)) continue
      const opens = ukInstantOf({ date, hours: WORKING_DAY.start })
      const closes = ukInstantOf({ date, hours: WORKING_DAY.end })
      total += Math.max(0, Math.min(to, closes) - Math.max(from, opens))
    }
    return total / HOUR_MS
  }
}

/**
 * Reads England and Wales' bank holidays from GOV.UK, where the repos'
 * contributors work.
 * @param {{ fetch?: typeof globalThis.fetch }} [options] - How to fetch
 * @returns {Promise<Set<string>>} The bank holidays (YYYY-MM-DD), a year or so either side of now
 */
export async function readBankHolidays({ fetch = globalThis.fetch } = {}) {
  const response = await fetch(BANK_HOLIDAYS_URL, {
    signal: AbortSignal.timeout(BANK_HOLIDAYS_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new Error(`GOV.UK bank holidays: HTTP ${response.status}`)
  }
  const { 'england-and-wales': nation } = await response.json()
  return new Set(nation.events.map(({ date }) => date))
}

/**
 * @typedef {object} BankHolidays
 * @property {() => Promise<Set<string> | undefined>} load - Reads the bank holidays once, sharing a read under way; undefined, and read again next time, if GOV.UK couldn't be read
 * @property {() => Set<string> | undefined} known - The bank holidays, if read yet, without waiting
 */

/**
 * The bank holidays, read from GOV.UK once and kept: its list covers a year
 * or so ahead. Without it, working hours leave out weekends only, which is
 * still closer than counting every hour.
 * @param {{ read?: () => Promise<Set<string>>, logger?: Pick<import('./types.js').Logger, 'warn'> }} [options] - How to read them, and where to say a read failed
 * @returns {BankHolidays} The bank holidays
 */
export function createBankHolidays({
  read = readBankHolidays,
  logger = console
} = {}) {
  let known
  let loading
  const load = () => {
    if (known) return Promise.resolve(known)
    loading ??= read()
      .then(
        (holidays) => {
          known = holidays
          return holidays
        },
        (error) => {
          logger.warn(
            `Couldn't read the bank holidays from GOV.UK, so working hours leave out weekends only: ${error.message}`
          )
          return undefined
        }
      )
      .finally(() => {
        loading = undefined
      })
    return loading
  }
  return { load, known: () => known }
}
