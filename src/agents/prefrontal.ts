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
# TASK: Classify the user input into ONE category: Cerebellum, Occipital, Parietal, or Temporal.

# RULES:
- Reply with ONLY the category name.
- NO other text.

# CATEGORIES:
- Cerebellum: coding, math, files, terminal commands, execution.
- Occipital: images, screenshots, vision.
- Parietal: location, time, system status, "where".
- Temporal: memory, history, past facts.

# EXAMPLES:
User: "list the files in /tmp"
Target: Cerebellum

User: "what is my current location" "where am I"
Target: Parietal

User: "remember my api key" "what did we discuss yesterday"
Target: Temporal

User: "what is in this screenshot"
Target: Occipital

# INPUT:
User: {{user_query}}
Target:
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
