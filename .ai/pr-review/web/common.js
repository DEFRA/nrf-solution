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

// A model as people call it: claude-opus-5-6 is "Opus 5.6", gpt-6.3-astra is
// "GPT-6.3 Astra", and any other is as it is.
const modelName = (model) => {
  const capital = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`
  const [, claude, major, minor] =
    /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:\D.*)?$/.exec(model) ?? []
  if (claude) return `${capital(claude)} ${minor ? `${major}.${minor}` : major}`
  const [, version, gpt] = /^gpt-([\d.]+)-([a-z]+)$/.exec(model) ?? []
  if (gpt) return `GPT-${version} ${capital(gpt)}`
  return /^[a-z]+$/.test(model) ? capital(model) : model
}

// What each of a coding agent's models does, a line each.
const describeModels = ({ review, repeats, humanComments }) => [
  `${modelName(review)} for reviews, fixes and rule changes`,
  `${modelName(repeats)} to spot repeated comments`,
  `${modelName(humanComments)} to sort people's comments`
]

// A model's size, e.g. "14 GB".
const formatSize = (bytes) => `${Math.max(1, Math.round(bytes / 1e9))} GB`

// A model to pick, e.g. "gpt-oss:20b (14 GB, thinking)".
const describeChoice = ({ name, size, canThink }) =>
  `${name} (${formatSize(size)}, ${canThink ? 'thinking' : 'no thinking'})`

// The models Ollama could use, to pick one from. One picked but since deleted
// is shown too, so picking any other is a change.
const modelPicker = ({ choices, model, isDisabled, onPick }) => {
  const isGone = !choices.some(({ name }) => name === model)
  const select = el({
    tag: 'select',
    attrs: { 'aria-label': 'Model in Ollama' },
    children: [
      ...(isGone ? [el({ tag: 'option', text: model })] : []),
      ...choices.map((choice) =>
        el({
          tag: 'option',
          text: describeChoice(choice),
          attrs: { value: choice.name }
        })
      )
    ]
  })
  select.value = model
  select.disabled = isDisabled
  select.onchange = () => onPick(select.value)
  return select
}

// Where a local model runs, and whether it's ready: short, to fit one line.
const describeLocal = (needsLoading) => [
  `Runs on this machine. ${needsLoading ? 'Loads when a run starts.' : 'Loaded now.'}`
]

// What stops a coding agent being used, and the command that fixes it, if
// one does, or a button to sign in.
const describeProblem = ({ notReady, onSignIn }) => {
  const { problem, fix, needsSignIn } = notReady
  const said = el({ tag: 'span', text: problem, className: 'not-ready' })
  if (needsSignIn) {
    const button = el({
      tag: 'button',
      text: 'Sign in',
      attrs: { type: 'button' }
    })
    button.onclick = onSignIn
    return [said, button]
  }
  if (!fix) return [said]
  return [
    said,
    el({ tag: 'span', text: 'In a terminal, run:' }),
    el({ tag: 'code', text: fix })
  ]
}

// Says a newer version is out, as each only knows the models there were when
// it was released.
const updateHint = ({ version, fix }) => [
  el({
    tag: 'span',
    className: 'not-ready',
    text: `Version ${version} is out, and may have newer models. In a terminal, run:`
  }),
  el({ tag: 'code', text: fix })
]

// One coding agent to choose, with the models it uses, or what stops it
// being used. Ollama's model can be picked whether or not it's chosen.
const harnessChoice = ({ harness, chosen, onChoose, onPick, onSignIn }) => {
  const { name, label, models, needsLoading, choices, newer, notReady } =
    harness
  const radio = el({
    tag: 'input',
    attrs: { type: 'radio', name: 'harness', value: name }
  })
  radio.checked = name === chosen
  radio.disabled = Boolean(notReady) && name !== chosen
  radio.onchange = () => onChoose(harness)
  const lines = () =>
    (choices ? describeLocal(needsLoading) : describeModels(models)).map(
      (text) => el({ tag: 'span', text })
    )
  return el({
    tag: 'div',
    className: 'harness-choice',
    children: [
      el({ tag: 'label', children: [radio, label] }),
      el({
        tag: 'div',
        className: 'harness-about muted',
        children: [
          ...(choices
            ? [
                modelPicker({
                  choices,
                  model: models.review,
                  // Picking another can't fix what a command has to.
                  isDisabled: Boolean(notReady?.fix),
                  onPick
                })
              ]
            : []),
          ...(notReady ? describeProblem({ notReady, onSignIn }) : lines()),
          ...(newer && !notReady ? updateHint(newer) : [])
        ]
      })
    ]
  })
}

