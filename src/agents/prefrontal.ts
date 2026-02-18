import { Agent, AgentContext } from './base'
import { LLM } from '../llm'
import { Cerebellum } from './cerebellum'
import { OccipitalLobe } from './occipital'
import { ParietalLobe } from './parietal'
import { TemporalLobe } from './temporal'
import { AGENT_MODELS } from '../config'

type Subsystem = 'Cerebellum' | 'Occipital' | 'Parietal' | 'Temporal'

export class PrefrontalCortex extends Agent {

  constructor() {
    super('cortex', new LLM({
      model: AGENT_MODELS.prefrontal.model,
      provider: AGENT_MODELS.prefrontal.provider,
    }))
  }

  public async classify(input: string): Promise<Subsystem> {
    const systemPrompt = `
# Role
You are the Prefrontal Cortex, the decision-making center of the brain.
Your goal is to route the user's request to the most appropriate subsystem.

# Subsystems

1. **Cerebellum**: Handles execution, running commands, writing code, and precise technical tasks.
   - Keywords: execute, run, code, script, install, update.
2. **Occipital**: Handles visual processing.
   - Keywords: image, see, look at, screen, screenshot, visual.
3. **Parietal**: Handles sensory input and context gathering.
   - Keywords: read the file, get context, where am I, current location, environment, status.
4. **Temporal**: Handles memory, history, and conversational retrieval.
   - Keywords: remember, recall, history, what did we talk about, past conversation.

# Output Format
Return ONLY the name of the subsystem.
Just one of the following names: Cerebellum, Occipital,  Parietal, Temporal
`
    const responseStream = await this.llm.chat(input, { systemPrompt })
    let response = ''
    for await (const chunk of responseStream) {
      if (chunk.content) {
        response += chunk.content
      }
    }

    const cleanResponse = response.trim().replace(/[^a-zA-Z]/g, '') as Subsystem

    // Fallback to Cerebellum if unknown or empty
    if (['Cerebellum', 'Occipital', 'Parietal', 'Temporal'].includes(cleanResponse)) {
      return cleanResponse
    }
    throw new Error(`unexpected response from LLM ${cleanResponse}`)
  }

  async process(input: string, context: AgentContext = {}): Promise<Agent> {
    const subsystem = await this.classify(input)

    switch (subsystem) {
      case 'Occipital':
        return new OccipitalLobe(new LLM({
          provider: AGENT_MODELS.occipital.provider,
          model: AGENT_MODELS.occipital.model
        })).process(input, context)
      case 'Parietal':
        return new ParietalLobe(new LLM({
          provider: AGENT_MODELS.parietal.provider,
          model: AGENT_MODELS.parietal.model
        })).process(input, context)
      case 'Temporal':
        return new TemporalLobe(new LLM({
          provider: AGENT_MODELS.temporal.provider,
          model: AGENT_MODELS.temporal.model
        })).process(input, context)
      case 'Cerebellum':
      default:
        // fallback to Cerebellum (Execution)
        return new Cerebellum(new LLM({
          provider: AGENT_MODELS.cerebellum.provider,
          model: AGENT_MODELS.cerebellum.model
        })).process(input, context)
    }
  }
}
