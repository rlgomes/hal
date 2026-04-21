import { Agent, type IterableAIStream } from '../base'
import { LLM, type ChatContext } from '../../llm'

import { Cerebellum } from '../cerebellum/cerebellum'
import { Brainstem } from '../brainstem/brainstem'
import { Occipital } from '../occipital/occipital'
import { Parietal } from '../parietal/parietal'
import { Temporal } from '../temporal/temporal'
import { Measure } from '../../perf'
import { exec } from 'child_process'
import { promisify } from 'util'

const execAsync = promisify(exec)

export type Subsystem = 'Cerebellum' | 'Brainstem' | 'Occipital' | 'Parietal' | 'Temporal'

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

    let cleanResponse = response.replace(/^Classification:\s*/i, '')
    cleanResponse = cleanResponse.replace(/[^a-zA-Z]/g, '').trim()
    cleanResponse = cleanResponse[0].toUpperCase() + cleanResponse.slice(1)

    if (process.env.DEBUG) {
      console.log(`classified as ${cleanResponse}`)
    }

    // Fallback to Cerebellum if unknown or empty
    if (['Cerebellum', 'Brainstem', 'Occipital', 'Parietal', 'Temporal'].includes(cleanResponse)) {
      return cleanResponse as Subsystem
    }

    throw new Error(`unexpected response ${response}`)
  }

  private async fetchCommandHelp(tool: string): Promise<string> {
    try {
      const { stdout } = await execAsync(`${tool} --help`)
      return stdout.slice(0, 1500)
    } catch {
      try {
        const { stdout } = await execAsync(`man ${tool} | col -bx`)
        return stdout.slice(0, 1500)
      } catch {
        return ''
      }
    }
  }

  async process(input: string, context: ChatContext = {}, preclassifiedSubsystem?: Subsystem): Promise<IterableAIStream> {
    const subsystem = preclassifiedSubsystem || await this.classify(input)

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
      default: {
        // fallback to Cerebellum (Execution)
        agent = new Cerebellum(new LLM({ agentName: 'cerebellum' }))
      }
    }

    await agent.preload()
    return agent.process(input, context)
  }
}
