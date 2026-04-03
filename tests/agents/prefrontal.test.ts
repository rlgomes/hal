import { test, expect, beforeAll } from 'vitest'
import { PrefrontalCortex } from '../../src/agents/prefrontal/prefrontal'

import { LLM } from '../../src/llm'

const llm = new LLM({
  agentName: 'prefrontal'
})

beforeAll(async () => {
  await llm.preload()
})

const validations: Record<string, string[]> = {
  'Cerebellum': [
    'list the files in /tmp',
    'update my brew packages',
    'read a file in /var/logs/...',
  ],
  'Brainstem': [
    'run "sleep 5" in the background',
    'list the background tasks',
  ],
  'Occipital': [
    'the image foo.png has how many bars in it ?',
    'what do you see on my screen?',
    'look at my current screen',
  ],
  'Parietal': [
    'where am I?',
    'what is my current location?',
  ],
  'Temporal': [
    'what happened in 1975?',
    'remember my api key?',
    'what do you see in the shell history',
    'how many files do you see in that previous command'
  ]
}

for (const category of Object.keys(validations)) {
  for (const prompt of validations[category]) {
    test(`PrefrontalCortex.classify classiffies "${prompt}" => ${category}`, async () => {
      const cortex = new PrefrontalCortex(llm)
      const classification = await cortex.classify(prompt)
      expect(classification).toMatch(category)
    })
  }
}
