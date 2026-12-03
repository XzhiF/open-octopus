import { createSdkMcpServer as sdkCreateSdkMcpServer } from '@anthropic-ai/claude-agent-sdk'

/**
 * Wrap the Claude SDK's in-process MCP server factory so the raw tool
 * definitions (name / description / zod inputSchema / handler) ride along on the
 * returned object as a non-enumerable `__octopusTools`.
 *
 * Claude keeps using the native `instance`; the Pi bridge
 * (`pi/mcp-tools-bridge.ts`) reads `__octopusTools` to register the same handlers
 * as Pi custom tools. Server code imports `createSdkMcpServer` from
 * `@octopus/providers`, so this wrapper is transparent there.
 */
export function createSdkMcpServer(options: any): any {
  const server = sdkCreateSdkMcpServer(options)
  try {
    Object.defineProperty(server, '__octopusTools', {
      value: options?.tools ?? [],
      enumerable: false,
      configurable: true,
    })
  } catch {
    // Non-extensible server object — Pi simply sees no tools to bridge.
  }
  return server
}
