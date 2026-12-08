import type { SessionResult, SessionOptions } from './pi-sdk-adapter'

export interface SessionFactoryOptions {
  filteredEnv?: Record<string, string>
  subAgentTools?: any[]
  systemPrompt?: string
  skills?: string[]
  customProviders?: SessionOptions['customProviders']
}

type SessionFactory = (cwd: string, resumeSessionId?: string, options?: SessionFactoryOptions) => Promise<SessionResult>

interface CacheEntry {
  result: SessionResult
  lastAccessed: number
  /**
   * 当前这个 session **实际注册过**的 customTool 名字集合。
   *
   * 为什么需要它：pi 的 customTools 只能在 `createSession` 时注册
   * （SDK 1.x 没有运行期新增工具定义的公开 API，`setActiveToolsByName` 只能启停
   * 已注册的名字）。而 MoA（`/moa` 那一轮）与 octopus-compact-plan 是**按轮挂载**
   * 的 —— 一旦该会话先跑过任意一轮，缓存命中就会把本轮的 `subAgentTools` 直接丢掉，
   * 模型从此永远看不到 `moa_*` / `compact_plan`。
   *
   * 语义：等于「建 session 时传进去的那份工具集」，**不累积**。
   * 命中且不重建时保持不变；重建时重置为本轮实际传入的集合 —— 必须如此，
   * 否则重建后 session 里没有历史工具而签名却更大，下一轮会误判「已有」而不重建。
   * 「只增不减」的安全性由比较方式保证：只要本轮集合 ⊄ 签名才重建，
   * wake / ephemeral 轮少挂 compact-plan 时集合变小 → 不重建 → 不会来回抖。
   */
  toolsSig: Set<string>
}

/** 从 Pi customTools 数组取名字集合（无 name 的条目忽略）。 */
function toolNameSet(tools?: any[]): Set<string> {
  const out = new Set<string>()
  for (const t of tools ?? []) {
    const n = (t as any)?.name
    if (typeof n === 'string' && n.length > 0) out.add(n)
  }
  return out
}

interface SessionCacheOptions {
  maxSessions?: number
  idleTimeoutMs?: number
  /** Sessions that must not be evicted (e.g. they still own running background tasks). */
  isBusy?: (result: SessionResult) => boolean
  /** Called right before a cached session is dropped. */
  onEvict?: (result: SessionResult) => void
}

export class SessionCache {
  private cache = new Map<string, CacheEntry>()
  private locks = new Map<string, Promise<void>>()
  private inflight = new Map<string, Promise<SessionResult>>()  // BL-2: deduplicate concurrent creates
  private factory: SessionFactory
  private maxSessions: number
  private idleTimeoutMs: number
  private isBusy: (result: SessionResult) => boolean
  private onEvict?: (result: SessionResult) => void
  private idleTimer: ReturnType<typeof setInterval> | null = null  // P1-3

  constructor(factory: SessionFactory, opts?: SessionCacheOptions) {
    this.factory = factory
    this.maxSessions = opts?.maxSessions ?? 10
    this.idleTimeoutMs = opts?.idleTimeoutMs ?? 30 * 60 * 1000
    this.isBusy = opts?.isBusy ?? (() => false)
    this.onEvict = opts?.onEvict
    this.startIdleTimer()  // P1-3: schedule periodic idle eviction
  }

  /** P1-3: Start periodic idle session eviction timer */
  private startIdleTimer(): void {
    if (this.idleTimer) return
    // Check every idleTimeoutMs/2 for expired sessions
    const intervalMs = Math.max(this.idleTimeoutMs / 2, 60_000) // min 1 minute
    this.idleTimer = setInterval(() => this.evictIdle(), intervalMs)
    // Allow Node.js process to exit even if timer is active
    if (this.idleTimer && typeof this.idleTimer === 'object' && 'unref' in this.idleTimer) {
      this.idleTimer.unref()
    }
  }

