// packages/web-app/e2e/tests/cockpit-face-z.spec.ts
//
// 2026-12-07 用户：「在全舱模式里，窗口基本都能做到谁最后打开在最上层。但点舱籍
// → 展开 → 点一个项目之后，打开的这个窗口跑到 chat 窗口后面。」
//
// 根因：面（.ck12-face，作业 / 项目 / 舱籍 dossier）的层级钉在 CSS 的
// z-index:201，而通讯台 / 模块窗 / treewin 走共享 z 栈（nextZ ≥ 101，点几次就
// 越过 201）。修法：面也接进同一套栈（nextZAbove(202)），开面取号、
// pointerdown 再抬层，背幕紧贴面的下一层。
//
// 这里用「舱籍总览」面走同一条路径：它和项目面是同一个 .ck12-face 容器。
// 不发聊天消息（不烧 LLM），backend 不在 → 全 skip。

import { expect, test, type Locator } from "@playwright/test"
import {
  cleanupCabin,
  gotoCockpit,
  log,
  seedCockpitCabin,
  serverReachable,
  tempScreenshotPath,
  type SeededCockpit,
} from "../helpers/cockpit-helpers"

const VIEWPORT = { width: 1600, height: 900 }

let seed: SeededCockpit | null = null
let skipReason: string | null = null

test.describe.configure({ mode: "serial" })

/** computed z-index（无 z-index 时 style 为 "auto" → 0）。 */
async function zOf(loc: Locator): Promise<number> {
  return loc.evaluate((el) => Number(window.getComputedStyle(el as HTMLElement).zIndex) || 0)
}

test.describe("全域座舱 · 面的层级（谁最后打开在最上层）", () => {
  test.beforeAll(async () => {
    if (!(await serverReachable())) {
      skipReason = "OCTOPUS backend unreachable (OCTOPUS_SERVER_URL ?? http://localhost:3001)"
      return
    }
    seed = await seedCockpitCabin()
    log(`face-z seed cabin ${seed.cabin.id}`)
  })

  test.beforeEach(async ({ page }) => {
    test.skip(!!skipReason, skipReason ?? "")
    await page.setViewportSize(VIEWPORT)
  })

  test.afterAll(async () => {
    if (!seed) return
    await cleanupCabin(seed.cabin.id)
  })

  test("先开的通讯台要被后开的面压住（面走共享 z 栈）", async ({ page }) => {
    await gotoCockpit(page, seed!.cabin.id)
    await expect.poll(async () => page.locator('[data-testid^="cockpit-rail-row-"]').count(), {
      timeout: 20_000,
    }).toBeGreaterThan(0)

    // ① 先开着主通讯台 —— 它走共享 z 栈（nextZ 从 101 起）。
    // 用 ⌘K（同 cockpit-v20 的 openComms）：停靠 pill 是切换语义，不可靠。
    await page.keyboard.press("Meta+k")
    const win = page.getByTestId("cockpit-chat-window")
    await expect(win).toHaveAttribute("data-open", "true", { timeout: 15_000 })
    await expect.poll(async () => (await win.boundingBox())?.width ?? 0, { timeout: 15_000 })
      .toBeGreaterThan(100)
    const chatZ = await zOf(win)
    expect(chatZ).toBeGreaterThan(100)

    // ② 点行尾 ▦（详情）= 开面。舱籍 → 展开 → 点项目打开的项目面是同一个
    // .ck12-face 容器（CockpitProjectFace 渲在它里面），层级语义完全一致。
    // 不点行本体的第一个按钮：那是 💬（对话弹窗）。
    await page.getByRole("button", { name: /^详情 / }).first().click()
    const face = page.getByTestId("cockpit-face")
    await expect(face).toBeVisible({ timeout: 15_000 })
    // 开面取号是 effect 里的事：等它抬到栈顶（≥203）再量。
    await expect.poll(async () => zOf(face), { timeout: 10_000 }).toBeGreaterThanOrEqual(203)
    const faceZ = await zOf(face)

    // 面的层级必须高于「先开的」通讯台 —— 这正是 2026-12-07 报的那条。
    expect(faceZ).toBeGreaterThan(chatZ)
    // 也高于被钉死的老层级（201）与两套既有层（模块窗 40 / 右栏 160）。
    expect(faceZ).toBeGreaterThan(201)

    // ③ 背幕紧贴面的下一层：仍压得住通讯台，且不反盖住面自己。
    const scrimZ = await zOf(page.getByTestId("cockpit-face-scrim"))
    expect(scrimZ).toBe(faceZ - 1)
    expect(scrimZ).toBeGreaterThan(chatZ)

    const shot = tempScreenshotPath("cockpit-face-z.png")
    await page.screenshot({ path: shot })
    log(`face z=${faceZ} / chat z=${chatZ} → ${shot}`)
  })

  test("连续开面：后开的那条更高（号只增不减）", async ({ page }) => {
    await gotoCockpit(page, seed!.cabin.id)
    await expect.poll(async () => page.locator('[data-testid^="cockpit-rail-row-"]').count(), {
      timeout: 20_000,
    }).toBeGreaterThan(0)
    const row = page.locator('[data-testid^="cockpit-rail-row-"]').first()

    const openFace = async (): Promise<number> => {
      await page.getByRole("button", { name: /^详情 / }).first().click()
      const face = page.getByTestId("cockpit-face")
      await expect(face).toBeVisible({ timeout: 15_000 })
      await expect.poll(async () => zOf(face), { timeout: 10_000 }).toBeGreaterThanOrEqual(203)
      const z = await zOf(face)
      // Esc 收面（走 CockpitLayerStack，优先级 65）。
      await page.keyboard.press("Escape")
      await expect(face).toBeHidden({ timeout: 10_000 })
      return z
    }

    const first = await openFace()
    const second = await openFace()
    expect(second).toBeGreaterThan(first)
  })
})
