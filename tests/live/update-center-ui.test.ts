import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createLocalHost, H5Server } from '../../packages/server/src/index.js'
import { updateFixture } from '../update-fixtures.js'
import { releaseId } from '../../packages/server/src/updates/contracts.js'

const web = process.env.PULSE_UPDATE_TEST_WEB
const screenshots = process.env.PULSE_UPDATE_TEST_SHOTS
// Use a fresh production Web build. Only the ephemeral fixture's signing key is trusted.
it.skipIf(!web)('updates the actual H5 client from a local signed feed, refreshes and rolls back', async () => {
  const require = createRequire(new URL('../../packages/server/package.json', import.meta.url))
  const { chromium } = createRequire(require.resolve('@playwright/mcp'))('playwright')
  const f = await updateFixture()
  const host = createLocalHost({ cwd: f.root, dataDir: f.dataDir, provider: { provider: 'mock', defaultModel: 'mock' }, jarvis: { enabled: false } })
  const server = new H5Server(host, { dataDir: f.dataDir, port: 0, host: '127.0.0.1',
    updates: { root: f.root, development: true, indexUrl: f.base + 'index.json', keys: f.keys, shellVersion: '0.13.0', chromium: 140 } })
  let browser
  try {
    const dir = join(f.root, 'app/node_modules/@hunterzhu/pulse-server/dist/web')
    await cp(web!, dir, { recursive: true })
    vi.stubEnv('PULSE_BOOTSTRAP_RUNTIME', f.root)
    const files: Record<string, Buffer> = {}
    for (const name of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!name.isFile()) continue
      const path = join(name.parentPath, name.name)
      files[path.slice(dir.length + 1).replaceAll('\\', '/')] = await readFile(path)
    }
    const current = JSON.parse(files['version.json']!.toString()).version
    const version = (Number(current.split('.')[0]) + 1) + '.0.0'
    const manifest = await f.add(version, 'frontend', files, { notes: '改善设置页面的更新体验。' })
    f.index()
    await host.init()
    const base = 'http://127.0.0.1:' + (await server.start()).port
    server.updates.stop()
    expect((await server.updates.status()).frontendVersion).toBe(current)
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({ viewport: { width: 1280, height: 940 }, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    const errors: string[] = []
    page.on('pageerror', (e: Error) => errors.push(e.message))
    const button = (name: string | RegExp) => page.getByRole('button', { name })
    const see = (text: string) => page.getByText(text, { exact: true }).first().waitFor({ state: 'visible' })
    await page.goto(base + '/settings/updates')
    const preference = page.getByRole('switch', { name: '自动更新' })
    await preference.click()
    await page.locator('[role=switch][aria-checked=false]').waitFor()
    expect(await server.updates.status()).toMatchObject({ autoDownload: false })
    await preference.click()
    await page.locator('[role=switch][aria-checked=true]').waitFor()
    await button('检查更新').click()
    await see('发现 1 项更新')
    if (screenshots) await mkdir(screenshots, { recursive: true })
    for (const [width, height, colorScheme] of [[1280, 940, 'light'], [1280, 940, 'dark'], [390, 844, 'dark'], [390, 844, 'light']] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme })
      await see('发现 1 项更新')
      await page.evaluate(() => document.fonts.ready)
      expect(await page.locator('.update-center').evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (screenshots) await page.screenshot({ path: join(screenshots, width + '-' + colorScheme + '.png') })
    }
    await page.locator('.uc-row summary').filter({ hasText: '用户界面' }).click()
    await page.locator('.uc-expanded .uc-notes').waitFor()
    await page.locator('.uc-row summary').filter({ hasText: '用户界面' }).click()
    await button('查看本次更新内容').click()
    await page.locator('.uc-log .uc-notes').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.uc-log').waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 1280, height: 940 })
    await page.locator('#versions summary').click()
    await see('Node.js')
    await page.locator('#diagnostics summary').click()
    await see('更新阶段')
    await button(/下载更新/).click()
    await see('更新已就绪')
    await button('立即安装').click()
    await page.getByRole('dialog').waitFor()
    await page.getByRole('dialog').getByRole('button', { name: /取\s*消/ }).click()
    expect((await server.updates.status()).frontend).toBe('bundled')
    await button('立即安装').click()
    await page.getByRole('dialog').waitFor()
    await server.updates.registerShell('0.13.1', 141)
    await page.getByRole('dialog').getByRole('button', { name: '立即安装' }).click()
    await page.getByText(/更新目标已变化/).first().waitFor()
    expect((await server.updates.status()).frontend).toBe('bundled')
    await button('空闲时安装').click()
    await button('保留草稿并刷新').click()
    await page.waitForFunction((id: string) => document.querySelector('meta[name="pulse-frontend"]')?.getAttribute('content') === id, releaseId(manifest))
    await see('Pulse 已是最新版本')
    await button('回退到上一版本').click()
    await button('确认回退').click()
    await button('保留草稿并刷新').click()
    await page.waitForFunction(() => document.querySelector('meta[name="pulse-frontend"]')?.getAttribute('content') === 'bundled')
    await button(/重新下载/).waitFor()
    expect((await server.updates.status()).frontend).toBe('bundled')
    const work = await context.newPage()
    work.setDefaultTimeout(15_000)
    await work.goto(base + '/work/new')
    const draft = '安装更新后保留这份未发送的草稿'
    const composer = work.locator('[contenteditable=true]').first()
    await composer.fill(draft)
    await button(/重新下载/).click()
    await see('更新已就绪')
    await button('立即安装').click()
    await page.getByRole('dialog').getByRole('button', { name: '立即安装' }).click()
    await work.getByRole('button', { name: '保留草稿并刷新' }).click()
    await work.waitForFunction((id: string) => document.querySelector('meta[name="pulse-frontend"]')?.getAttribute('content') === id, releaseId(manifest))
    await work.waitForFunction((text: string) => document.querySelector('[contenteditable=true]')?.textContent === text, draft)
    expect(errors).toEqual([])
  } finally {
    try { await browser?.close() }
    finally {
      try { await server.stop(); await host.close() }
      finally { vi.unstubAllEnvs(); await f.close(); await rm(f.root, { recursive: true, force: true }) }
    }
  }
}, 100_000)
