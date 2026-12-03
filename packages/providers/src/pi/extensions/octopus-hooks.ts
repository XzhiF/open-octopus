import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { isCommandBlocked } from '../security'

/**
 * Octopus safety hooks, as a pi 1.7.0 ExtensionFactory (`(pi) => void`).
 *
 * 0.80.3 wired these through a `{ beforeToolCall }` object passed as
 * `createAgentSession({ extensions })` — but that option never existed, so the
 * hook was inert. In 1.7.0 the correct seam is `pi.on("tool_call")`, whose
 * handler can return `{ block, reason }` to prevent execution. The factory is
 * injected via DefaultResourceLoader `extensionFactories`.
 */
export function createOctopusHooks(): ExtensionFactory {
  return (pi) => {
    pi.on('tool_call', (event) => {
      // Bash / PowerShell tool calls carry the command on `input.command`.
      const command = (event as any)?.input?.command
      if (typeof command === 'string' && isCommandBlocked(command)) {
        return {
          block: true,
          reason: `Command blocked by security policy: ${command.slice(0, 50)}`,
        }
      }
      return undefined
    })
  }
}
