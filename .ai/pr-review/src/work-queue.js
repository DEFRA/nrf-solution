/**
 * @typedef {object} Waiting
 * @property {() => Promise<void>} task - The work
 * @property {string} [repo] - The repo it works in, if it can run alongside work in other repos
 */

/**
 * Queues work that uses the workspace. Work on one of your PRs, which has its
 * own worktree, runs alongside work in other repos, up to atOnce at a time;
 * work in the same repo takes turns, as it shares the repo's git folder.
 * Anything else, such as a review, checks out code into the workspace's
 * shared folders, so it runs on its own: it waits for the work running to
 * finish, and work queued after it waits for it. Work in repos starting with
 * none running first waits for prepare, which the rest of the batch shares.
 * A failure is logged, so it doesn't stop later work.
 * @param {{ atOnce: number, prepare?: () => Promise<void>, onError: (error: unknown) => void }} options - How much work in different repos runs at once, what to do before a batch of it, and what to do with a failure
 * @returns {import('./types.js').Enqueue} How to queue work
 */
export function createWorkQueue({ atOnce, prepare = async () => {}, onError }) {
  /** @type {Waiting[]} */
  const waiting = []
  /** @type {Set<Waiting>} */
  const running = new Set()
  /** @type {Promise<void>} */
  let prepared = Promise.resolve()

  const isRunningAlone = () => [...running].some((work) => !work.repo)
  const isRepoBusy = (repo) => [...running].some((work) => work.repo === repo)

  const start = (work) => {
    if (work.repo && running.size === 0) {
      prepared = Promise.resolve().then(prepare)
    }
    waiting.splice(waiting.indexOf(work), 1)
    running.add(work)
    const ready = work.repo ? prepared : Promise.resolve()
    ready
      .then(work.task)
      .catch(onError)
      .finally(() => {
        running.delete(work)
        startWhatCan()
      })
  }

  // In the order queued, until work that runs on its own: it starts once
  // nothing is running, and nothing queued after it starts before it.
  function startWhatCan() {
    for (const work of [...waiting]) {
      if (!work.repo) {
        if (running.size === 0) {
          start(work)
        }
        return
      }
      if (
        !isRunningAlone() &&
        running.size < atOnce &&
        !isRepoBusy(work.repo)
      ) {
        start(work)
      }
    }
  }

  return (task, { repo } = {}) => {
    waiting.push({ task, repo })
    startWhatCan()
  }
}
