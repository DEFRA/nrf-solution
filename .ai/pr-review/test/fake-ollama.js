import { mock } from 'node:test'

/** A local model that can hold a conversation and call tools. */
export const localModel = 'qwen4:35b'

/**
 * A fake Ollama.
 * @param {{ loaded?: Array<{ name: string, context_length?: number }>, models?: Array<{ name: string, size?: number, capabilities: string[] }> }} [has] - The models loaded, and all it has, newest first
 * @returns {import('node:test').Mock<(url: string, options?: RequestInit) => Promise<Response>>} How to fetch from it
 */
export const fakeOllama = ({
  loaded = [],
  models = [
    { name: localModel, size: 36e9, capabilities: ['completion', 'tools'] }
  ]
} = {}) => {
  const answers = {
    '/api/ps': { models: loaded },
    '/api/tags': { models },
    '/api/generate': { done: true }
  }
  return mock.fn(async (url) => Response.json(answers[new URL(url).pathname]))
}
