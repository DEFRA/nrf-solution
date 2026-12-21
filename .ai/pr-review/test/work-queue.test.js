import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createWorkQueue } from '../src/work-queue.js'

// Work that runs until it's told to finish, noting that it started.
const held = ({ started, name }) => {
  let finish
  const done = new Promise((resolve) => {
    finish = resolve
  })
  return {
    task: () => {
      started.push(name)
      return done
    },
    finish: async () => {
      finish()
      await settle()
    }
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('createWorkQueue', () => {
  it('runs work in different repos at once, up to the limit', async () => {
    const started = []
    const enqueue = createWorkQueue({ atOnce: 2, onError: () => {} })
    const work = ['backend', 'frontend', 'admin'].map((repo) => {
      const one = held({ started, name: repo })
      enqueue(one.task, { repo })
      return one
    })
    await settle()
    assert.deepEqual(started, ['backend', 'frontend'])

    await work[0].finish()
    assert.deepEqual(started, ['backend', 'frontend', 'admin'])
  })

  it('runs work in the same repo in turn, letting other repos past', async () => {
    const started = []
    const enqueue = createWorkQueue({ atOnce: 5, onError: () => {} })
    const first = held({ started, name: 'backend 1' })
    const second = held({ started, name: 'backend 2' })
    const other = held({ started, name: 'frontend' })

    enqueue(first.task, { repo: 'backend' })
    enqueue(second.task, { repo: 'backend' })
    enqueue(other.task, { repo: 'frontend' })
    await settle()
    assert.deepEqual(started, ['backend 1', 'frontend'])

    await first.finish()
    assert.deepEqual(started, ['backend 1', 'frontend', 'backend 2'])
  })

  it('runs work with no repo on its own, once the work before it finishes', async () => {
    const started = []
    const enqueue = createWorkQueue({ atOnce: 5, onError: () => {} })
    const own = held({ started, name: 'backend' })
    const review = held({ started, name: 'review' })
    const later = held({ started, name: 'frontend' })

    enqueue(own.task, { repo: 'backend' })
    enqueue(review.task)
    enqueue(later.task, { repo: 'frontend' })
    await settle()
    assert.deepEqual(started, ['backend'])

    await own.finish()
    assert.deepEqual(started, ['backend', 'review'])

    await review.finish()
    assert.deepEqual(started, ['backend', 'review', 'frontend'])
  })

  it('prepares once for work in repos running together, and again after work on its own', async () => {
    const started = []
    const prepare = mock.fn(async () => {
      started.push('prepare')
    })
    const enqueue = createWorkQueue({ atOnce: 5, prepare, onError: () => {} })
    const backend = held({ started, name: 'backend' })
    const frontend = held({ started, name: 'frontend' })
    const review = held({ started, name: 'review' })
    const admin = held({ started, name: 'admin' })

    enqueue(backend.task, { repo: 'backend' })
    await settle()
    enqueue(frontend.task, { repo: 'frontend' })
    enqueue(review.task)
    enqueue(admin.task, { repo: 'admin' })
    await settle()
    await backend.finish()
    await frontend.finish()
    await review.finish()

    assert.deepEqual(started, [
      'prepare',
      'backend',
      'frontend',
      'review',
      'prepare',
      'admin'
    ])
  })

  it('reports a failure and carries on with the next work', async () => {
    const started = []
    const onError = mock.fn()
    const enqueue = createWorkQueue({ atOnce: 5, onError })

    enqueue(async () => {
      throw new Error('checkout failed')
    })
    enqueue(held({ started, name: 'review' }).task)
    await settle()

    assert.match(onError.mock.calls[0].arguments[0].message, /checkout failed/)
    assert.deepEqual(started, ['review'])
  })
})
