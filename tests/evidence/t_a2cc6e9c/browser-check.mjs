// Real-browser check of the FE-OPB-2 master-password change (evidence script).
//
// Prerequisites (see tests/evidence/t_a2cc6e9c/README.md):
//   - API on 127.0.0.1:3927 (fresh migrated SQLite)
//   - built web app served by `vite preview` on 127.0.0.1:4927 (proxying /auth, /api → API)
// Usage: node tests/evidence/t_a2cc6e9c/browser-check.mjs <chromium|firefox|webkit> <outDir>
//
// Flow: register → sign in → Settings → Change master password → wrong current
// password (generic message, no change request) → real change → /unlock with the
// notice → unlock with the NEW password → vault. Records every /auth and /api
// request and asserts that none contains either master password (raw, NFC/NFD,
// base64, hex, URI-encoded), that no /auth/lock follows the change, and that no
// browser storage was written. Request bodies are redacted in the saved log
// (field names and byte sizes only). Synthetic data only.

import { chromium, firefox, webkit } from '@playwright/test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const engines = { chromium, firefox, webkit }
const [engineName = 'chromium', outDir = '.'] = process.argv.slice(2)
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4927'
mkdirSync(outDir, { recursive: true })

const run = Date.now().toString(36)
const EMAIL = `feopb2-${engineName}-${run}@example.test`
const USERNAME = `feopb2${engineName}${run}`
const OLD_PW = `Browser-Old-Pässword-${run}`
const NEW_PW = `Browser-New-Pässword-${run}`
const WRONG_PW = `Browser-Wrong-Password-${run}`

function passwordForms(pw) {
  const utf8 = Buffer.from(pw.normalize('NFC'), 'utf8')
  return [pw, pw.normalize('NFC'), pw.normalize('NFD'), utf8.toString('base64'), utf8.toString('hex'), encodeURIComponent(pw)]
}

/** Field names + decoded byte sizes only: no proof, secret or token value is kept. */
function redact(body) {
  if (!body) return ''
  try {
    const parsed = JSON.parse(body)
    return Object.fromEntries(
      Object.entries(parsed).map(([k, v]) => [
        k,
        typeof v === 'string' && /^[A-Za-z0-9+/]+=*$/.test(v) && k !== 'identifier' && k !== 'email' && k !== 'username'
          ? `<${Buffer.from(v, 'base64').length} bytes>`
          : k === 'identifier' || k === 'email' || k === 'username'
            ? v
            : '<redacted>',
      ]),
    )
  } catch {
    return '<non-json>'
  }
}

const log = { engine: engineName, email: EMAIL, steps: [], requests: [], consoleErrors: [], checks: {} }
const raw = []
const step = (s) => {
  log.steps.push(s)
  console.log(`[${engineName}] ${s}`)
}

const browser = await engines[engineName].launch()
const page = await browser.newPage()
// Records whether the "deriving" status ever reached the DOM (argon2-browser
// blocks the main thread, so a screenshot can miss it even when it rendered).
await page.addInitScript(() => {
  new MutationObserver(() => {
    if (document.body?.textContent?.includes('Deriving your encryption keys')) {
      window.__derivingSeen = true
    }
  }).observe(document, { subtree: true, childList: true, characterData: true })
})
page.on('request', (req) => {
  if (!req.url().startsWith(BASE)) return
  const path = new URL(req.url()).pathname
  if (!path.startsWith('/auth/') && !path.startsWith('/api/')) return
  raw.push({ path, url: req.url(), headers: req.headers(), body: req.postData() ?? '' })
  log.requests.push({ method: req.method(), path, body: redact(req.postData() ?? '') })
})
page.on('response', (res) => {
  const path = new URL(res.url()).pathname
  const rec = [...log.requests].reverse().find((r) => r.path === path && r.status === undefined)
  if (rec) rec.status = res.status()
})
page.on('console', (msg) => {
  if (msg.type() === 'error') log.consoleErrors.push(msg.text())
})

const authPaths = () => log.requests.filter((r) => r.path.startsWith('/auth/')).map((r) => `${r.path} ${r.status}`)

