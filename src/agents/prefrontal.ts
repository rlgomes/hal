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
# TASK
Classify the USER PROMPT into exactly ONE category: [Cerebellum, Occipital, Parietal, Temporal].

# CATEGORIES
- Cerebellum:
    Use for ACTION, CODING, MATH, or FILE MANIPULATION.
    (Keywords: write, run, file, list, calculate, script, update)
- Occipital:
    Use for IMAGE ANALYSIS or VISUAL patterns.
    (Keywords: see, look, image, photo, screenshot)
- Parietal:
    Use for SYSTEM STATUS or SENSORS.
    (Keywords: time, status, location, uptime, where am I)
- Temporal:
    Use for MEMORY or HISTORY.
    (Keywords: remember, yesterday, last time, history)

# RULES
1. Take the user prompt and attempt to match it based on keywords and context
   to the categories above.
2. Simply respond with ONLY the category name and just ONE category name.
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
