// packages/providers/src/idle-watchdog.ts
//
// Stream idle watchdog (P0-2, 2026-11-01).
//
// A provider stream can stop producing without ever throwing: the SDK
// subprocess wedges, the transport stalls, or an in-flight body read is
// abandoned by its own abort. Waiting on `iterator.next()` alone then hangs the
// whole chat turn forever — the SSE connection stays open and the composer
// spins with no way back.
//
// The watchdog races every demand against a deadline. The deadline only starts
// while we are actually waiting for the next value (consumer think-time does not
// count). On expiry it notifies the caller — which aborts the underlying query —
// and throws a typed error the provider maps to an `IDLE_TIMEOUT` chunk.
//
// Deliberately does NOT await `iterator.return()` after a timeout: the pending
// demand may never settle, and awaiting it would block past our own deadline.
// The abandoned promise is caught so it cannot surface as an unhandled
// rejection later.

/** Machine-routable code carried by {@link IdleTimeoutError}. */
export const IDLE_TIMEOUT_CODE = 'IDLE_TIMEOUT'

/** Wait for the first event before declaring the stream dead (default). */
export const DEFAULT_FIRST_EVENT_TIMEOUT_MS = 90_000

/** Max silence between two events once the stream is live (default). */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

/**
 * Max silence while a background task legitimately keeps the stream quiet
 * (a Maven/docker build is not a wedged transport). Also caps the turn itself:
 * a background shell that never exits must not keep a chat turn open forever.
 */
export const DEFAULT_BACKGROUND_WAIT_TIMEOUT_MS = 60 * 60_000

/** 前台工具执行期间的默认静默预算（工具没有自报 timeout 时）。 */
export const DEFAULT_TOOL_WAIT_TIMEOUT_MS = 15 * 60_000

/** 单个前台工具的静默预算硬上限。 */
export const TOOL_WAIT_MAX_MS = 60 * 60_000

/** 工具自报 timeout 之外再给的宽限（进程退出/结果回传的尾巴）。 */
const TOOL_WAIT_GRACE_MS = 60_000

/**
 * 工具执行期间允许的静默：工具自报 timeout + 宽限，否则默认值。
 * 下限是普通流预算（别把既有 300s 收窄），上限 1h。
 */
export function resolveToolWaitMs(
  declaredMs: number | undefined,
  opts: { defaultMs?: number; floorMs?: number } = {},
): number {
  const fallback = opts.defaultMs ?? DEFAULT_TOOL_WAIT_TIMEOUT_MS
  const candidate = declaredMs !== undefined && Number.isFinite(declaredMs) && declaredMs > 0
    ? declaredMs + TOOL_WAIT_GRACE_MS
    : fallback
  return Math.min(Math.max(candidate, opts.floorMs ?? 0), TOOL_WAIT_MAX_MS)
}

/**
 * 在途工具登记表。模型在工具执行期间本来就不产出事件 —— 看门狗据此把
 * 预算切到「工具预算」，而不是把「正在干活」误判成「流死了」。
 * （2026-12-14：git push / sleep 等前台命令 300s 无事件被误杀。）
 */
export class ToolActivityTracker {
  private readonly budgets = new Map<string, number>()
  private anon = 0

  start(id: string | undefined, budgetMs: number): void {
    this.budgets.set(id ?? `anon-${++this.anon}`, budgetMs)
  }

  /** 幂等：重复 end / end 未登记的 id 不影响其它在途工具。 */
  end(id: string | undefined): void {
    if (id) this.budgets.delete(id)
  }

  get running(): boolean {
    return this.budgets.size > 0
  }

  /** 在途工具里最大的静默预算。 */
  get budgetMs(): number {
    let max = 0
    for (const b of this.budgets.values()) if (b > max) max = b
    return max
  }
}

export class IdleTimeoutError extends Error {
  readonly code = IDLE_TIMEOUT_CODE

  constructor(
    readonly phase: 'first-event' | 'idle',
    readonly timeoutMs: number,
  ) {
    super(
      phase === 'first-event'
        ? `模型在 ${timeoutMs}ms 内没有返回任何事件`
        : `模型流已 ${timeoutMs}ms 没有新事件`,
    )
    this.name = 'IdleTimeoutError'
  }
}

