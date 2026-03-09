import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'

import { Cerebellum } from '../cerebellum/cerebellum'
import { Brainstem } from '../brainstem/brainstem'
import { Occipital } from '../occipital/occipital'
import { Parietal } from '../parietal/parietal'
import { Temporal } from '../temporal/temporal'
import { Measure } from '../../perf'

type Subsystem = 'Cerebellum' | 'Brainstem' | 'Occipital' | 'Parietal' | 'Temporal'

export class PrefrontalCortex extends Agent {

  constructor(llm: LLM) {
    super('cortex', llm)
  }

  @Measure()
  public async classify(input: string): Promise<Subsystem> {
    const responseStream = await this.llm.chat(input, {})
    let response = ''
    for await (const chunk of responseStream) {
      if (chunk.content) {
        response += chunk.content
      }
    }

    const cleanResponse = response.trim()

    if (this.llm.options.debug) {
      console.log(`classified as ${cleanResponse}`)
    }

    // Fallback to Cerebellum if unknown or empty
    if (['Cerebellum', 'Brainstem', 'Occipital', 'Parietal', 'Temporal'].includes(cleanResponse)) {
      return cleanResponse as Subsystem
    }

    throw new Error(`unexpected response ${response}`)
  }

  async process(input: string, context: ChatContext = {}): Promise<IterableAIStream> {
    const subsystem = await this.classify(input)

    let agent
    switch (subsystem) {
      case 'Brainstem':
        agent = new Brainstem(new LLM({ agentName: 'brainstem' }))
        break
      case 'Occipital':
        agent = new Occipital(new LLM({ agentName: 'occipital' }))
        break
      case 'Parietal':
        agent = new Parietal(new LLM({ agentName: 'parietal' }))
        break
      case 'Temporal':
        agent = new Temporal(new LLM({ agentName: 'temporal' }))
        break
      case 'Cerebellum':
      default:
        // fallback to Cerebellum (Execution)
        agent = new Cerebellum(new LLM({ agentName: 'cerebellum' }))
    }

    await agent.preload()
    return agent.process(input, context)
  }
}
