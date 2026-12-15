// 舱景图 → blob URL（同 crew/clip-blob.ts）。
//
// 桌面端（Electron）里 <img> 直连原 URL 走 Chromium 的图片加载管线，实测要等
// ~15s 才回响应，而同一张图 fetch 只要几十毫秒 —— 点 SCENE 文字已经变了、
// 背景却迟迟不换，就是这个。先 fetch 成 Blob 再挂 blob URL，按 src 缓存，
// 失败回退原 URL（网页端行为不变）。

const cache = new Map<string, Promise<string>>()

export function sceneMediaUrl(src: string): Promise<string> {
  if (
    typeof fetch !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(src)
  }
  const hit = cache.get(src)
  if (hit) return hit
  const task = fetch(src, { cache: 'force-cache' })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.blob()
    })
    .then((blob) => URL.createObjectURL(blob))
    .catch(() => src)
  cache.set(src, task)
  return task
}

/** 仅测试用：清空缓存（模块级缓存会跨用例保留）。 */
export function __resetSceneMediaCache(): void {
  cache.clear()
}
