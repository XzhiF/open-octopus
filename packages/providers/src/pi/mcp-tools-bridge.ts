import { z } from 'zod'
import { zodToJsonSchema } from 'zod-to-json-schema'

/**
 * Bridge in-process Claude-SDK MCP servers to Pi custom tools.
 *
 * The server builds its control tools (workflow / task / memory / cabin) via
 * `createSdkMcpServer({ tools: [tool(...)] })` and passes them to the provider as
 * `options.mcpServers`. Our `createSdkMcpServer` wrapper tags each server with the
 * raw `__octopusTools`, so here we can register the same name / description /
 * zod-schema / handler as Pi `ToolDefinition`s. Claude keeps using its native MCP
 * server; Pi gets equivalent tools.
 *
 * Pi custom tool `parameters` is a JSON Schema; `execute` returns
 * `{ content: [{ type: 'text', text }], isError? }`.
 */

export function mcpServersToPiTools(
  mcpServers: Record<string, unknown> | undefined,
): any[] {
  if (!mcpServers) return []
  const out: any[] = []
  for (const [serverName, cfg] of Object.entries(mcpServers)) {
    const tools = (cfg as { __octopusTools?: unknown })?.__octopusTools
    if (!Array.isArray(tools)) continue
    for (const def of tools) {
      if (!def || typeof def.name !== 'string' || typeof def.handler !== 'function') continue
      out.push(toPiTool(serverName, def))
    }
  }
  return out
}

function toPiTool(serverName: string, def: { name: string; description?: string; inputSchema?: unknown; handler: Function }): any {
  return {
    name: def.name,
    label: def.name,
    description: def.description ?? def.name,
    promptSnippet: `${serverName}.${def.name}`,
    parameters: shapeToJsonSchema(def.inputSchema),
    execute: async (_toolCallId: string, args: Record<string, unknown>, signal?: AbortSignal) => {
      // Pi custom tools receive the run's AbortSignal as the 3rd argument. Pass it
      // through as `extra.signal` so long-running in-process tools (e.g. moa_run)
      // can abort their child work when the user presses stop.
      const res: any = await def.handler(args ?? {}, { signal })
      const content = Array.isArray(res?.content)
        ? res.content
        : [{ type: 'text', text: typeof res === 'string' ? res : JSON.stringify(res ?? '') }]
      return res?.isError ? { content, isError: true } : { content }
    },
  }
}

/** Zod raw shape → JSON Schema (Pi accepts plain JSON Schema for `parameters`). */
function shapeToJsonSchema(shape: unknown): Record<string, unknown> {
  if (!shape || typeof shape !== 'object' || Object.keys(shape as object).length === 0) {
    return { type: 'object', properties: {} }
  }
  try {
    const schema = zodToJsonSchema(z.object(shape as z.ZodRawShape), {
      $refStrategy: 'none',
      target: 'jsonSchema7',
    }) as Record<string, unknown>
    delete schema.$schema
    return schema
  } catch {
    // Unsupported zod construct — let the tool still be callable; the model gets
    // a free-form argument bag and the handler validates/ignores as it sees fit.
    return { type: 'object', additionalProperties: true }
  }
}
