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

  private async identifyRequiredCommandTools(input: string): Promise<string[]> {
    const prompt = `Analyze the following user request and extract ONLY the primary CLI tool names (like 'ffmpeg', 'git', 'curl', 'jq') that are necessary to fulfill it.
If multiple tools are needed, list them separated by commas.
If no specific CLI tools are identifiable or needed, reply with an empty string.
DO NOT include any explanation, arguments to the tools, or other text. ONLY the tool names.

User Request: ${input}`

    const responseStream = await this.llm.chat(prompt, {})
    let response = ''
    for await (const chunk of responseStream) {
      if (chunk.content) {
        response += chunk.content
      }
    }

    const toolsStr = response.trim()
    if (!toolsStr) return []

    return toolsStr.split(',').map(t => t.trim()).filter(t => t.length > 0)
  }

  private async fetchCommandHelp(tool: string): Promise<string> {
    try {
      const { stdout } = await execAsync(`${tool} --help`)
      return stdout.slice(0, 1500)
    } catch (e) {
      try {
        const { stdout } = await execAsync(`man ${tool} | col -bx`)
        return stdout.slice(0, 1500)
      } catch (e2) {
        return ''
      }
    }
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

        const toolsNeeded = await this.identifyRequiredCommandTools(input)
        console.log(`toolsNeeded: ${toolsNeeded}`)

        let toolContext = ''
        for (const tool of toolsNeeded) {
          const helpText = await this.fetchCommandHelp(tool)
          if (helpText) {
            toolContext += `\n<tool_help name="${tool}">\n${helpText}\n</tool_help>\n`
          }
        }

        if (toolContext) {
          input = `${toolContext}\nUser Request: ${input}`
        }
    }

    await agent.preload()
    return agent.process(input, context)
  }
}
