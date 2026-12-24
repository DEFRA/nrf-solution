// Helpers every review page shares. Each page sets TOKEN in its own script,
// which runs after this one; these read it when they're called.

// The bridge makes a new token on each start: reload once per token to get it.
const RELOADED_FOR_TOKEN = 'prReviewReloadedForToken'
const reloadForNewToken = () => {
  if (sessionStorage.getItem(RELOADED_FOR_TOKEN) === TOKEN) return false
  sessionStorage.setItem(RELOADED_FOR_TOKEN, TOKEN)
  location.reload()
  return true
}

// Calls the bridge with the page's token. Fails with the bridge's error
// message, or the status if it sent none.
const api = async ({ path, ...options }) => {
  const response = await fetch(path, {
    ...options,
    headers: { ...options.headers, 'x-pr-review-token': TOKEN }
  })
  // Never settles while reloading, so nothing shows an error first.
  if (response.status === 403 && reloadForNewToken()) {
    return new Promise(() => {})
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error ?? `${response.status}`)
  }
  return response
}

// Builds an element with text only, never HTML: PR titles come from GitHub,
// and the rules analysis from a model.
const el = ({ tag, text, className, attrs, children = [] }) => {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  for (const [name, value] of Object.entries(attrs ?? {})) {
    node.setAttribute(name, value)
  }
  node.append(...children)
  return node
}

const plural = ({ count, noun }) => `${count} ${noun}${count === 1 ? '' : 's'}`

// A token count, short: 950, 12k, 1.2M.
const formatTokens = (count) => {
  if (count >= 999_500) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1000) return `${Math.round(count / 1000)}k`
  return String(count)
}

// The submodules applying couldn't switch to the latest main, and why, e.g.
// " Couldn't switch frontend to the latest main (it has uncommitted changes
// on sign-out-with-post), so left it alone."
const describeSkipped = (skipped = []) =>
  skipped.length
    ? ` Couldn't switch ${skipped.map(({ path, reason }) => `${path} to the latest main (${reason})`).join(', or ')}, so left ${skipped.length === 1 ? 'it' : 'them'} alone.`
    : ''

// Written out, as Intl's en-GB short months give "Sept", not "Sep".
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

// A day, e.g. "16 Sep 2026". A plain date (YYYY-MM-DD) is read as
// local, not UTC, so it doesn't move back a day.
const formatDate = (day) => {
  const [year, month, date] = day.split('-').map(Number)
  return `${date} ${MONTHS[month - 1]} ${year}`
}

// Local time of day, e.g. "11:30".
const formatTime = (iso) => {
  const date = new Date(iso)
  return [date.getHours(), date.getMinutes()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}

// Local date and time, e.g. "16 Sep 2026 at 11:30".
const formatDateTime = (iso) => {
  const date = new Date(iso)
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()} at ${formatTime(iso)}`
}
