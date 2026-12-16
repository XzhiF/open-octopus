import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  createTerminalSession: vi.fn(),
  deleteTerminalSession: vi.fn(),
}))

vi.mock('@/lib/terminal-api', () => ({
  createTerminalSession: apiMock.createTerminalSession,
  deleteTerminalSession: apiMock.deleteTerminalSession,
  TERMINAL_SHELL_OPTIONS: [],
  DEFAULT_TERMINAL_SHELL: 'cmd',
}))

import {
  bindTerminalCabin,
  closeTerminalTab,
  createTerminalTab,
  expandTerminal,
  getTerminalState,
  minimizeTerminal,
  renameTerminalTab,
  resetTerminalOnUnmount,
  switchTerminalTab,
  toggleTerminal,
} from '../terminal-controller'

function meta(id: string, shell = 'powershell') {
  return {
    id,
    cabinId: 'c1',
    shell,
    shellName: shell,
    cwd: 'C:/tmp',
    cols: 80,
    rows: 24,
    alive: true,
    exitCode: null,
    createdAt: Date.now(),
  }
}

beforeEach(() => {
  resetTerminalOnUnmount()
  apiMock.createTerminalSession.mockReset()
  apiMock.deleteTerminalSession.mockReset()
  apiMock.createTerminalSession.mockImplementation(async (input: { shell?: string }) => meta('s-' + Math.random().toString(36).slice(2), input.shell))
})

describe('terminal-controller（多标签 / 收起不杀会话）', () => {
  it('新建 tab：open + everOpened，会话创建后拿到 sessionId', async () => {
    bindTerminalCabin('c1')
    const pending = createTerminalTab('powershell')
    expect(getTerminalState().open).toBe(true)
    expect(getTerminalState().everOpened).toBe(true)
    expect(getTerminalState().tabs[0].status).toBe('connecting')
    await pending
    const tab = getTerminalState().tabs[0]
    expect(tab.status).toBe('ready')
    expect(tab.sessionId).toBeTruthy()
    expect(tab.name).toBe('终端 1')
  })

  it('多标签并存、切换后各 tab 保留元数据；命名递增', async () => {
    bindTerminalCabin('c1')
    await createTerminalTab('powershell')
    await createTerminalTab('cmd')
    const state = getTerminalState()
    expect(state.tabs.length).toBe(2)
    expect(state.tabs.map((t) => t.name)).toEqual(['终端 1', '终端 2'])
    expect(state.activeId).toBe(state.tabs[1].id)
    switchTerminalTab(state.tabs[0].id)
    expect(getTerminalState().activeId).toBe(state.tabs[0].id)
  })

  it('收起只隐藏窗口，不删会话；展开后 tabs 原样回来', async () => {
    bindTerminalCabin('c1')
    await createTerminalTab('powershell')
    await createTerminalTab('cmd')
    toggleTerminal() // open → minimize
    let state = getTerminalState()
    expect(state.open).toBe(false)
    expect(state.minimized).toBe(true)
    expect(state.tabs.length).toBe(2)
    expect(apiMock.deleteTerminalSession).not.toHaveBeenCalled()
    // 再点：minimized → expand
    toggleTerminal()
    state = getTerminalState()
    expect(state.open).toBe(true)
    expect(state.minimized).toBe(false)
  })

  it('关闭标签页才 DELETE 该会话；最后一个关掉窗口消失且不再显示「新」', async () => {
    bindTerminalCabin('c1')
    await createTerminalTab('powershell')
    await createTerminalTab('cmd')
    const [tab1, tab2] = getTerminalState().tabs
    closeTerminalTab(tab2.id)
    let state = getTerminalState()
    expect(state.tabs.length).toBe(1)
    expect(state.activeId).toBe(tab1.id)
    expect(apiMock.deleteTerminalSession).toHaveBeenCalledWith(tab2.sessionId)
    closeTerminalTab(tab1.id)
    state = getTerminalState()
    expect(state.tabs).toEqual([])
    expect(state.open).toBe(false)
    expect(state.minimized).toBe(false)
    expect(state.everOpened).toBe(true)
  })

  it('renameTerminalTab：改显示名（去首尾空白、压缩空白、空名忽略、限长 32）', async () => {
    bindTerminalCabin('c1')
    await createTerminalTab('cmd')
    const tab = getTerminalState().tabs[0]
    renameTerminalTab(tab.id, '  我的  终端  ')
    expect(getTerminalState().tabs[0].name).toBe('我的 终端')
    renameTerminalTab(tab.id, '   ')
    expect(getTerminalState().tabs[0].name).toBe('我的 终端')
    renameTerminalTab(tab.id, 'x'.repeat(60))
    expect(getTerminalState().tabs[0].name.length).toBe(32)
  })

  it('创建失败（如本机没装 pwsh）→ tab 落 error 态，不抛错', async () => {
    apiMock.createTerminalSession.mockRejectedValueOnce(new Error('本机未安装 PowerShell 7'))
    bindTerminalCabin('c1')
    await createTerminalTab('pwsh')
    const tab = getTerminalState().tabs[0]
    expect(tab.status).toBe('error')
    expect(tab.error).toContain('未安装 PowerShell 7')
  })

  it('minimize 对空 tabs 无效；expand 空时新建默认 tab；换舱清空旧 tab', async () => {
    bindTerminalCabin('c1')
    minimizeTerminal()
    expect(getTerminalState().minimized).toBe(false)
    expandTerminal()
    await Promise.resolve()
    expect(getTerminalState().tabs.length).toBe(1)
    const oldSession = getTerminalState().tabs[0].sessionId
    bindTerminalCabin('c2')
    expect(apiMock.deleteTerminalSession).toHaveBeenCalledWith(oldSession, { keepalive: false })
    expect(getTerminalState().cabinId).toBe('c2')
    expect(getTerminalState().tabs).toEqual([])
  })
})
