import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { afterAll, beforeAll, expect, it } from 'vitest'

const requireServer = createRequire(new URL('../../packages/server/package.json', import.meta.url))
const { chromium } = createRequire(requireServer.resolve('@playwright/mcp'))('playwright') as typeof import('playwright')
const requireWeb = createRequire(new URL('../../packages/web/package.json', import.meta.url))
let browser: Awaited<ReturnType<typeof chromium.launch>>
let server: import('vite').ViteDevServer
let listener: ReturnType<typeof createHttpServer>
let base: string

beforeAll(async () => {
  const { createServer } = (await import(
    requireWeb.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js')
  )) as typeof import('vite')
  server = await createServer({
    root: fileURLToPath(new URL('../../packages/web', import.meta.url)),
    configFile: false,
    css: { postcss: { plugins: [] } },
    cacheDir: process.env.PULSE_SETTINGS_CACHE,
    server: { middlewareMode: true, hmr: false },
  })
  listener = createHttpServer(server.middlewares)
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
  browser = await chromium.launch({ headless: true })
}, 30_000)

afterAll(async () => {
  await browser?.close()
  await server?.close()
  if (listener?.listening) await new Promise<void>((resolve) => listener.close(() => resolve()))
})
it('checks every settings route at desktop, tablet and phone widths without mutations', async () => {
  const shots = process.env.PULSE_SETTINGS_SHOTS
  const errors: string[] = []
  for (const width of [1440, 1280, 768, 390, 360]) {
    const page = await browser.newPage({ viewport: { width, height: width < 700 ? 844 : 1000 }, reducedMotion: 'reduce' })
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(8000)
    await page.goto(
      base +
        '/tests/settings.html?theme=' +
        ([1280, 360].includes(width) ? 'dark' : 'light') +
        ([768, 360].includes(width) ? '&large' : '')
    )
    const nav = page.locator('.sc-group button')
    await nav.first().waitFor()
    expect(await nav.count()).toBe(20)
    for (let i = 0; i < 20; i++) {
      const title = await nav.nth(i).innerText()
      await nav.nth(i).click()
      await page
        .locator('.settings-content h1')
        .getByText(title, { exact: true })
        .or(page.locator('.settings-content h1').filter({ hasText: title }))
        .first()
        .waitFor()
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const over = await page.locator('.settings-content').evaluate((el) => el.scrollWidth - el.clientWidth)
      if (over > 1) errors.push(width + ' ' + title + ' overflow ' + over)
      if (shots) await page.screenshot({ path: shots + '/' + width + '-' + i + '.png' })
      if (width < 768) await page.locator('.settings-back').click()
    }
    expect(await page.evaluate(() => (window as any).fixture.writes)).toEqual([])
    await page.close()
  }
  expect(errors).toEqual([])
}, 150000)
it('locates private fields by their static label and preserves drafts across drawers and navigation', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  const shots = process.env.PULSE_SETTINGS_SHOTS
  page.setDefaultTimeout(5000)
  const search = page.getByLabel('搜索设置')
  async function go(name: string) {
    await search.fill(name)
    await page.locator('.sc-group button').first().click()
    await page.locator('.settings-content').waitFor()
  }
  const back = () => page.locator('.settings-back').click()
  const checkLayout = async (name: string, selector = '.settings-content') => {
    const delta = await page
      .locator(selector)
      .last()
      .evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(delta, name).toBeLessThanOrEqual(1)
    if (shots) await page.screenshot({ path: shots + '/' + name + '.png' })
  }
  try {
    await page.goto(base + '/tests/settings.html?theme=dark')
    await search.fill('example.com')
    await page.getByText('没有匹配的设置').waitFor()
    await go('访问令牌')
    await page.locator('[data-setting=connection][open]').waitFor()
    const token = page.locator('input[type=password]').first()
    expect(await token.inputValue()).toBe('')
    await token.fill('fixture-secret-value')
    await page.getByText('查看变更', { exact: true }).click()
    expect(await page.locator('.sc-save').textContent()).not.toContain('fixture-secret-value')
    await back()
    await search.fill('fixture-secret-value')
    await page.getByText('没有匹配的设置').waitFor()
    await go('模型与服务商')
    await page.locator('[data-setting=providers] summary').first().click()
    await page.getByRole('button', { name: '编辑模型 示例模型' }).click()
    const modelCode = page.getByLabel('模型代码', { exact: true })
    await modelCode.fill('example-revised')
    await checkLayout('mobile-model', '.sc-drawer .ant-drawer-body')
    await page.getByText('完成编辑').click()
    await page.locator('.ant-drawer-open').waitFor({ state: 'detached' })
    await back()
    await go('思考深度')
    await page.locator('[data-setting=reason][open]').waitFor()
    await page.getByRole('button', { name: '上移' }).nth(1).click()
    await checkLayout('mobile-route')
    await back()
    await go('高级配置')
    const config = JSON.parse(await page.getByLabel('完整配置 JSON').inputValue())
    expect(config.taskRouting.reason).toEqual(['local/review', 'sample/chat'])
    expect(config.providers.sample.models.chat.modelCode).toBe('example-revised')
    expect(config.jarvis.token).toBe('fixture-secret-value')
    await page.getByText('取消修改', { exact: true }).click()
    await page.getByRole('button', { name: '确认', exact: true }).click()
    await page.locator('.sc-save').waitFor({ state: 'detached' })
    await back()
    await go('MCP')
    await page.getByRole('button', { name: '编辑服务' }).click()
    await page.getByLabel('启动命令').first().waitFor()
    await checkLayout('mobile-mcp', '.sc-drawer .ant-drawer-body')
    await page.keyboard.press('Escape')
    await page.locator('.ant-drawer-open').waitFor({ state: 'detached' })
    await back()
    await go('网页搜索')
    await page.locator('[data-setting=web_search][open]').waitFor()
    await checkLayout('mobile-plugins')
    await back()
    await go('声纹')
    await page.locator('[data-setting=voice-print]').waitFor()
    await back()
    await go('助手名字')
    await page.getByLabel('助手名字', { exact: true }).fill('保留昵称')
    await back()
    await go('助手名字')
    expect(await page.getByLabel('助手名字', { exact: true }).inputValue()).toBe('保留昵称')
    await page.getByText('取消修改', { exact: true }).click()
    await back()
    await go('归档对话')
    await page.getByText('打开归档对话').click()
    await page.locator('.archive-item').waitFor()
    await checkLayout('mobile-archive', '.archive-shell')
    expect(await page.evaluate(() => (window as any).fixture.writes)).toEqual([])
    await page.goto(base + '/tests/settings.html?paired')
    expect(await page.locator('.sc-group button').count()).toBe(19)
    await go('模型与服务商')
    await page.getByText(/完整后台配置只在本机/).waitFor()
    expect(await page.locator('[data-setting=providers]').count()).toBe(0)
    await back()
    await go('软件更新')
    await page.getByText(/请在本机管理页/).waitFor()
    expect(await page.locator('.update-center button').count()).toBe(0)
  } finally {
    await page.close()
  }
}, 60000)
it('uses keyboard navigation, local appearance persistence and the simulated provider onboarding flow', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 940 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  const unexpected: string[] = []
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === base && !url.pathname.startsWith('/api/')) return route.continue()
    unexpected.push(url.pathname)
    return route.abort()
  })
  try {
    await page.goto(base + '/tests/settings.html')
    const search = page.getByLabel('搜索设置')
    await search.fill('主题')
    await search.press('Enter')
    const light = page.getByRole('radio', { name: /浅色/ })
    await light.focus()
    await light.press('ArrowRight')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    await light.press('ArrowLeft')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'system')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pulse-web-appearance')!).theme)).toEqual('system')
    await search.fill('联网')
    await search.press('Enter')
    await page.locator('[data-setting=network]').waitFor()
    await search.fill('上下文')
    await page.locator('.sc-group button').filter({ hasText: '运行与存储' }).click()
    await page.locator('[data-setting=compression]').waitFor()
    await search.fill('审批')
    await page.locator('.sc-group button').filter({ hasText: '全局审批模式' }).click()
    await page.locator('[data-setting=mode]').waitFor()
    expect(await page.evaluate(() => (window as any).fixture.writes)).toEqual([])
    await page.goto(base + '/tests/provider-wizard.html')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('OpenRouter').click()
    await page.getByLabel('API Key', { exact: true }).fill('test-fixture')
    await button('获取全部模型').click()
    await page.getByText('将导入 41 个模型').waitFor()
    expect(await page.getByRole('listitem').count()).toBe(15)
    await button('下一页').click()
    await page.getByText('预览模型 15', { exact: true }).first().waitFor()
    await page.setViewportSize({ width: 360, height: 844 })
    const modal = page.locator('.sc-modal .ant-modal-body')
    expect(await modal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.getByLabel('搜索接入模型').fill('preview-model-40')
    await button('验证所选模型').click()
    await button('完成接入').click()
    await page.locator('.ant-modal').waitFor({ state: 'detached' })
    expect(unexpected).toEqual([])
  } finally {
    await page.close()
  }
}, 30000)
