import type { Locator, Page } from '@playwright/test'

// Guided motion depends on actual map geometry and viewport size. Advance
// the simulated clock to visible cues instead of assuming one trip length.
export async function advanceTo(page: Page, target: Locator, tick = 100, limit = 20000) {
  for (let elapsed = 0; elapsed <= limit; elapsed += tick) {
    if (await target.count()) return elapsed
    await page.clock.fastForward(tick)
  }
  throw new Error('Camera did not reach ' + target.toString() + ' within ' + limit + ' ms')
}

export const connectionTime = (page: Page, tick?: number) =>
  advanceTo(page, page.locator('.guided-connection'), tick)

export const arrival = (page: Page, tick?: number) =>
  advanceTo(page, page.locator('.stage[aria-busy="false"]'), tick)
