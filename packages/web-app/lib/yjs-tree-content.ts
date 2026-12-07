"use client"

// Yjs 文件树 → 文件内容（Y.Text）取用（2026-12-07 目录统一·内容也统一）
//
// 原先这段只活在 text-editor-tab.tsx 里（Monaco 组件文件）—— 于是「读 doc 里的
// 文件内容」这件事只有编辑器能顺手做，别的只读面板只好退回 REST。
// 抽成纯模块后三处共用同一份解析：目录窗、项目面、会话面、右栏工作区面板。

import * as Y from "yjs"

/** fileTree 里某个文件的 Y.Text（没有该文件 / 不是文本 → null，由调用方回落 REST）。 */
export function getYText(doc: Y.Doc, filePath: string): Y.Text | null {
  const tree = doc.getMap("fileTree")
  const segs = filePath.replace(/^\//, "").split("/")
  let current: Y.Map<unknown> = tree
  for (let i = 0; i < segs.length - 1; i++) {
    const next = current.get(segs[i])
    if (!next || !(next instanceof Y.Map)) return null
    current = next as Y.Map<unknown>
  }
  const fileNode = current.get(segs[segs.length - 1])
  if (!fileNode || !(fileNode instanceof Y.Map)) return null
  const ytext = fileNode.get("content")
  if (ytext instanceof Y.Text) return ytext
  return null
}
