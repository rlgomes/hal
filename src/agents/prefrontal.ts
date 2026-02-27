import { Agent, AgentContext } from './base'
import { LLM } from '../llm'
import { Cerebellum } from './cerebellum'
import { OccipitalLobe } from './occipital'
import { ParietalLobe } from './parietal'
import { TemporalLobe } from './temporal'
import { AGENT_MODELS } from '../config'
import { Measure } from '../perf'

type Subsystem = 'Cerebellum' | 'Occipital' | 'Parietal' | 'Temporal'

export class PrefrontalCortex extends Agent {

  constructor(llm: LLM) {
    super('cortex', llm)
  }

  @Measure()
  public async classify(input: string, context: AgentContext = {}): Promise<Subsystem> {
    const systemPrompt = `
# Role
You are the prefrontal cortex and your main objective is to analyze the users
prompt and decide which area of the brain is best suited for handling that prompt.

# Brain areas
 * Cerebellum:
   * defition: task execution, coding, math, list files, read a file
   * examples: list the files at, read the file
 * Occipital:
   * definition: analyzing images, screenshots
   * examples: analyze the image at 
 * Parietal:
   * definition: situational awareness, system status, or "where" questions
   * examples: what time is it, where am I 
 * Temporal:
   * definition: recalling past interactions, facts from history, or "what happened" questions
   * examples: remember the command

# Rules
 * Only respond with one of the following names: Cerebellum, Occipital, Parietal or Temporal.
 * DO NOT respond with any other conversational fillers or formatting.
 * DO NOT attempt to asnwer the prompt.
`
    const responseStream = await this.llm.chat(input, { systemPrompt }, context.signal)
    let response = ''
    for await (const chunk of responseStream) {
      if (chunk.content) {
        response += chunk.content
      }
    }

    const cleanResponse = response.trim()

    // Fallback to Cerebellum if unknown or empty
    if (['Cerebellum', 'Occipital', 'Parietal', 'Temporal'].includes(cleanResponse)) {
      return cleanResponse as Subsystem
    }

    throw new Error(`unexpected response ${response}`)
  }

  async process(input: string, context: AgentContext = {}): Promise<any> {
    const subsystem = await this.classify(input, context)

    switch (subsystem) {
      case 'Occipital':
        return new OccipitalLobe(new LLM({
          model: AGENT_MODELS.occipital.model
        })).process(input, context)
      case 'Parietal':
        return new ParietalLobe(new LLM({
          model: AGENT_MODELS.parietal.model
        })).process(input, context)
      case 'Temporal':
        return new TemporalLobe(new LLM({
          model: AGENT_MODELS.temporal.model
        })).process(input, context)
      case 'Cerebellum':
      default:
        // fallback to Cerebellum (Execution)
        return new Cerebellum(new LLM({
          model: AGENT_MODELS.cerebellum.model
        })).process(input, context)
    }
  }
}
