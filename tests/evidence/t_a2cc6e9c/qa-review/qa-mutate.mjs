// QA reviewer mutation probes for t_a2cc6e9c (PR #189), complementary to the
// implementer's 14 (tests/evidence/t_a2cc6e9c/mutate.mjs). Each probe asserts its
// pattern occurs EXACTLY once, applies it, runs the named spec(s), restores the
// file byte for byte, and records killed/survived plus the failing test names.
// Usage: node qa-mutate.mjs <repoRoot> <outJson>
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const [repo, out] = process.argv.slice(2)
const WEB = join(repo, 'apps/web')
const CRYPTO = join(repo, 'packages/crypto')
const UNIT = ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts']
const PAGE = ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx']
const WEB_ALL = ['npx', 'vitest', 'run', '--exclude', '**/node_modules/**', '--exclude', '**/dist/**']
const INTEG = ['npx', 'vitest', 'run', '--config', 'tests/integration/web/vitest.config.ts',
  'tests/integration/web/pm-v1-change-password.integration.test.tsx']
const CRYPTO_T = ['npx', 'vitest', 'run', 'tests/client-derivation.test.ts']

const probes = [
  { id: 'Q1-new-keys-random-salt', file: 'apps/web/src/auth/pmV1.ts',
    from: 'deriveClientKeys(input.newMasterPassword, salt, newVerifierSecret)',
    to: 'deriveClientKeys(input.newMasterPassword, randomBytes(16), newVerifierSecret)', cwd: WEB, cmd: UNIT },
  { id: 'Q2-newAuthProof-from-old-keys', file: 'apps/web/src/auth/pmV1.ts',
    from: 'newAuthProof: toBase64(newKeys.authProof)', to: 'newAuthProof: toBase64(oldKeys.authProof)', cwd: WEB, cmd: UNIT },
  { id: 'Q3-refresh-drops-account', file: 'apps/web/src/auth/SessionProvider.tsx',
    from: 'account: account ?? prev.account,', to: 'account: account ?? null,', cwd: WEB, cmd: WEB_ALL },
  { id: 'Q3b-refresh-drops-account-integration', file: 'apps/web/src/auth/SessionProvider.tsx',
    from: 'account: account ?? prev.account,', to: 'account: account ?? null,', cwd: repo,
    cmd: ['npx', 'vitest', 'run', '--config', 'tests/integration/web/vitest.config.ts'] },
  { id: 'Q4-clear-keeps-account', file: 'apps/web/src/auth/SessionProvider.tsx',
    from: '    setState(EMPTY_SESSION)', to: '    setState((prev) => ({ ...EMPTY_SESSION, account: prev.account }))', cwd: WEB, cmd: WEB_ALL },
  { id: 'Q5-confirm-mismatch-not-checked', file: 'apps/web/src/pages/ChangePasswordPage.tsx',
    from: 'if (newPassword !== confirmPassword) {', to: 'if (false) {', cwd: WEB, cmd: PAGE },
  { id: 'Q6-no-passwordChanged-navState', file: 'apps/web/src/auth/SessionProvider.tsx',
    from: "{ revoke: false, navState: { passwordChanged: true } }", to: '{ revoke: false }', cwd: WEB, cmd: WEB_ALL },
  { id: 'Q7-after-change-goes-to-login', file: 'apps/web/src/auth/SessionProvider.tsx',
    from: "endSession('/unlock', { revoke: false", to: "endSession('/login', { revoke: false", cwd: WEB, cmd: WEB_ALL },
  { id: 'Q8-non-ok-not-checked', file: 'apps/web/src/auth/pmV1.ts',
    from: "const res = await postJson(fetchImpl, '/auth/change-password', JSON.stringify(body))\n    if (!res.ok) throw errorForStatus(res.status)",
    to: "const res = await postJson(fetchImpl, '/auth/change-password', JSON.stringify(body))", cwd: WEB, cmd: UNIT },
  { id: 'Q9-rewrap-seals-under-old-key', file: 'packages/crypto/src/client-derivation.ts',
    from: 'return await sealVaultKey(newVaultKey, plaintext);', to: 'return await sealVaultKey(oldVaultKey, plaintext);', cwd: CRYPTO, cmd: CRYPTO_T },
  { id: 'Q10-vaultKey-without-decrypt-usage', file: 'packages/crypto/src/client-derivation.ts',
    from: "['encrypt', 'decrypt', 'unwrapKey']", to: "['encrypt', 'unwrapKey']", cwd: CRYPTO, cmd: CRYPTO_T },
  { id: 'Q11-proofs-zeroed-before-body', file: 'apps/web/src/auth/pmV1.ts',
    from: "    let rewrapped\n", to: "    oldKeys.authProof.fill(0)\n    let rewrapped\n", cwd: WEB, cmd: UNIT },
  { id: 'Q12-wrong-identifier-sent', file: 'apps/web/src/auth/pmV1.ts',
    from: "    const body: ChangePasswordBody = {\n      identifier,", to: "    const body: ChangePasswordBody = {\n      identifier: identifier + 'x',", cwd: WEB, cmd: UNIT },
  { id: 'Q13-success-notice-hidden', file: 'apps/web/src/auth/MasterPasswordForm.tsx',
    from: '{passwordChanged && !error ? (', to: '{false ? (', cwd: WEB, cmd: WEB_ALL },
]

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '')
const results = []
for (const p of probes) {
  const path = join(repo, p.file)
  const original = readFileSync(path, 'utf8')
  const count = original.split(p.from).length - 1
  if (count !== 1) {
    results.push({ id: p.id, applied: false, matches: count })
    console.log(`${p.id}: NOT APPLIED (${count} matches)`)
    continue
  }
  writeFileSync(path, original.replace(p.from, p.to))
  let run
  try {
    run = spawnSync(p.cmd[0], p.cmd.slice(1), { cwd: p.cwd, encoding: 'utf8', timeout: 900_000 })
  } finally {
    writeFileSync(path, original)
  }
  const output = strip(`${run.stdout}\n${run.stderr}`)
  const summary = output.split('\n').filter((l) => /^\s*Tests\s+\d+/.test(l)).pop()?.trim() ?? null
  const failing = [...new Set(output.split('\n').filter((l) => /^\s*(×|FAIL)\s/.test(l)).map((l) => l.trim().slice(0, 200)))].slice(0, 6)
  const timedOut = /timed out/i.test(output)
  results.push({ id: p.id, file: p.file, applied: true, exitCode: run.status, killed: run.status !== 0, summary, timedOutSeen: timedOut, failing })
  console.log(`${p.id}: ${run.status !== 0 ? 'KILLED' : 'SURVIVED'} (exit ${run.status}) ${summary ?? ''}${timedOut ? ' [timeout seen]' : ''}`)
  for (const f of failing) console.log(`    ${f}`)
}
writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
console.log(`killed ${results.filter((r) => r.killed).length}/${results.length}`)
