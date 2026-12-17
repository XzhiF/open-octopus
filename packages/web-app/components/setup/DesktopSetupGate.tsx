'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { fetchSetupState, fetchSetupStatus, type SetupStatusResponse } from '@/lib/setup-api'
import { writeComposerProvider } from '@/lib/agent/composer-provider'
import { DesktopSetupWizard } from './DesktopSetupWizard'

/**
 * 首次启动向导入口：只在桌面端（或 OCTOPUS_DESKTOP_SETUP=1 联调）且用户尚未完成/跳过时，
 * 用向导替换主界面。dev / 普通浏览器默认不弹出。
 *
 * 启动时只读状态文件（/state，廉价、不扫描环境）；只有确实需要展示向导时才调用
 * /status 做配置检测。已完成/跳过的机器每次启动零检测。
 */
export function DesktopSetupGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SetupStatusResponse | null>(null)

  useEffect(() => {
    let alive = true
    fetchSetupState()
      .then(async (state) => {
        if (!alive) return
        // dev / 非桌面端，或已点过完成/跳过：不再检测，直接进主界面。
        if (!state.active || state.completed) return
        const next = await fetchSetupStatus()
        if (alive) setStatus(next)
      })
      .catch(() => {
        // 状态读取失败 / 服务不可用：不阻塞进入主界面
      })
    return () => { alive = false }
  }, [])

  if (status?.active && !status.completed) {
    return (
      <DesktopSetupWizard
        initialStatus={status}
        onFinished={({ skipped, preferredAgent }) => {
          // 让新会话草稿默认引擎跟随向导选择；跳过时不覆盖用户已有偏好。
          if (!skipped) writeComposerProvider(preferredAgent)
          setStatus((prev) => (prev ? { ...prev, completed: true, skipped, preferredAgent } : prev))
        }}
      />
    )
  }

  return <>{children}</>
}
