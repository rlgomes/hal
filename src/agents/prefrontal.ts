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
You are acting as the brains prefrontal cortex and your main objective is to
analyze the users prompt and decide which part of the brain is best suited
for handling that prompt.

# Routing options
- Cerebellum
    * task execution, coding, math, or "doing" something new
- Occipital
    * analyzing images, screenshots, or visual patterns
- Parietal
    * situational awareness, system status, or "where" questions
- Temporal
    * recalling past interactions, facts from history, or "what happened" questions

# Rules
 * You MUST return the exactly one of the following names: Cerebellum, Occipital, Parietal or Temporal.
 * DO NOT respond with any other conversational fillers or formatting.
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
      return cleanResponse
    }

    throw new Error(`unexpected response from LLM ${cleanResponse}`)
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
