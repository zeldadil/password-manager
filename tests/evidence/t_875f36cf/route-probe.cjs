// Ad-hoc real-browser route probe for t_875f36cf (not committed as a test).
// Usage: node route-probe.cjs <repoDir> <baseUrl> <outFile>
const { createRequire } = require('node:module')
const fs = require('node:fs')
const [repo, base, out] = process.argv.slice(2)
const req = createRequire(repo + '/package.json')
const { chromium, firefox } = req('@playwright/test')

const PATHS = ['/', '/login', '/unlock', '/vault', '/folders', '/tags', '/settings',
  '/generator', '/resources/abc', '/does-not-exist', '/vault/nope']

;(async () => {
  const lines = []
  for (const [name, type] of [['chromium', chromium], ['firefox', firefox]]) {
    const browser = await type.launch()
    for (const p of PATHS) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
      await page.goto(base + p)
      await page.waitForLoadState('networkidle')
      await page.waitForTimeout(300)
      const r = await page.evaluate(() => ({
        path: location.pathname,
        h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()).join('|'),
        title: document.title,
        histLen: history.length,
      }))
      // Network errors against the absent API are expected; router errors are not.
      const routerErr = errors.filter((e) => /Router|useNavigate|route/i.test(e))
      lines.push(`${name} ${p} -> path=${r.path} h1=${r.h1} title="${r.title}" history=${r.histLen} routerErrors=${routerErr.length}${routerErr.length ? ' ' + JSON.stringify(routerErr) : ''}`)
      await page.close()
    }
    await browser.close()
  }
  fs.writeFileSync(out, lines.join('\n') + '\n')
  console.log(lines.join('\n'))
})().catch((e) => { console.error(e); process.exit(1) })
