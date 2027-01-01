import { gptModel, lunaModel, olderAstra, solModel } from './fixtures.js'

const listed = (slug) => ({ slug, visibility: 'list' })

/** What `codex debug models` prints, in no particular order. */
export const codexCatalogue = JSON.stringify({
  models: [
    listed(olderAstra),
    listed(gptModel),
    listed('gpt-5.10-luna'),
    listed(lunaModel),
    listed('gpt-5.9-luna'),
    listed(solModel),
    { slug: 'gpt-9-sol', visibility: 'hide' },
    { slug: 'codex-auto-review', visibility: 'hide' }
  ]
})
