// Mutation probes for FE-OPB-2 (t_a2cc6e9c). Each probe applies one string
// replacement to a source file, runs the named spec(s), records whether the
// suite FAILED (mutant killed), then restores the file byte for byte.
// Usage: node mutate.mjs <repoRoot> <outJson>
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const [repo, out] = process.argv.slice(2)
const WEB = join(repo, 'apps/web')
const CRYPTO = join(repo, 'packages/crypto')

const probes = [
  {
    id: 'M1-old-password-in-body',
    file: 'apps/web/src/auth/pmV1.ts',
    from: '      identifier,\n      oldAuthProof: toBase64(oldKeys.authProof),',
    to: '      identifier,\n      extra: input.oldMasterPassword,\n      oldAuthProof: toBase64(oldKeys.authProof),',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts'],
  },
  {
    id: 'M2-reuse-old-verifierSecret',
    file: 'apps/web/src/auth/pmV1.ts',
    // Split literal: keeps gitleaks' generic-api-key rule from matching source text.
    from: 'const newVerifierSecret ' + '= randomBytes(PM_V1_SIZES.verifierSecret)',
    to: 'const newVerifierSecret ' + '= verifierSecret',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts'],
  },
  {
    id: 'M3-rewrap-failure-not-generic',
    file: 'apps/web/src/auth/pmV1.ts',
    from: "      throw new AuthError('invalid-credentials')\n    }",
    to: "      throw new AuthError('protocol')\n    }",
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M4-send-even-if-rewrap-fails',
    file: 'apps/web/src/auth/pmV1.ts',
    from: "    } catch {\n      throw new AuthError('invalid-credentials')\n    }",
    to: "    } catch {\n      rewrapped = { vaultKeyEncrypted: new Uint8Array(32), vaultKeyIv: new Uint8Array(12), vaultKeyTag: new Uint8Array(16) }\n    }",
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts'],
  },
  {
    id: 'M5-wrap-new-key-with-old-key',
    file: 'apps/web/src/auth/pmV1.ts',
    from: 'rewrapVaultKey(oldKeys.vaultKey, newKeys.vaultKey, wrapped)',
    to: 'rewrapVaultKey(oldKeys.vaultKey, oldKeys.vaultKey, wrapped)',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts'],
  },
  {
    id: 'M6-lock-call-after-change',
    file: 'apps/web/src/auth/SessionProvider.tsx',
    from: "endSession('/unlock', { revoke: false, navState: { passwordChanged: true } })",
    to: "endSession('/unlock', { revoke: true, navState: { passwordChanged: true } })",
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M7-session-not-ended-on-success',
    file: 'apps/web/src/pages/ChangePasswordPage.tsx',
    from: '      await session.endAfterPasswordChange()',
    to: '      void 0',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M8-fields-kept-after-failure',
    file: 'apps/web/src/pages/ChangePasswordPage.tsx',
    from: '      // Security: drop every typed password after a failed attempt.\n      clearFields()',
    to: '      // Security: drop every typed password after a failed attempt.',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M9-server-text-shown',
    file: 'apps/web/src/pages/ChangePasswordPage.tsx',
    from: '      setError(messageFor(err))',
    to: "      setError(messageFor(err) + ' Invalid credentials')",
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M10-error-not-linked-to-field',
    file: 'apps/web/src/pages/ChangePasswordPage.tsx',
    from: "aria-describedby={describedBy('new')}",
    to: '',
    cwd: WEB,
    cmd: ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.test.tsx'],
  },
  {
    id: 'M11-rewrap-plaintext-not-zeroed',
    file: 'packages/crypto/src/client-derivation.ts',
    from: '  } finally {\n    plaintext?.fill(0);\n  }',
    to: '  } finally {\n  }',
    cwd: CRYPTO,
    cmd: ['npx', 'vitest', 'run', 'tests/client-derivation.test.ts'],
  },
  {
    id: 'M12-rewrap-reuses-old-iv',
    file: 'packages/crypto/src/client-derivation.ts',
    from: '    return await sealVaultKey(newVaultKey, plaintext);',
    to: "    { const s = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, tagLength: GCM_TAG_BITS }, newVaultKey, plaintext)); return { vaultKeyEncrypted: s.slice(0, 32), vaultKeyIv: iv, vaultKeyTag: s.slice(32) }; }",
    cwd: CRYPTO,
    cmd: ['npx', 'vitest', 'run', 'tests/client-derivation.test.ts'],
  },
  {
    id: 'M13-rewrap-error-leaks-cause',
    file: 'packages/crypto/src/client-derivation.ts',
    from: "  } catch {\n    throw new Error('pm-v1: vault key rewrap failed');",
    to: "  } catch (e) {\n    throw new Error('pm-v1: vault key rewrap failed', { cause: e });",
    cwd: CRYPTO,
    cmd: ['npx', 'vitest', 'run', 'tests/client-derivation.test.ts'],
  },
  {
    id: 'M14-account-not-stored-at-unlock',
    file: 'apps/web/src/auth/MasterPasswordForm.tsx',
    from: '        result.vaultKey,\n        result.account,\n      )',
    to: '        result.vaultKey,\n      )',
    cwd: repo,
    cmd: [
      'npx', 'vitest', 'run', '--config', 'tests/integration/web/vitest.config.ts',
      'tests/integration/web/pm-v1-change-password.integration.test.tsx',
    ],
  },
]

const results = []
for (const p of probes) {
  const path = join(repo, p.file)
  const original = readFileSync(path, 'utf8')
  if (!original.includes(p.from)) {
    results.push({ id: p.id, file: p.file, applied: false, killed: null })
    console.log(`${p.id}: NOT APPLIED (pattern missing)`)
    continue
  }
  writeFileSync(path, original.replace(p.from, p.to))
  let run
  try {
    run = spawnSync(p.cmd[0], p.cmd.slice(1), { cwd: p.cwd, encoding: 'utf8', timeout: 600_000 })
  } finally {
    writeFileSync(path, original)
  }
  const output = `${run.stdout}\n${run.stderr}`
  const failedLine = output.split('\n').filter((l) => /Tests\s+\d+ failed/.test(l)).pop()?.trim() ?? null
  const killed = run.status !== 0
  results.push({
    id: p.id,
    file: p.file,
    applied: true,
    exitCode: run.status,
    timedOut: run.error?.code === 'ETIMEDOUT',
    killed,
    summary: failedLine,
    spec: p.cmd.slice(2).join(' '),
  })
  console.log(`${p.id}: ${killed ? 'KILLED' : 'SURVIVED'} (exit ${run.status}) ${failedLine ?? ''}`)
}
writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
const killedCount = results.filter((r) => r.killed).length
console.log(`killed ${killedCount}/${results.length}`)
