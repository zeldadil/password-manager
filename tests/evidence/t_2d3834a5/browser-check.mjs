// Real-browser check of the FE-OPB-1 web flows against a real API (evidence script).
//
// Prerequisites (see tests/evidence/t_2d3834a5/README.md):
//   - API on 127.0.0.1:3917 (fresh migrated SQLite)
//   - built web app served by `vite preview` on 127.0.0.1:4917 (proxying /auth → API)
// Usage: node tests/evidence/t_2d3834a5/browser-check.mjs <chromium|firefox|webkit> <outDir>
//
// Records every request the page sends and asserts that none contains the master
// password (raw, NFC/NFD, base64, hex, URI-encoded). Takes screenshots of the
// "deriving" state and of the generic 401 message. Synthetic data only.

import { chromium, firefox, webkit } from '@playwright/test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const engines = { chromium, firefox, webkit }
const [engineName = 'chromium', outDir = '.'] = process.argv.slice(2)
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4917'
mkdirSync(outDir, { recursive: true })

const run = Date.now().toString(36)
const EMAIL = `browser-${engineName}-${run}@example.test`
const USERNAME = `browser${engineName}${run}`
const MASTER_PASSWORD = `Browser-Synthetic-Pässword-${run}`

function passwordForms(pw) {
  const utf8 = Buffer.from(pw.normalize('NFC'), 'utf8')
  return [pw, pw.normalize('NFC'), pw.normalize('NFD'), utf8.toString('base64'), utf8.toString('hex'), encodeURIComponent(pw)]
}

const log = { engine: engineName, email: EMAIL, steps: [], requests: [], consoleErrors: [], checks: {} }
const step = (s) => {
  log.steps.push(s)
  console.log(`[${engineName}] ${s}`)
}

const browser = await engines[engineName].launch()
const page = await browser.newPage()
page.on('request', (req) => {
  if (!req.url().startsWith(BASE)) return
  const path = new URL(req.url()).pathname
  if (!path.startsWith('/auth/') && !path.startsWith('/api/')) return
  log.requests.push({
    method: req.method(),
    path,
    headers: req.headers(),
    body: req.postData() ?? '',
  })
})
page.on('response', (res) => {
  const path = new URL(res.url()).pathname
  const rec = [...log.requests].reverse().find((r) => r.path === path && r.status === undefined)
  if (rec) rec.status = res.status()
})
page.on('console', (msg) => {
  if (msg.type() === 'error') log.consoleErrors.push(msg.text())
})

