'use client'

// 焦点栈的 React 绑定：Provider 持有唯一一份栈，组件只读派生 z、只发 raise / register。
//
// 用法（窗组件）：
//   const focus = useFocus();                       // { register, raise, release }
//   const z = useLayerZ(win.id);                    // 纯派生，无本地 state
//   useLayoutEffect(() => { focus.register(win.id); return () => focus.release(win.id) }, [win.id])
//   <div style={{ zIndex: z }} onPointerDownCapture={() => focus.raise(win.id)} />
//
// 关键：z 不在组件里存 state —— 任一 raise 都会让 Provider 重算，所有窗拿到同一份快照，
// 不可能出现「两扇窗都是最大值」或「事件丢了停在旧号」。

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  WINDOW_Z_BASE,
  WINDOW_Z_CAP,
  emptyStack,
  raiseToTop,
  registerTop,
  release,
  zOf,
  orderOf,
  type FocusStack,
} from './focus-stack'

export interface FocusApi {
  /** 挂载即入栈顶：新窗天然在最上，不依赖任何事件时序。 */
  register(id: string): void
  /** 用户点了这扇窗：移到栈顶。 */
  raise(id: string): void
  /** 卸载 / 关闭：出栈。 */
  release(id: string): void
}

const StackContext = createContext<FocusStack>(emptyStack())
const ApiContext = createContext<FocusApi | null>(null)

export function FocusStackProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<FocusStack>(emptyStack)

  const register = useCallback((id: string) => {
    setStack((prev) => registerTop(prev, { id, family: 'window' }))
  }, [])
  const raise = useCallback((id: string) => {
    setStack((prev) => raiseToTop(prev, id))
  }, [])
  const drop = useCallback((id: string) => {
    setStack((prev) => release(prev, id))
  }, [])

  const api = useMemo<FocusApi>(() => ({ register, raise, release: drop }), [register, raise, drop])

  return (
    <ApiContext.Provider value={api}>
      <StackContext.Provider value={stack}>{children}</StackContext.Provider>
    </ApiContext.Provider>
  )
}

/** 没有 Provider 时（单测直接 render 某扇窗）退化为无操作，z 用默认基线。 */
const NOOP_API: FocusApi = { register: () => {}, raise: () => {}, release: () => {} }

export function useFocus(): FocusApi {
  return useContext(ApiContext) ?? NOOP_API
}

/** 这层当前的 z（从栈位置派生；不存在则给栈顶之上一个号）。 */
export function useLayerZ(id: string | null | undefined): number {
  const stack = useContext(StackContext)
  if (!id) return WINDOW_Z_BASE + WINDOW_Z_CAP - 1
  return zOf(stack, id)
}

/** 便捷：挂载注册 + 卸载注销 + 点击抬层，一次给全。 */
export function useFocusLayer(id: string | null | undefined): { z: number; raise: () => void } {
  const focus = useFocus()
  const z = useLayerZ(id)
  useLayoutEffect(() => {
    if (!id) return undefined
    focus.register(id)
    return () => focus.release(id)
  }, [focus, id])
  const raise = useCallback(() => {
    if (id) focus.raise(id)
  }, [focus, id])
  return { z, raise }
}

/** 调试：当前栈序（底 → 顶）。 */
export function useFocusOrder(): string[] {
  const stack = useContext(StackContext)
  return orderOf(stack)
}
