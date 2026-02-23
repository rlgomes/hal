import { test, expect } from 'vitest'
import { PrefrontalCortex } from '../src/agents/prefrontal'

import { LLM } from '../src/llm'

const llm = new LLM({
  provider: 'ollama',
  model: 'qwen3:1.7b'
})

test('PrefrontalCortex.classify classiffies cerebellum prompts correctly', async () => {
  const cortex = new PrefrontalCortex(llm)
  let response = await cortex.classify('how many files in tmp?')
  expect(response).toMatch('Cerebellum')
  response = await cortex.classify('how do I update my brew install?')
  expect(response).toMatch('Cerebellum')
})

test('PrefrontalCortex.classify classiffies occipital prompts correctly', async () => {
  const cortex = new PrefrontalCortex(llm)
  let response = await cortex.classify('the image foo.png has how many bars in it ?')
  expect(response).toMatch('Occipital')
  response = await cortex.classify('what do you see on my screen?')
  expect(response).toMatch('Occipital')
})

test('PrefrontalCortex.classify classiffies parietal prompts correctly', async () => {
  const cortex = new PrefrontalCortex(llm)
  let response = await cortex.classify('where am I?')
  expect(response).toMatch('Parietal')
  response = await cortex.classify('what is my current location?')
  expect(response).toMatch('Parietal')
})

test('PrefrontalCortex.classify classiffies temporal prompts correctly', async () => {
  const cortex = new PrefrontalCortex(llm)
  let response = await cortex.classify('what did we discuss yesterday?')
  expect(response).toMatch('Temporal')
  response = await cortex.classify('remember my api key')
  expect(response).toMatch('Temporal')
})
