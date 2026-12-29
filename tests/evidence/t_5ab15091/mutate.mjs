// Mutation probes for t_5ab15091 (ADR-008 C §10, decision t_09a57d85).
// Each probe applies one or more string replacements to a source file, runs
// the named spec(s), records whether the suite FAILED (mutant killed), then
// restores the file byte for byte.
// N1 is the negative control the card asks for: "counter removed".
// Usage: node mutate.mjs <repoRoot> <outJson>
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const [repo, out] = process.argv.slice(2)
const WEB = join(repo, 'apps/web')

const PAGE = 'apps/web/src/pages/ChangePasswordPage.tsx'
const PMV1 = 'apps/web/src/auth/pmV1.ts'
const SESSION = 'apps/web/src/auth/SessionProvider.tsx'
const FORM = 'apps/web/src/auth/MasterPasswordForm.tsx'

const BOUND = ['npx', 'vitest', 'run', 'src/pages/ChangePasswordPage.bound.test.tsx']
const UNIT = ['npx', 'vitest', 'run', 'src/auth/changePassword.test.ts']
const INTEG = [
  'npx', 'vitest', 'run', '--config', 'tests/integration/web/vitest.config.ts',
  'tests/integration/web/pm-v1-change-password-bound.integration.test.tsx',
]

const probes = [
  {
    id: 'N1-counter-removed (negative control)',
    file: PAGE,
    edits: [[
      "        kind === 'wrong-current-password' &&\n        session.recordChangePasswordFailure() >= MAX_LOCAL_CURRENT_PASSWORD_FAILURES",
      '        false',
    ]],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N1b-counter-removed (integration, real crypto)',
    file: PAGE,
    edits: [[
      "        kind === 'wrong-current-password' &&\n        session.recordChangePasswordFailure() >= MAX_LOCAL_CURRENT_PASSWORD_FAILURES",
      '        false',
    ]],
    cwd: repo, cmd: INTEG,
  },
  {
    id: 'N2-counter-page-local (useRef in the page, not the session)',
    file: PAGE,
    edits: [
      ['  const lock = useLock()\n', '  const lock = useLock()\n  const failuresRef = useRef(0)\n'],
      ['session.recordChangePasswordFailure()', '(failuresRef.current += 1)'],
    ],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N3-bound-off-by-one (> instead of >=)',
    file: PAGE,
    edits: [['session.recordChangePasswordFailure() >= MAX', 'session.recordChangePasswordFailure() > MAX']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N4-token-refresh-resets-count',
    file: SESSION,
    edits: [['      if (vaultKey) changePasswordFailuresRef.current = 0\n', '      changePasswordFailuresRef.current = 0\n']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N5-server-401-counted-locally',
    file: PAGE,
    edits: [[
      "        kind === 'wrong-current-password' &&",
      "        (kind === 'wrong-current-password' || kind === 'invalid-credentials') &&",
    ]],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N6-lock-without-auth-lock (session dropped, no POST /auth/lock)',
    file: PAGE,
    edits: [["await lock({ changePasswordLocked: 'too-many-attempts' })", 'await session.endAfterPasswordChange()']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N7-lost-reply-reported-as-network',
    file: PMV1,
    edits: [[
      "    } catch {\n      throw new AuthError('outcome-unknown')\n    }",
      "    } catch {\n      throw new AuthError('network')\n    }",
    ]],
    cwd: WEB, cmd: UNIT,
  },
  {
    id: 'N7b-lost-reply-reported-as-network (page)',
    file: PMV1,
    edits: [[
      "    } catch {\n      throw new AuthError('outcome-unknown')\n    }",
      "    } catch {\n      throw new AuthError('network')\n    }",
    ]],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N8-every-non-2xx-definitive (5xx not unknown)',
    file: PMV1,
    edits: [['      if (DEFINITIVE_CHANGE_REFUSALS.has(res.status)) throw errorForStatus(res.status)\n', '      throw errorForStatus(res.status)\n']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N9-423-not-definitive',
    file: PMV1,
    edits: [['new Set([400, 401, 423, 429])', 'new Set([400, 401, 429])']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N10-malformed-2xx-is-protocol',
    file: PMV1,
    edits: [[
      "      throw new AuthError('outcome-unknown', res.status)\n    }\n  } finally {",
      "      throw new AuthError('protocol', res.status)\n    }\n  } finally {",
    ]],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N11-unknown-outcome-not-locked',
    file: PAGE,
    edits: [["        await lock({ changePasswordLocked: 'outcome-unknown' })\n        return\n", '']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N12-unknown-guidance-hidden-after-refused-unlock',
    file: FORM,
    edits: [['lockNotice && (!error || lockNotice === AUTH_MESSAGES.changePasswordUnknown)', 'lockNotice && !error']],
    cwd: WEB, cmd: BOUND,
  },
  {
    id: 'N13-clear-and-unlock-do-not-reset (both resets removed)',
    file: SESSION,
    edits: [
      ['      if (vaultKey) changePasswordFailuresRef.current = 0\n', ''],
      ['    refreshTokenRef.current = null\n    changePasswordFailuresRef.current = 0\n', '    refreshTokenRef.current = null\n'],
    ],
    cwd: WEB, cmd: BOUND,
  },
]

const results = []
for (const p of probes) {
  const path = join(repo, p.file)
  const original = readFileSync(path, 'utf8')
  let mutated = original
  const missing = p.edits.filter(([from]) => !mutated.includes(from))
  if (missing.length) {
    results.push({ id: p.id, file: p.file, applied: false, killed: null })
    console.log(`${p.id}: NOT APPLIED (pattern missing)`)
    continue
  }
  for (const [from, to] of p.edits) mutated = mutated.replace(from, to)
  writeFileSync(path, mutated)
  let run
  try {
    run = spawnSync(p.cmd[0], p.cmd.slice(1), { cwd: p.cwd, encoding: 'utf8', timeout: 600_000 })
  } finally {
    writeFileSync(path, original)
  }
  const output = `${run.stdout}\n${run.stderr}`
  const failedLine = output.split('\n').filter((l) => /Tests\s+\d+ failed/.test(l)).pop()?.trim() ?? null
  const failedTests = output
    .split('\n')
    .filter((l) => /^\s+(×|FAIL)\s/.test(l))
    .map((l) => l.trim())
    .slice(0, 6)
  const killed = run.status !== 0
  results.push({
    id: p.id,
    file: p.file,
    applied: true,
    exitCode: run.status,
    timedOut: run.error?.code === 'ETIMEDOUT',
    killed,
    summary: failedLine,
    failedTests,
    spec: p.cmd.filter((a) => a.includes('test.')).join(' '),
  })
  console.log(`${p.id}: ${killed ? 'KILLED' : 'SURVIVED'} (exit ${run.status}) ${failedLine ?? ''}`)
}
writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
const killedCount = results.filter((r) => r.killed).length
console.log(`killed ${killedCount}/${results.length}`)