export interface GuardIdleOptions {
  /** Deadline for the first event. */
  firstEventMs: number
  /**
   * Deadline between two events once the first one arrived. A function is
   * evaluated before every wait: the provider lifts the deadline to its
   * background-wait budget while a `run_in_background` task legitimately keeps
   * the stream silent (a Maven build is not a wedged transport).
   */
  idleMs: number | (() => number)
  /** Called synchronously before the error is thrown — abort the transport here. */
  onTimeout?: (error: IdleTimeoutError) => void
}

const TIMEOUT = Symbol('idle-timeout')

/** 等待中复查预算的间隔（工具开始/结束要能中途改变预算）。 */
const RECHECK_INTERVAL_MS = 250

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`)
  }
}

function armTimer(ms: number): { promise: Promise<typeof TIMEOUT>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), ms)
    ;(timer as unknown as { unref?: () => void }).unref?.()
  })
  return { promise, clear: () => { if (timer) clearTimeout(timer) } }
}

function nextWithTimeout<T>(
  iterator: AsyncIterator<T>,
  budget: () => number,
): Promise<IteratorResult<T> | typeof TIMEOUT> {
  const pending = iterator.next()
  // The timeout may win this race. The abandoned read must never surface as an
  // unhandled rejection when the transport eventually errors out.
  pending.catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  const startedAt = Date.now()
  let deadline = startedAt + budget()
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    const tick = (): void => {
      // 预算可以在等待中途变大（前台工具开始执行）—— 每拍重读，只放宽不收紧。
      try {
        const widened = startedAt + budget()
        if (widened > deadline) deadline = widened
      } catch {
        // 非法预算忽略，保持当前 deadline。
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) { resolve(TIMEOUT); return }
      timer = setTimeout(tick, Math.min(remaining, RECHECK_INTERVAL_MS))
      ;(timer as unknown as { unref?: () => void }).unref?.()
    }
    timer = setTimeout(tick, Math.min(deadline - startedAt, RECHECK_INTERVAL_MS))
    ;(timer as unknown as { unref?: () => void }).unref?.()
  })
  return Promise.race([pending, timeout]).finally(() => { if (timer) clearTimeout(timer) })
}

/**
 * Yield values from `source`, failing with {@link IdleTimeoutError} when the
 * source stays silent past its deadline. Errors and normal completion pass
 * through untouched.
 */
export async function* guardIdle<T>(
  source: AsyncIterable<T>,
  options: GuardIdleOptions,
): AsyncGenerator<T> {
  assertPositive(options.firstEventMs, 'firstEventMs')
  if (typeof options.idleMs === 'number') assertPositive(options.idleMs, 'idleMs')

  const idleBudget = (): number => {
    const ms = typeof options.idleMs === 'function' ? options.idleMs() : options.idleMs
    assertPositive(ms, 'idleMs')
    return ms
  }

  const iterator = source[Symbol.asyncIterator]()
  let waitingForFirst = true

  try {
    for (;;) {
      // A function form is re-read on every demand so the provider can switch
      // budgets mid-stream (background task started/finished, or a foreground
      // tool began executing).
      const first = waitingForFirst
      const budget = (): number => (first ? options.firstEventMs : idleBudget())
      const result = await nextWithTimeout(iterator, budget)

      if (result === TIMEOUT) {
        const timeoutMs = first ? options.firstEventMs : idleBudget()
        const error = new IdleTimeoutError(first ? 'first-event' : 'idle', timeoutMs)
        try {
          options.onTimeout?.(error)
        } catch {
          // The abort hook is best-effort; the timeout still wins.
        }
        throw error
      }

      if (result.done) return
      waitingForFirst = false
      yield result.value
    }
  } finally {
    // Propagate early termination (consumer `break`, e.g. on `result`) to the
    // source, exactly like a bare `for await` would. Never await it: after a
    // timeout the outstanding demand may never settle.
    try {
      void Promise.resolve(iterator.return?.()).catch(() => undefined)
    } catch {
      // The source may already be closed; nothing to do.
    }
  }
}

/**
 * Bound an auxiliary await (e.g. the SDK's getContextUsage control request)
 * that is not part of the event stream but must not block the turn forever.
 * The underlying promise is left running; only the wait is bounded.
 */
export async function withSoftTimeout<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  assertPositive(ms, `${code} timeoutMs`)
  const timer = armTimer(ms)
  const timeout = timer.promise.then(() => {
    throw new Error(`${code} after ${ms}ms`)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    timer.clear()
  }
}
