'use client'

// 2026-11-30 用户：就地改名输入框（编队行 / 窗头共用）。
// 入口是显式按钮（✎ / 改），不做双击 —— 双击与单击「看详情」抢时序，真实双击
// 速度下改名永远进不去（原型三轮的教训）。⏎ / 失焦 = 提交；Esc = 取消；
// 空白折叠与长度上限由提交方（useSessionRename）统一处理。

import { useEffect, useRef } from 'react'

export function RenameInput({
  value,
  onCommit,
  onCancel,
  className,
  testId,
  ariaLabel = '会话名称',
}: {
  value: string
  onCommit: (next: string) => void
  onCancel: () => void
  className?: string
  testId?: string
  ariaLabel?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  // 提交 / 取消只认第一次：⏎ 提交后组件卸载，随后的 blur 可能再触发一次。
  const settled = useRef(false)

  useEffect(() => {
    const input = ref.current
    if (!input) return
    input.focus()
    input.select()
  }, [])

  const commit = () => {
    if (settled.current) return
    settled.current = true
    onCommit(ref.current?.value ?? value)
  }
  const cancel = () => {
    if (settled.current) return
    settled.current = true
    onCancel()
  }

  return (
    <input
      ref={ref}
      className={className}
      data-testid={testId}
      aria-label={ariaLabel}
      defaultValue={value}
      maxLength={60}
      title="⏎ 保存 · Esc 取消"
      onKeyDown={(event) => {
        // 行 / 窗头自己还有键盘处理（Enter = 开会话、方向键 = 换行），编辑时别冒泡。
        event.stopPropagation()
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          cancel()
        }
      }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={commit}
    />
  )
}
