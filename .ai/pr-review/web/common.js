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

// A model as people call it: "Opus" for Claude Code's short names; an exact
// ID, such as gpt-6.3-astra, as it is.
const modelName = (model) =>
  /^[a-z]+$/.test(model)
    ? `${model.charAt(0).toUpperCase()}${model.slice(1)}`
    : model

// What each of a coding agent's models does, a line each.
const describeModels = ({ review, repeats, humanComments }) => [
  `${modelName(review)} for reviews, fixes and rule changes`,
  `${modelName(repeats)} to spot repeated comments`,
  `${modelName(humanComments)} to sort people's comments`
]

// Says the model Ollama would use isn't loaded. The run loads it itself, so
// it can still be chosen.
const notLoaded = (model) =>
  el({
    tag: 'span',
    className: 'not-ready',
    text: `${model} isn't loaded in Ollama. The next run will load it first.`
  })

// One coding agent to choose, with the models it uses, or what stops it
// being used and the command that fixes it.
const harnessChoice = ({ harness, chosen, onChoose }) => {
  const { name, label, models, needsLoading, notReady } = harness
  // One model of your own does everything, so it's named beside the agent.
  const isLocal = name === 'ollama'
  const title = isLocal && models ? `${label} (${models.review})` : label
  const radio = el({
    tag: 'input',
    attrs: { type: 'radio', name: 'harness', value: name }
  })
  radio.checked = name === chosen
  radio.disabled = Boolean(notReady) && name !== chosen
  radio.onchange = () => onChoose(harness)
  const about = notReady
    ? [
        el({ tag: 'span', text: notReady.problem, className: 'not-ready' }),
        el({ tag: 'span', text: 'In a terminal, run:' }),
        el({ tag: 'code', text: notReady.fix })
      ]
    : (isLocal
        ? ['Runs on this machine, for all the work, without a plan']
        : describeModels(models)
      )
        .map((text) => el({ tag: 'span', text }))
        .concat(needsLoading ? [notLoaded(models.review)] : [])
  return el({
    tag: 'div',
    className: 'harness-choice',
    children: [
      el({ tag: 'label', children: [radio, title] }),
      el({ tag: 'div', className: 'harness-about muted', children: about })
    ]
  })
}

// The button, top right, that says which coding agent does the work, and the
// panel it opens to choose another.
const showHarnessPicker = ({ onChange = () => {} } = {}) => {
  // Says what it's for until the agent chosen is known.
  const label = el({ tag: 'span', text: 'Coding agent' })
  const button = el({
    tag: 'button',
    className: 'toggle',
    attrs: {
      type: 'button',
      popovertarget: 'harness-panel',
      'aria-expanded': 'false'
    },
    children: [label, el({ tag: 'span', className: 'marker' })]
  })
  const choices = el({
    tag: 'fieldset',
    children: [el({ tag: 'legend', text: 'Coding agent' })]
  })
  const message = el({ tag: 'p', attrs: { role: 'status' } })
  const panel = el({
    tag: 'div',
    attrs: { id: 'harness-panel', popover: '' },
    children: [
      choices,
      message,
      el({
        tag: 'p',
        className: 'muted',
        text: 'Runs headless on your own plan or machine, never with an API key. A change applies to the next run, not one under way.'
      })
    ]
  })

  const choose = async ({ name }) => {
    message.textContent = ''
    try {
      await api({
        path: '/api/settings',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harness: name })
      })
      onChange()
    } catch (error) {
      message.textContent = `Couldn't change it: ${error.message}`
    }
    await load()
  }

  const load = async () => {
    try {
      const { chosen, harnesses } = await (
        await api({ path: '/api/harnesses' })
      ).json()
      const current = harnesses.find(({ name }) => name === chosen)
      label.textContent = current.label
      button.setAttribute('aria-label', `Coding agent: ${current.label}`)
      button.classList.toggle('not-ready', Boolean(current.notReady))
      const focused = choices.contains(document.activeElement)
      choices.replaceChildren(
        choices.firstElementChild,
        ...harnesses.map((harness) =>
          harnessChoice({ harness, chosen, onChoose: choose })
        )
      )
      // Redrawing drops the focus from the choice just made.
      if (focused) choices.querySelector('input:checked').focus()
    } catch (error) {
      message.textContent = `Couldn't read the coding agents: ${error.message}`
    }
  }

  // Under the button, and read again, in case you've just signed in to one.
  panel.addEventListener('beforetoggle', ({ newState }) => {
    button.setAttribute('aria-expanded', String(newState === 'open'))
    if (newState !== 'open') return
    const { bottom, right } = button.getBoundingClientRect()
    panel.style.top = `${bottom + 6}px`
    panel.style.left = `${right}px`
    message.textContent = ''
    load()
  })
  document.getElementById('harness').append(button, panel)
  load()
}
