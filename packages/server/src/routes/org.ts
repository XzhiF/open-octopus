import { Hono } from "hono"
import { z } from "zod"
import { OrgDAO } from "../db/dao"

const orgWriteSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/, "invalid org name"),
  path: z.string().min(1).optional(),
  prefix: z.string().optional(),
  description: z.string().optional(),
  platform: z.string().optional(),
  groups: z.array(z.string()).optional(),
  clone_base: z.string().optional(),
})

/**
 * Orgs are DB rows (2026-11-29). `orgs/<org>/config.yaml` is only a legacy
 * one-time seed; all reads/writes go through this DAO.
 */
export function createOrgRoutes(orgDAO: OrgDAO): Hono {
  const orgRoutes = new Hono()

  orgRoutes.get("/", (c) => {
    return c.json(orgDAO.findAll())
  })

  orgRoutes.get("/:name", (c) => {
    const row = orgDAO.findByName(c.req.param("name"))
    if (!row) return c.json({ error: { code: "NOT_FOUND", message: "org not found" } }, 404)
    return c.json(row)
  })

  orgRoutes.post("/", async (c) => {
    const parsed = orgWriteSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) {
      return c.json({
        error: { code: "VALIDATION_ERROR", message: "Invalid input", details: parsed.error.issues },
      }, 400)
    }
    const { name, path, prefix, description, platform, groups, clone_base } = parsed.data
    orgDAO.upsertConfig({
      name,
      path: path ?? `~/.octopus/orgs/${name}`,
      prefix,
      description,
      platform,
      groups,
      clone_base,
    })
    return c.json(orgDAO.findByName(name), 201)
  })

  orgRoutes.put("/:name", async (c) => {
    const parsed = orgWriteSchema.safeParse({
      ...(await c.req.json().catch(() => ({}))),
      name: c.req.param("name"),
    })
    if (!parsed.success) {
      return c.json({
        error: { code: "VALIDATION_ERROR", message: "Invalid input", details: parsed.error.issues },
      }, 400)
    }
    const existing = orgDAO.findByName(parsed.data.name)
    if (!existing) {
      return c.json({ error: { code: "NOT_FOUND", message: "org not found" } }, 404)
    }
    orgDAO.upsertConfig({
      name: parsed.data.name,
      path: parsed.data.path ?? existing.path,
      prefix: parsed.data.prefix ?? existing.prefix,
      description: parsed.data.description ?? existing.description,
      platform: parsed.data.platform ?? existing.platform,
      groups: parsed.data.groups ?? safeGroups(existing.groups_json),
      clone_base: parsed.data.clone_base ?? existing.clone_base,
    })
    return c.json(orgDAO.findByName(parsed.data.name))
  })

  return orgRoutes
}

function safeGroups(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((g): g is string => typeof g === "string") : []
  } catch {
    return []
  }
}