// The button, top right, that says which coding agent does the work. It says
// what it's for until that's known.
const harnessButton = () => {
  const label = el({ tag: 'span', text: 'Harness' })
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
  const show = ({ label: agent, notReady }) => {
    label.textContent = agent
    button.setAttribute('aria-label', `Harness: ${agent}`)
    button.classList.toggle('not-ready', Boolean(notReady))
  }
  return { button, show }
}

// The panel it opens: the coding agents to choose from, and a message below.
const harnessPanel = () => {
  const intro = [
    el({ tag: 'legend', text: 'Harness' }),
    el({
      tag: 'p',
      className: 'muted',
      text: 'Runs headless on your own plan or machine, never with an API key. A change applies to the next run, not one under way.'
    })
  ]
  const choices = el({ tag: 'fieldset', children: intro })
  const message = el({ tag: 'p', attrs: { role: 'status' } })
  const panel = el({
    tag: 'div',
    attrs: { id: 'harness-panel', popover: '' },
    children: [choices, message]
  })
  const say = (text) => {
    message.textContent = text
  }
  // Redrawing drops the focus from the choice just made, so it's put back.
  const show = (rows) => {
    const focused = choices.contains(document.activeElement)
      ? document.activeElement.tagName
      : null
    choices.replaceChildren(...intro, ...rows)
    if (!focused) return
    const redrawn = focused === 'SELECT' ? 'select' : 'input:checked'
    choices.querySelector(redrawn)?.focus()
  }
  return { panel, say, show }
}

// Signs in to a coding agent. The bridge answers once you've finished in the
// browser. The button stays, to start again if you close the tab, and then
// only the last try for that agent says how it went.
const harnessSignIn = ({ say, onDone }) => {
  const tries = new Map()
  return async ({ name, label }) => {
    const latest = (tries.get(name) ?? 0) + 1
    tries.set(name, latest)
    say(`Finish signing in to ${label} in your browser.`)
    let problem = ''
    try {
      await api({ path: `/api/harnesses/${name}/sign-in`, method: 'POST' })
    } catch (error) {
      problem = `${label}: ${error.message}`
    }
    if (latest !== tries.get(name)) return
    await onDone()
    say(problem)
  }
}

// The button and panel that choose the coding agent.
const showHarnessPicker = ({ onChange = () => {} } = {}) => {
  const { button, show: showChosen } = harnessButton()
  const { panel, say, show } = harnessPanel()
  let shown

  const change = async (setting) => {
    say('')
    try {
      await api({
        path: '/api/settings',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setting)
      })
      onChange()
    } catch (error) {
      say(`Couldn't change it: ${error.message}`)
      // Redrawn even if nothing changed, to undo the choice.
      shown = undefined
    }
    await load()
  }

  const signIn = harnessSignIn({
    say,
    onDone: async () => {
      await load()
      onChange()
    }
  })

  const rowsOf = ({ chosen, harnesses }) =>
    harnesses.map((harness) =>
      harnessChoice({
        harness,
        chosen,
        onChoose: ({ name }) => change({ harness: name }),
        onPick: (ollamaModel) => change({ ollamaModel }),
        onSignIn: () => signIn(harness)
      })
    )

  const load = async () => {
    try {
      const body = await (await api({ path: '/api/harnesses' })).json()
      // Left alone if it's the same, so a dropdown you've opened stays open.
      const latest = JSON.stringify(body)
      if (latest === shown) return
      shown = latest
      showChosen(body.harnesses.find(({ name }) => name === body.chosen))
      show(rowsOf(body))
    } catch (error) {
      say(`Couldn't read the harnesses: ${error.message}`)
    }
  }

  // Under the button, and read again, in case you've just signed in to one.
  panel.addEventListener('beforetoggle', ({ newState }) => {
    button.setAttribute('aria-expanded', String(newState === 'open'))
    if (newState !== 'open') return
    const { bottom, right } = button.getBoundingClientRect()
    panel.style.top = `${bottom + 6}px`
    panel.style.left = `${right}px`
    say('')
    load()
  })
  document.getElementById('harness').append(button, panel)
  load()
}