try {
  // 1. Register
  await page.goto(`${BASE}/register`)
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Username').fill(USERNAME)
  await page.getByLabel('Master password', { exact: true }).fill(MASTER_PASSWORD)
  await page.getByLabel('Confirm master password').fill(MASTER_PASSWORD)
  await page.getByRole('button', { name: 'Create account' }).click()
  const deriving = page.getByText('Deriving your encryption key')
  await deriving.waitFor({ state: 'visible', timeout: 10_000 })
  log.checks.registerDerivingVisible = true
  await page.screenshot({ path: join(outDir, `${engineName}-1-register-deriving.png`) })
  await page.getByRole('heading', { name: 'Login', level: 1 }).waitFor({ timeout: 60_000 })
  await page.getByText('Account created').waitFor()
  await page.screenshot({ path: join(outDir, `${engineName}-2-login-after-register.png`) })
  step('registered via UI; landed on /login with confirmation')

  // 2. Sign in (prelogin → derive → unlock → unwrap)
  const t0 = Date.now()
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Master password').fill(MASTER_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByText('Deriving your encryption key').waitFor({ state: 'visible', timeout: 10_000 })
  log.checks.unlockDerivingVisible = true
  await page.screenshot({ path: join(outDir, `${engineName}-3-unlock-deriving.png`) })
  await page.getByRole('heading', { name: 'Vault', level: 1 }).waitFor({ timeout: 60_000 })
  log.checks.unlockMs = Date.now() - t0
  await page.screenshot({ path: join(outDir, `${engineName}-4-vault.png`) })
  step(`signed in via UI in ${log.checks.unlockMs} ms (includes the real Argon2id derivation)`)

  // 3. Storage: nothing persisted
  log.checks.storage = await page.evaluate(async () => ({
    localStorageKeys: Object.keys(localStorage),
    sessionStorageKeys: Object.keys(sessionStorage),
    indexedDbDatabases: typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).map((d) => d.name) : 'n/a',
  }))

  // 4. Lock → /unlock; unlock again
  await page.getByRole('button', { name: 'Lock vault' }).click()
  await page.getByRole('heading', { name: 'Unlock', level: 1 }).waitFor()
  step('locked → /unlock')
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Master password').fill(MASTER_PASSWORD)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByRole('heading', { name: 'Vault', level: 1 }).waitFor({ timeout: 60_000 })
  step('unlocked again → /vault')

  // 5. Sign out → /login
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Login', level: 1 }).waitFor()
  step('signed out → /login')

  // 6. Wrong password → generic 401 message
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Master password').fill('Browser-wrong-password-0000')
  await page.getByRole('button', { name: 'Sign in' }).click()
  const alert = page.getByRole('alert')
  await alert.waitFor({ timeout: 60_000 })
  log.checks.wrongPasswordAlert = (await alert.textContent())?.trim()
  log.checks.pageShowsServerText = (await page.content()).includes('Invalid credentials')
  await page.screenshot({ path: join(outDir, `${engineName}-5-wrong-password.png`) })
  step(`wrong password → alert "${log.checks.wrongPasswordAlert}"`)

  // 7. Network assertions
  const leaks = []
  for (const r of log.requests) {
    const hay = `${r.path}\n${JSON.stringify(r.headers)}\n${r.body}`
    for (const form of passwordForms(MASTER_PASSWORD)) if (hay.includes(form)) leaks.push(`${r.method} ${r.path}`)
    for (const form of passwordForms('Browser-wrong-password-0000')) if (hay.includes(form)) leaks.push(`${r.method} ${r.path} (wrong pw)`)
  }
  log.checks.requestsWithMasterPassword = leaks
  log.checks.authSequence = log.requests.map((r) => `${r.method} ${r.path} ${r.status ?? '?'}`)

  // Redact proofs/tokens from the saved log: keep only key names + sizes.
  for (const r of log.requests) {
    if (r.body) {
      try {
        const parsed = JSON.parse(r.body)
        r.body = Object.fromEntries(
          Object.entries(parsed).map(([k, v]) => [
            k,
            ['email', 'username', 'identifier'].includes(k) ? v : typeof v === 'string' ? `<${Buffer.from(v, 'base64').length} bytes, redacted>` : v,
          ]),
        )
      } catch {
        r.body = '<non-JSON, redacted>'
      }
    }
    if (r.headers.authorization) r.headers.authorization = 'Bearer <redacted>'
    delete r.headers.cookie
  }

  const ok =
    log.checks.registerDerivingVisible &&
    log.checks.unlockDerivingVisible &&
    leaks.length === 0 &&
    log.checks.storage.localStorageKeys.length === 0 &&
    log.checks.storage.sessionStorageKeys.length === 0 &&
    (log.checks.storage.indexedDbDatabases === 'n/a' || log.checks.storage.indexedDbDatabases.length === 0) &&
    log.checks.wrongPasswordAlert === 'Invalid email or master password.' &&
    !log.checks.pageShowsServerText
  log.result = ok ? 'PASS' : 'FAIL'
} catch (err) {
  log.result = 'ERROR'
  log.error = String(err?.stack ?? err)
  await page.screenshot({ path: join(outDir, `${engineName}-error.png`) }).catch(() => {})
} finally {
  writeFileSync(join(outDir, `${engineName}-browser-check.json`), JSON.stringify(log, null, 2) + '\n')
  await browser.close()
  console.log(`[${engineName}] RESULT ${log.result}`)
  process.exitCode = log.result === 'PASS' ? 0 : 1
}
