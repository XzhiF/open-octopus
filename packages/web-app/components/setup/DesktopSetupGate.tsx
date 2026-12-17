'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { fetchSetupStatus, type SetupStatusResponse } from '@/lib/setup-api'
import { writeComposerProvider } from '@/lib/agent/composer-provider'
import { DesktopSetupWizard } from './DesktopSetupWizard'

/**
 * 首次启动向导入口：只在桌面端（或 OCTOPUS_DESKTOP_SETUP=1 联调）且用户尚未完成/跳过时，
 * 用向导替换主界面。dev / 普通浏览器默认不弹出。
 */
export function DesktopSetupGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SetupStatusResponse | null>(null)

  useEffect(() => {
    let alive = true
    fetchSetupStatus()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch(() => {
        // 检测失败 / 服务不可用：不阻塞进入主界面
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
