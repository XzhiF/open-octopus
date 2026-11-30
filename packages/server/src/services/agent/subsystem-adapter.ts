import fs from 'fs'
import path from 'path'
import os from 'os'
import { getAgentSkillsDir, getAgentDir } from './paths'
import { getEvolutionService } from './evolution-service'
import { listRepoRows } from '../repos/repo-registry'

// ── Types ──────────────────────────────────────────────────────────

export interface SkillSearchResult {
  name: string
  path: string
  similarity: number
  source: 'skill_search' | 'local_scan'
}

export interface RepoKnowledge {
  name: string
  path: string
  description: string
  structure: string[]
  matched: boolean
}

export interface SubsystemAvailability {
  skill_search: boolean
  repo_knowledge: boolean
  evolution_system: boolean
}

// ── SubsystemAdapter ───────────────────────────────────────────────

/**
 * Adapter for existing Octopus subsystems that the Agent can leverage.
 * Maps to PRD Stories I1 (Skill Search), I2 (Repo Knowledge),
 * I3 (MCP Registry), I4 (Evolution System).
 */
export class SubsystemAdapter {
  private org: string
  private orgDir: string
  private availabilityCache: SubsystemAvailability | null = null

  constructor(org: string) {
    this.org = org
    this.orgDir = path.join(os.homedir(), '.octopus', 'orgs', org)
  }

  /**
   * Check availability of all subsystems.
   */
  checkAvailability(): SubsystemAvailability {
    if (this.availabilityCache) return this.availabilityCache

    const availability: SubsystemAvailability = {
      skill_search: this.checkSkillSearchAvailable(),
      repo_knowledge: this.checkRepoKnowledgeAvailable(),
      evolution_system: this.checkEvolutionSystemAvailable(),
    }

    this.availabilityCache = availability
    return availability
  }

  // ── I1: Skill Search ──────────────────────────────────────────

  /**
   * Search for existing skills by semantic query.
   * Falls back to local directory scan if Skill Search is unavailable.
   */
  searchSkills(query: string, topK: number = 5): SkillSearchResult[] {
    if (this.checkSkillSearchAvailable()) {
      return this.searchViaSkillSearch(query, topK)
    }
    // Fallback: local SKILL directory scan
    return this.scanLocalSkills(query, topK)
  }

  private checkSkillSearchAvailable(): boolean {
    // Check if the skill-search package exists
    const skillSearchPath = path.join(process.cwd(), 'packages', 'shared', 'src', 'skill-search')
    return fs.existsSync(skillSearchPath)
  }

  private searchViaSkillSearch(query: string, topK: number): SkillSearchResult[] {
    // Delegate to the existing skill-search subsystem
    // In production, this calls the actual Skill Search API
    return this.scanLocalSkills(query, topK)
  }

  private scanLocalSkills(query: string, topK: number): SkillSearchResult[] {
    const results: SkillSearchResult[] = []
    const queryLower = query.toLowerCase()

    // Scan agent skills directory
    const agentSkillsDir = getAgentSkillsDir()
    if (fs.existsSync(agentSkillsDir)) {
      try {
        const entries = fs.readdirSync(agentSkillsDir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const skillFile = path.join(agentSkillsDir, entry.name, 'SKILL.md')
            if (fs.existsSync(skillFile)) {
              const similarity = this.computeSimilarity(entry.name, queryLower)
              if (similarity > 0.1) {
                results.push({
                  name: entry.name,
                  path: skillFile,
                  similarity,
                  source: 'local_scan',
                })
              }
            }
          }
        }
      } catch {
        // Scan failure is non-fatal
      }
    }

    // Scan core-pack skills
    const corePackDir = path.join(process.cwd(), 'packages', 'core-pack', 'skills')
    if (fs.existsSync(corePackDir)) {
      try {
        const entries = fs.readdirSync(corePackDir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isDirectory() && !results.find(r => r.name === entry.name)) {
            const similarity = this.computeSimilarity(entry.name, queryLower)
            if (similarity > 0.1) {
              results.push({
                name: entry.name,
                path: path.join(corePackDir, entry.name, 'SKILL.md'),
                similarity,
                source: 'local_scan',
              })
            }
          }
        }
      } catch {
        // Scan failure is non-fatal
      }
    }

    return results
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK)
  }

  private computeSimilarity(skillName: string, query: string): number {
    const nameLower = skillName.toLowerCase()
    const queryTerms = query.split(/\s+/).filter(t => t.length >= 2)
    let matches = 0
    for (const term of queryTerms) {
      if (nameLower.includes(term)) matches++
    }
    return queryTerms.length > 0 ? matches / queryTerms.length : 0
  }

  // ── I2: Repo Knowledge ────────────────────────────────────────

  /**
   * Query Repo Knowledge to find projects matching a description.
   * 2026-11-29: reads the DB repo registry (was repos/index.md).
   */
  queryRepoKnowledge(description: string): RepoKnowledge[] {
    const descLower = description.toLowerCase()
    try {
      return listRepoRows(this.org).map((row) => {
        const haystack = `${row.name}\n${row.description}\n${row.knowledge_line}`.toLowerCase()
        const matched = descLower.split(/\s+/).some(
          (term) => term.length >= 2 && haystack.includes(term),
        )
        return {
          name: row.name,
          path: row.local_path ?? '',
          description: row.description || row.knowledge_line,
          structure: [],
          matched,
        }
      })
    } catch {
      return []
    }
  }

  private checkRepoKnowledgeAvailable(): boolean {
    try {
      return listRepoRows(this.org).length > 0
    } catch {
      return false
    }
  }

  // ── I4: Evolution System ──────────────────────────────────────

  /**
   * Check if the Evolution System is available.
   */
  private checkEvolutionSystemAvailable(): boolean {
    const evolutionDir = path.join(getAgentDir(), 'evolution')
    return fs.existsSync(evolutionDir)
  }

  /**
   * Search experiences for historical patterns.
   * Delegates to EvolutionDAO.searchByScope() (DB-backed FTS5 search).
   */
  searchExperiences(query: string, topK: number = 3): Array<{ name: string; content: string; score: number }> {
    try {
      const results = getEvolutionService().searchExperiences(query, undefined, topK)
      return results.map(r => ({
        name: r.skill_name,
        content: r.content,
        score: 1, // FTS results are ranked; uniform score for backward compat
      }))
    } catch {
      return []
    }
  }
}

// ── Singleton ───────────────────────────────────────────────────────

const instances = new Map<string, SubsystemAdapter>()

export function getSubsystemAdapter(org: string): SubsystemAdapter {
  let instance = instances.get(org)
  if (!instance) {
    instance = new SubsystemAdapter(org)
    instances.set(org, instance)
  }
  return instance
}
