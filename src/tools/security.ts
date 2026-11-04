import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import {
  checkCommandSecurity,
  SecurityCheckResult
} from '../security'
import {
  Config,
  loadConfig
} from '../config'

export function getSecurityTools(context: { config?: Config } = {}) {
  const checkCommandSecurityTool = tool(
    async ({ command }): Promise<string> => {
      const config = context.config ?? loadConfig()
      const result: SecurityCheckResult = checkCommandSecurity(command, config)

      return JSON.stringify({
        isSafe: result.isSafe,
        riskLevel: result.riskLevel,
        warningSummary: result.warningSummary,
        normalizedCommand: result.normalizedCommand,
        issues: result.issues.map(i => ({
          type: i.type,
          risk: i.risk,
          message: i.message,
          character: i.character,
          codePoint: i.codePoint,
          resembles: i.resembles
        }))
      }, null, 2)
    },
    {
      name: 'check_command_security',
      description: 'Evaluates a shell command or pasted text for security risks, including destructive commands, homoglyph attacks (confusable unicode characters), invisible characters, Trojan Source bidi overrides, pastejacking, or unsafe execution patterns.',
      schema: z.object({
        command: z.string().describe('The shell command string to evaluate for security risks')
      })
    }
  )

  return [
    checkCommandSecurityTool
  ]
}
