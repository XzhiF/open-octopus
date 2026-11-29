import { Hono } from 'hono'
import * as fs from 'fs'
import * as path from 'path'
import { z } from 'zod'
import { cloneProject, findLocalRepo, pullProject } from '@octopus/shared'
import {
  findRepo,
  findRepoEntry,
  insertRepo,
  listRepoGroups,
  listRepoRows,
  refreshOrgRepoMetadata,
  removeRepo,
  repoCloneBase,
  updateRepo,
} from '../services/repos/repo-registry'

const createRepoSchema = z.object({
  name: z.string().min(1, 'name required'),
  git_url: z.string().min(1, 'git_url required'),
  branch: z.string().min(1).default('main'),
  group: z.string().min(1, 'group required'),
  manual_tags: z.array(z.string()).default([]),
  org: z.string().min(1, 'org required'),
})

const updateRepoSchema = z.object({
  git_url: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
  group: z.string().min(1).optional(),
  manual_tags: z.array(z.string()).optional(),
  org: z.string().min(1, 'org required'),
})

export function createReposRoutes(): Hono {
  const router = new Hono()

  // GET / — org repo registry grouped by repo group
  router.get('/', (c) => {
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    try {
      return c.json({ groups: listRepoGroups(org), org })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: { code: 'PARSE_ERROR', message: `Failed to parse manifest: ${msg}` } }, 500)
    }
  })

  // POST / — register a new repo
  router.post('/', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid JSON body' } }, 400)
    }

    const parsed = createRepoSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: parsed.error.issues },
      }, 400)
    }

    const { name, git_url, branch, group, manual_tags, org } = parsed.data
    if (findRepo(org, name)) {
      return c.json({ error: { code: 'DUPLICATE_NAME', message: `Repo '${name}' already exists` } }, 409)
    }

    insertRepo({
      org,
      name,
      group_name: group,
      git_url,
      branch,
      manual_tags,
      description: '',
      desc_source: 'none',
      tag_source: manual_tags.length > 0 ? 'manual' : 'auto',
      knowledge_line: 'index-only',
      local_path: null,
    })

    return c.json({
      success: true,
      entry: { name, git_url, branch, manual_tags, group },
    })
  })

  // PUT /:name — update an existing repo
  router.put('/:name', async (c) => {
    const name = c.req.param('name')

    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: { code: 'INVALID_PARAM', message: 'Invalid JSON body' } }, 400)
    }

    const parsed = updateRepoSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: parsed.error.issues },
      }, 400)
    }

    const { org, ...updates } = parsed.data
    if (!findRepo(org, name)) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Repo '${name}' not found` } }, 404)
    }

    updateRepo(org, name, {
      ...(updates.git_url !== undefined && { git_url: updates.git_url }),
      ...(updates.branch !== undefined && { branch: updates.branch }),
      ...(updates.group !== undefined && { group_name: updates.group }),
      ...(updates.manual_tags !== undefined && {
        manual_tags: updates.manual_tags,
        tag_source: updates.manual_tags.length > 0 ? 'manual' : 'auto',
      }),
    })

    const updated = findRepoEntry(org, name)!.entry
    return c.json({ success: true, entry: updated })
  })

  // DELETE /:name — remove the registration (clone on disk is left alone)
  router.delete('/:name', (c) => {
    const name = c.req.param('name')
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    if (!findRepo(org, name)) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Repo '${name}' not found` } }, 404)
    }

    removeRepo(org, name)
    return c.json({ success: true })
  })

  // POST /:name/clone — clone a single repo
  router.post('/:name/clone', (c) => {
    const name = c.req.param('name')
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    const found = findRepoEntry(org, name)
    if (!found) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Repo '${name}' not found` } }, 404)
    }
    if (!found.entry.git_url) {
      return c.json({ error: { code: 'INVALID_URL', message: `Repo '${name}' has no git_url` } }, 400)
    }

    const cloneBase = repoCloneBase(org)
    const result = cloneProject(found.entry.git_url, found.group, found.entry.name, found.entry.branch, cloneBase)
    const localPath = path.join(cloneBase, found.group, found.entry.name)
    if (result.success && fs.existsSync(localPath)) {
      updateRepo(org, name, { local_path: localPath, knowledge_line: 'repowiki:no' })
    }
    return c.json(result)
  })

  // POST /:name/pull — pull a single repo
  router.post('/:name/pull', (c) => {
    const name = c.req.param('name')
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    const found = findRepoEntry(org, name)
    if (!found) {
      return c.json({ error: { code: 'NOT_FOUND', message: `Repo '${name}' not found` } }, 404)
    }

    const cloneBase = repoCloneBase(org)
    const localPath = findLocalRepo(found.group, found.entry.name, cloneBase)
    if (!localPath) {
      return c.json({ success: false, message: `Repo '${name}' not cloned yet` })
    }

    return c.json(pullProject(localPath, found.entry.branch))
  })

  // POST /pull-all — pull every cloned repo
  router.post('/pull-all', (c) => {
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    const cloneBase = repoCloneBase(org)
    let success = 0
    let failed = 0
    const details: Array<{ name: string; success: boolean; message: string }> = []

    for (const row of listRepoRows(org)) {
      const localPath = row.local_path && fs.existsSync(row.local_path)
        ? row.local_path
        : findLocalRepo(row.group_name, row.name, cloneBase)
      if (!localPath) continue

      const result = pullProject(localPath, row.branch)
      if (result.success) success++
      else failed++
      details.push({ name: row.name, success: result.success, message: result.message })
    }

    return c.json({ success, failed, details })
  })

  // POST /clone-missing — clone every uncloned repo
  router.post('/clone-missing', (c) => {
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    const cloneBase = repoCloneBase(org)
    let cloned = 0
    let failed = 0
    const details: Array<{ name: string; success: boolean; message: string }> = []

    for (const row of listRepoRows(org)) {
      const existing = row.local_path && fs.existsSync(row.local_path)
        ? row.local_path
        : findLocalRepo(row.group_name, row.name, cloneBase)
      if (existing) continue

      if (!row.git_url) {
        failed++
        details.push({ name: row.name, success: false, message: 'no git_url' })
        continue
      }

      const result = cloneProject(row.git_url, row.group_name, row.name, row.branch, cloneBase)
      if (result.success) {
        cloned++
        const localPath = path.join(cloneBase, row.group_name, row.name)
        if (fs.existsSync(localPath)) updateRepo(org, row.name, { local_path: localPath, knowledge_line: 'repowiki:no' })
      } else {
        failed++
      }
      details.push({ name: row.name, success: result.success, message: result.message })
    }

    return c.json({ cloned, failed, details })
  })

  // POST /rebuild-index — recompute tags / description / knowledge / local path in DB
  router.post('/rebuild-index', (c) => {
    const org = c.req.query('org')
    if (!org) {
      return c.json({ error: { code: 'MISSING_ORG', message: 'org query parameter required' } }, 400)
    }

    try {
      refreshOrgRepoMetadata(org)
      return c.json({ success: true })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: { code: 'REBUILD_ERROR', message: `Rebuild failed: ${msg}` } }, 500)
    }
  })

  return router
}
