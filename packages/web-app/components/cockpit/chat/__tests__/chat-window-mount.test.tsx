// S5 · 开/关浮窗不卸载 ChatPane。
//
// 结构：CockpitShell 里 Host / Window 是兄弟节点；Host 通过模块级 chat-slots
// 拿到 Window 的 transcript / composer 挂载点。Window 的 ✕/⌄ 只改 chatWindow
// 状态（root display:none），所以挂载点节点不换 → ChatPane 只挂一次。
//
// v21 三轮：composer 槽搬进通讯台（原型 .con-in），默认开窗 —— 底栏不再常驻。
//
// 这里 ChatPane 用挂载计数器替身（真实 composer/portal 由 composer-portal.test
// 覆盖）；Window / Provider 都是真组件。

import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ mounts: 0, unmounts: 0, reports: [] as string[] }))

vi.mock('@/components/cabin/cabin-provider', () => ({
  useCabinContext: () => ({
    cabinId: 'cabin-1',
    cabin: {
      id: 'cabin-1', name: 'Aurora', path: '/tmp/a', workspace_id: 'ws-1',
      main_session_id: 'sess-1', requirements: '', status: 'active',
    },
    view: null,
    openWindows: [],
    minimizedWindows: [],
    openModule: vi.fn(),
  }),
}))

vi.mock('@/components/cabin/CockpitProvider', () => ({
  useCockpit: () => ({ setStreaming: vi.fn() }),
}))

vi.mock('@/components/cabin/use-cabin-chat-wiring', () => ({
  useCabinChatWiring: () => ({
    sessionId: 'sess-1',
    setSessionId: vi.fn(),
    activeTask: null,
    setActiveTask: vi.fn(),
    pendingTaskSession: null,
    setPendingTaskSession: vi.fn(),
    command: null,
    issueCommand: vi.fn(),
    mainSessionId: 'sess-1',
    paneSessions: [],
    shared: {
      sessions: [], sessionsLoading: false, createNewSession: async () => null,
      updateSessionTitle: vi.fn(), refreshSessions: async () => {},
      chatTasks: [], chatTasksLoading: false, refreshChatTasks: async () => {},
      runningAgents: [], appOrgs: [], workspaces: [], preferredOrg: '', sidebarWidth: 0,
    },
    handleDeleteSession: async () => {},
  }),
}))