let ok = false
try {
  step('register')
  await page.goto(`${BASE}/register`)
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Username').fill(USERNAME)
  await page.getByLabel('Master password', { exact: true }).fill(OLD_PW)
  await page.getByLabel('Confirm master password').fill(OLD_PW)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.getByRole('heading', { name: 'Login', level: 1 }).waitFor({ timeout: 60_000 })

  step('sign in with the old password')
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Master password').fill(OLD_PW)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'Vault', level: 1 }).waitFor({ timeout: 60_000 })

  step('open Settings → Change master password (in-app navigation: the session is memory only)')
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor()
  await page.getByRole('link', { name: 'Change master password' }).click()
  await page.getByRole('heading', { name: 'Change master password', level: 1 }).waitFor()
  await page.screenshot({ path: join(outDir, `${engineName}-1-change-form.png`), fullPage: true })

  step('wrong current password')
  const beforeWrong = log.requests.length
  await page.getByLabel('Current master password').fill(WRONG_PW)
  await page.getByLabel('New master password', { exact: true }).fill(NEW_PW)
  await page.getByLabel('Confirm new master password').fill(NEW_PW)
  await page.getByRole('button', { name: 'Change master password' }).click()
  // No screenshot of the deriving state: argon2-browser blocks the main thread,
  // so a capture only lands once the derivation is over (tried: it showed the
  // final error). The DOM observer above is the proof that the status rendered.
  const alert = page.getByRole('alert')
  await alert.waitFor({ timeout: 60_000 })
  log.checks.derivingStatusSeen = await page.evaluate(() => window.__derivingSeen === true)
  log.checks.wrongAlertText = await alert.innerText()
  log.checks.wrongRequests = log.requests.slice(beforeWrong).map((r) => `${r.path} ${r.status}`)
  await page.screenshot({ path: join(outDir, `${engineName}-2-wrong-current.png`), fullPage: true })

  step('real change')
  const beforeChange = log.requests.length
  await page.getByLabel('Current master password').fill(OLD_PW)
  await page.getByLabel('New master password', { exact: true }).fill(NEW_PW)
  await page.getByLabel('Confirm new master password').fill(NEW_PW)
  await page.getByRole('button', { name: 'Change master password' }).click()
  await page.getByRole('heading', { name: 'Unlock', level: 1 }).waitFor({ timeout: 60_000 })
  log.checks.afterChangeUrl = new URL(page.url()).pathname
  log.checks.noticeText = await page.getByRole('status').filter({ hasText: 'Master password changed' }).innerText()
  log.checks.changeRequests = log.requests.slice(beforeChange).map((r) => `${r.path} ${r.status}`)
  log.checks.changeBodyFields = Object.keys(
    log.requests.slice(beforeChange).find((r) => r.path === '/auth/change-password')?.body ?? {},
  ).sort()
  await page.screenshot({ path: join(outDir, `${engineName}-3-unlock-after-change.png`), fullPage: true })

  step('unlock with the new password')
  await page.getByLabel('Email').fill(EMAIL)
  await page.getByLabel('Master password').fill(NEW_PW)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByRole('heading', { name: 'Vault', level: 1 }).waitFor({ timeout: 60_000 })
  await page.screenshot({ path: join(outDir, `${engineName}-4-vault-new-password.png`), fullPage: true })

  log.checks.storage = await page.evaluate(() => ({
    localStorage: localStorage.length,
    sessionStorage: sessionStorage.length,
  }))
  const leaks = []
  for (const r of raw) {
    const hay = `${r.url}\n${JSON.stringify(r.headers)}\n${r.body}`
    for (const pw of [OLD_PW, NEW_PW, WRONG_PW]) {
      for (const f of passwordForms(pw)) if (hay.includes(f)) leaks.push(r.path)
    }
  }
  log.checks.requestsWithMasterPassword = [...new Set(leaks)]
  log.checks.authSequence = authPaths()

  ok =
    log.checks.derivingStatusSeen === true &&
    log.checks.wrongAlertText === 'The current master password is incorrect.' &&
    JSON.stringify(log.checks.wrongRequests) === JSON.stringify(['/auth/prelogin 200']) &&
    log.checks.afterChangeUrl === '/unlock' &&
    JSON.stringify(log.checks.changeRequests) ===
      JSON.stringify(['/auth/prelogin 200', '/auth/change-password 200']) &&
    JSON.stringify(log.checks.changeBodyFields) ===
      JSON.stringify(
        ['identifier', 'newAuthProof', 'newVaultKeyEncrypted', 'newVaultKeyIv', 'newVaultKeyTag', 'newVerifierSecret', 'oldAuthProof'],
      ) &&
    log.checks.requestsWithMasterPassword.length === 0 &&
    log.checks.storage.localStorage === 0 &&
    log.checks.storage.sessionStorage === 0
} catch (err) {
  log.error = String(err?.message ?? err).split('\n')[0]
  await page.screenshot({ path: join(outDir, `${engineName}-error.png`), fullPage: true }).catch(() => {})
} finally {
  log.result = ok ? 'PASS' : 'FAIL'
  writeFileSync(join(outDir, `${engineName}-browser-check.json`), JSON.stringify(log, null, 2) + '\n')
  await browser.close()
  console.log(`[${engineName}] ${log.result}`)
  process.exitCode = ok ? 0 : 1
}