  async getOrCreate(cwd: string, resumeSessionId?: string, options?: SessionFactoryOptions): Promise<SessionResult> {
    // Only use cache for session resumption (explicit resumeSessionId).
    // Without resumeSessionId, always create a fresh session to prevent
    // cross-workflow conversation history contamination.
    if (!resumeSessionId) {
      return this.factory(cwd, undefined, options)
    }

    const key = `${cwd}:${resumeSessionId}`
    // 本轮要求注册的工具集。缺一个就和缓存的 session 不兼容 —— pi 没有运行期
    // 新增工具的 API，只能逐出重建（重建走 findSession/resume，上下文不丢）。
    const incoming = toolNameSet(options?.subAgentTools)
    const entry = this.cache.get(key)
    if (entry) {
      const missing = [...incoming].filter((n) => !entry.toolsSig.has(n))
      if (missing.length === 0) {
        entry.lastAccessed = Date.now()
        return entry.result
      }
      // 有后台任务依赖这个 session 的唤醒通道，重建会把它掐掉。
      // 本轮先降级（模型仍看不到新工具），等 isBusy 转 false 的下一轮再重建。
      //
      // ⚠️ onEvict 必须与 isBusy 用同一判据（provider 里两者都是 bgTasks），
      // 否则重建会误杀用户的后台任务（bg_run）。改其中一处必须同步改另一处。
      if (this.isBusy(entry.result)) {
        console.warn(
          `[SessionCache] tool set grew (${missing.join(',')}) but session is busy; deferring rebuild for ${key}`,
        )
        entry.lastAccessed = Date.now()
        return entry.result
      }
      this.disposeEntry(key)
    }
    // BL-2: Deduplicate concurrent session creation for the same key
    const existingInflight = this.inflight.get(key)
    if (existingInflight) return existingInflight

    const createPromise = this._createAndCache(key, cwd, resumeSessionId, options)
    this.inflight.set(key, createPromise)
    try {
      return await createPromise
    } finally {
      this.inflight.delete(key)
    }
  }

  private async _createAndCache(
    key: string,
    cwd: string,
    resumeSessionId?: string,
    options?: SessionFactoryOptions,
  ): Promise<SessionResult> {
    this.evictIfNeeded()
    const result = await this.factory(cwd, resumeSessionId, options)
    this.cache.set(key, {
      result,
      lastAccessed: Date.now(),
      // 记录的是**本轮实际传进 session 的那份工具集**，不是历史并集。
      toolsSig: toolNameSet(options?.subAgentTools),
    })
    return result
  }

  async withSession<T>(key: string, fn: (session: SessionResult) => Promise<T>): Promise<T> {
    const sessionResult = await this.getOrCreate(key)
    const prev = this.locks.get(key) ?? Promise.resolve()
    const next = prev.then(() => fn(sessionResult), () => fn(sessionResult))
    this.locks.set(key, next.then(() => {}, () => {}))
    return next
  }

  private evictIfNeeded(): void {
    while (this.cache.size >= this.maxSessions) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, entry] of this.cache) {
        if (this.isBusy(entry.result)) continue
        if (entry.lastAccessed < oldestTime) {
          oldestTime = entry.lastAccessed
          oldestKey = key
        }
      }
      if (oldestKey) {
        this.disposeEntry(oldestKey)
      } else {
        break
      }
    }
  }

  evictIdle(): void {
    const now = Date.now()
    for (const [key, entry] of this.cache) {
      if (this.isBusy(entry.result)) continue
      if (now - entry.lastAccessed > this.idleTimeoutMs) {
        this.disposeEntry(key)
      }
    }
  }

  private disposeEntry(key: string): void {
    const entry = this.cache.get(key)
    if (entry) {
      try { this.onEvict?.(entry.result) } catch { /* ignore */ }
      try { (entry.result.session as any)?.dispose?.() } catch { /* ignore */ }
      this.cache.delete(key)
      this.locks.delete(key)
    }
  }

  getSessionId(session: SessionResult): string {
    return session.sessionId
  }

  /** Drop a cached session (e.g. `/clear` forgets the transcript pointer). */
  evict(cwd: string, resumeSessionId?: string): void {
    if (!resumeSessionId) return
    this.disposeEntry(`${cwd}:${resumeSessionId}`)
  }

  dispose(): void {
    // P1-3: Clear idle eviction timer
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    for (const [key] of this.cache) {
      this.disposeEntry(key)
    }
  }
}