vi.mock('@/components/agent/chat/ChatPane', async () => {
  const React = await import('react')
  return {
    ChatPane: (props: { onTelemetry?: (api: unknown) => void }) => {
      React.useEffect(() => {
        h.mounts += 1
        return () => { h.unmounts += 1 }
      }, [])
      React.useEffect(() => {
        props.onTelemetry?.({
          model: 'pro', effort: 'high', contextWindow: '200k', streaming: false,
          queueDepth: 0, canSend: true, contextUsage: null, usage: null,
          submit() {}, stop() {}, setModel() {}, setEffort() {}, setContext() {},
        })
        // 只上报一次：模拟「值没变就不该再报」。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      return React.createElement('div', { 'data-testid': 'chat-pane-mock' })
    },
  }
})

import { FocusStackProvider } from '@/components/cabin/focus-stack-provider'
import { CockpitStateProvider, useCockpitState } from '../../state/CockpitStateProvider'
import { CockpitLayerStack } from '../../state/CockpitLayerStack'
import { CockpitChatHost } from '../CockpitChatHost'
import { CockpitChatWindow } from '../CockpitChatWindow'
import { resetChatSlots } from '../chat-slots'
import { anyWindowMaxed, resetMaxWindowsForTest } from '../max-windows'

function Controls() {
  const { chatWindow, chat } = useCockpitState()
  return (
    <div>
      <button type="button" onClick={() => chatWindow.set({ open: true })}>open</button>
      <button type="button" onClick={() => chatWindow.set({ open: false })}>close</button>
      <button type="button" onClick={() => chatWindow.openWithFocus()}>openFocus</button>
      <button type="button" onClick={() => chatWindow.set({ mini: true })}>mini</button>
      <span data-testid="telemetry-model">{chat?.model ?? 'null'}</span>
    </div>
  )
}

function renderShell() {
  // 生产里 FocusStackProvider 在 CockpitShell 顶层；单测补上，z 才由焦点栈派生。
  return render(
    <FocusStackProvider>
      <CockpitStateProvider entryCabinId="cabin-1">
        <CockpitLayerStack>
          <Controls />
          <CockpitChatHost entryCabinId="cabin-1" />
          <CockpitChatWindow />
        </CockpitLayerStack>
      </CockpitStateProvider>
    </FocusStackProvider>,
  )
}

describe('CockpitChatHost / CockpitChatWindow — 全程挂载', () => {
  beforeEach(() => {
    h.mounts = 0
    h.unmounts = 0
    resetChatSlots()
    resetMaxWindowsForTest()
  })

  it('开窗 / 关窗 / 收起来回切，ChatPane 只挂载一次', async () => {
    renderShell()

    // transcript 槽由 Window 注册；Host 拿到后才 portal ChatPane。
    await waitFor(() => expect(screen.getByTestId('chat-pane-mock')).toBeTruthy())
    expect(h.mounts).toBe(1)

    const win = screen.getByTestId('cockpit-chat-window')
    // v21 三轮：通讯台默认展开（输入框住在台内）。
    expect(win.getAttribute('data-open')).toBe('true')

    fireEvent.click(screen.getByText('close'))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('false'))
    fireEvent.click(screen.getByText('open'))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('true'))
    fireEvent.click(screen.getByText('mini'))
    await waitFor(() => expect(win.getAttribute('data-mini')).toBe('true'))

    expect(h.mounts).toBe(1)
    expect(h.unmounts).toBe(0)
    // 关窗后 transcript / composer 节点仍在（只是 display:none）。
    expect(screen.getByTestId('cockpit-chat-transcript')).toBeTruthy()
    expect(screen.getByTestId('cockpit-composer-slot').getAttribute('data-has-composer')).toBe('true')
  })

  it('Esc 收起 = 停靠（data-docked），与 ✕ / ⌄ 同义 —— 底栏一定有 pill 能展开回来', async () => {
    renderShell()
    await waitFor(() => expect(screen.getByTestId('chat-pane-mock')).toBeTruthy())
    const win = screen.getByTestId('cockpit-chat-window')
    expect(win.getAttribute('data-docked')).toBe('false')

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(win.getAttribute('data-docked')).toBe('true'))
    // 不是只藏起来（open:false 且 docked:false 的样子）。
    expect(win.getAttribute('data-open')).toBe('true')

    // 从停靠回来：openWithFocus 清 docked（停靠 pill 的点击）。
    fireEvent.click(screen.getByText('openFocus'))
    await waitFor(() => expect(win.getAttribute('data-docked')).toBe('false'))
  })

  it('onTelemetry 透传到 CockpitState（舰桥/底栏读的 chat）', async () => {
    renderShell()
    await waitFor(() => expect(screen.getByTestId('telemetry-model')).toHaveTextContent('pro'))
  })

  it('composer 槽住在通讯台内（原型的 .con-in）', async () => {
    renderShell()
    const win = screen.getByTestId('cockpit-chat-window')
    const slot = screen.getByTestId('cockpit-composer-slot')
    expect(win.contains(slot)).toBe(true)
  })

  it('⛶ 最大化 / 还原：贴视口 4/52 满幅，还原回原几何，并算一次置顶', async () => {
    renderShell()
    await waitFor(() => expect(screen.getByTestId('chat-pane-mock')).toBeTruthy())
    const win = screen.getByTestId('cockpit-chat-window')
    await waitFor(() => {
      expect(win.style.width).not.toBe('')
      expect(win.style.zIndex).not.toBe('')
    })
    const before = {
      left: win.style.left, top: win.style.top, width: win.style.width, height: win.style.height,
    }
    const zBefore = Number(win.style.zIndex)

    const btn = screen.getByTestId('cockpit-comms-max')
    expect(btn.textContent).toContain('最大化')
    fireEvent.click(btn)

    expect(win.getAttribute('data-max')).toBe('true')
    expect(win.style.left).toBe('4px')
    expect(win.style.top).toBe('52px')
    expect(win.style.width).toBe(`${window.innerWidth - 8}px`)
    expect(win.style.height).toBe(`${window.innerHeight - 56}px`)
    // 焦点栈（focus-stack.ts）：只有一扇窗时它本来就是最上，z 不会变；多窗时才抬升。
    // 抬层本身由 focus-stack-provider.test.tsx 覆盖。
    expect(Number(win.style.zIndex)).toBeGreaterThanOrEqual(zBefore)
    expect(btn.textContent).toContain('还原')
    // 右栏让位（CockpitRightRail 读同一份登记表）。
    expect(anyWindowMaxed()).toBe(true)

    fireEvent.click(btn)
    expect(win.getAttribute('data-max')).toBe('false')
    expect(win.style.left).toBe(before.left)
    expect(win.style.top).toBe(before.top)
    expect(win.style.width).toBe(before.width)
    expect(win.style.height).toBe(before.height)
    expect(btn.textContent).toContain('最大化')
    expect(anyWindowMaxed()).toBe(false)
  })

  it('octopus:open-task（去处理 / 去任务对话）→ 自动展开浮窗', async () => {
    // design 23 §2：切面会自动收窗；「打开任务」必须把浮窗带回来，否则任务
    // 线程切过去了、人只看到一张没反应的作业面。
    renderShell()
    const win = screen.getByTestId('cockpit-chat-window')
    fireEvent.click(screen.getByText('close'))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('false'))
    fireEvent(window, new CustomEvent('octopus:open-task', { detail: { taskId: 'task-1' } }))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('true'))
  })

  it('octopus:cabin-main-chat（去主对话）→ 同样自动展开浮窗', async () => {
    // 2026-11-16 用户反馈：作业面「去主对话」只切会话不开窗，看起来像点了没反应。
    renderShell()
    const win = screen.getByTestId('cockpit-chat-window')
    fireEvent.click(screen.getByText('close'))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('false'))
    fireEvent(window, new CustomEvent('octopus:cabin-main-chat'))
    await waitFor(() => expect(win.getAttribute('data-open')).toBe('true'))
  })
})
