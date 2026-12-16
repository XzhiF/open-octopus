'use client'

// 唯一的 Esc 监听（capture 阶段）。Radix 的 Popover/Dialog 必须
// onEscapeKeyDown={e => e.preventDefault()} 把 Esc 让给这里，否则会双触发。
//
// 顺序由各层注册时给的 priority 决定（plans §1.4）：
//   popover → 立绘控制条 → 任务模块窗 → 编队抽屉 → 聊天浮窗 → 作业面。
// 最外层（作业面）的 close 只收面，不退出路由。

import { useEffect, type ReactNode } from 'react'
import { escapeLayerCount, isRadixLayerOpen } from '@/lib/escape-stack'
import { getTerminalState } from '../terminal/terminal-controller'
import { useCockpitState } from './CockpitStateProvider'

/**
 * 并排态（v25-duo）下「Esc 该不该交给层栈」的判据。
 *
 * 用户 2026-12-11：「我不停的按 esc，它就退出了这种固定的版式，回到了自由窗口的
 * 版式 —— 应该是不需要的。」
 *
 * 根因：右栏那扇窗注册着 WIN_LAYER_PRIORITY(62)，Esc 的动作是 minimize →
 * setWindowMin(min=true) → duo.drop → 后台空 → duo.on 变 false → 版式散掉、
 * 窗回到自由浮窗几何。主通讯台自己那层（60）则是「收起通讯台」，同样拆版式。
 *
 * 所以：**栈顶是窗口自己那几层时，Esc 由 duo 接管**（后台有卡片就补位，没卡片就
 * 什么都不做）；栈顶真开着菜单 / 弹层时照常让 closeTop 处理，不影响原有层级。
 */
const DUO_ESC_PASS_PREFIX = 'cockpit-win-'
const DUO_ESC_SELF_LAYERS = new Set(['cockpit-chat-window', 'cockpit-duo-esc'])

function isDuoOwnedLayer(id: string | null): boolean {
  if (!id) return true            // 栈里没有别的层 → 也没有可关的东西
  return DUO_ESC_SELF_LAYERS.has(id) || id.startsWith(DUO_ESC_PASS_PREFIX)
}

export function CockpitLayerStack({ children }: { children: ReactNode }) {
  const { layer, duo, split } = useCockpitState()

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 组件自己声明要吃掉 Esc 的局部输入（如终端内搜索条）：Esc 先关它，不要越过它去收层。
      if (event.target instanceof Element && event.target.closest('[data-escape-stop]')) return
      // 外部浮层优先：任务模块窗（运行 / YAML / 子代理）走仓库共享的 escape-stack，
      // Radix 的 dialog/popover 自己处理。这里吞掉 Esc 会越过它们直接收作业面/浮窗，
      // 所以有人在上面时直接让行（各自的监听会 close + stopPropagation）。
      if (isRadixLayerOpen() || escapeLayerCount() > 0) return
      // 终端窗打开时 Esc 归终端（收起终端 / 先关它的菜单或搜索），不要继续
      // 去收主 chat 或其它层。终端自己也在 window capture 上监听；两个同目标
      // 监听的执行顺序不稳定，曾导致「按 Esc 有概率把主 chat 一起收起」。
      if (getTerminalState().open) return

      // 并排态：Esc 不拆版式（见上面 DUO_ESC 的注释）。
      if (duo.on && !split.on && isDuoOwnedLayer(layer.peekTop())) {
        if (duo.withWin && duo.stack.length) duo.drop(duo.withWin)
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (!layer.closeTop()) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [layer, duo, split.on])

  return <>{children}</>
}
