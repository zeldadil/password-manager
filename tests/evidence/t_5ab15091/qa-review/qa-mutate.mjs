// QA independent mutation probes for t_5ab15091 / PR #194 (reviewer: qa).
// Mutants chosen to cover branches the implementer's mutate.mjs did NOT probe.
// Each mutant: exactly-one-match replacement, run the 3 change-password specs, restore byte-exact.
// Usage: node qa-mutate.mjs <repoRoot> <outJson>
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const [repo, out] = process.argv.slice(2)
const WEB = join(repo, 'apps/web')
const PAGE = 'apps/web/src/pages/ChangePasswordPage.tsx'
const PMV1 = 'apps/web/src/auth/pmV1.ts'
const SESSION = 'apps/web/src/auth/SessionProvider.tsx'
const LOCK = 'apps/web/src/auth/useLock.ts'
const SPECS = ['npx', 'vitest', 'run',
  'src/pages/ChangePasswordPage.bound.test.tsx',
  'src/pages/ChangePasswordPage.test.tsx',
  'src/auth/changePassword.test.ts']

const probes = [
  { id: 'Q1 not-JSON 2xx (readJson catch) -> protocol', file: PMV1, edits: [[
    "      json = await readJson(res)\n    } catch {\n      throw new AuthError('outcome-unknown', res.status)",
    "      json = await readJson(res)\n    } catch {\n      throw new AuthError('protocol', res.status)"]], expect: 'kill' },
  { id: 'Q2 400 not definitive', file: PMV1, edits: [['new Set([400, 401, 423, 429])', 'new Set([401, 423, 429])']], expect: 'kill' },
  { id: 'Q3 401 not definitive', file: PMV1, edits: [['new Set([400, 401, 423, 429])', 'new Set([400, 423, 429])']], expect: 'kill' },
  { id: 'Q4 429 not definitive', file: PMV1, edits: [['new Set([400, 401, 423, 429])', 'new Set([400, 401, 423])']], expect: 'kill' },
  { id: 'Q5 every 4xx definitive (404 -> failed)', file: PMV1, edits: [[
    'if (DEFINITIVE_CHANGE_REFUSALS.has(res.status)) throw',
    'if (DEFINITIVE_CHANGE_REFUSALS.has(res.status) || res.status < 500) throw']], expect: 'kill' },
  { id: 'Q6 bound = 2', file: PAGE, edits: [['MAX_LOCAL_CURRENT_PASSWORD_FAILURES = 3', 'MAX_LOCAL_CURRENT_PASSWORD_FAILURES = 2']], expect: 'kill' },
  { id: 'Q7 pre-fix: local rewrap failure -> invalid-credentials', file: PMV1, edits: [[
    "throw new AuthError('wrong-current-password')", "throw new AuthError('invalid-credentials')"]], expect: 'kill' },
  { id: 'Q8 useLock drops navState (token branch)', file: LOCK, edits: [[
    "await navigate('/unlock', { replace: true, state: navState })", "await navigate('/unlock', { replace: true })"]], expect: 'kill' },
  { id: 'Q9 unknown outcome locks with too-many-attempts notice', file: PAGE, edits: [[
    "await lock({ changePasswordLocked: 'outcome-unknown' })", "await lock({ changePasswordLocked: 'too-many-attempts' })"]], expect: 'kill' },
  { id: 'Q10 messageFor: wrong-current-password case dropped', file: PAGE, edits: [[
    "    case 'wrong-current-password':\n", '']], expect: 'kill' },
  { id: 'Q11 provider counter never stored (returns cur+1)', file: SESSION, edits: [[
    '    changePasswordFailuresRef.current += 1\n    return changePasswordFailuresRef.current',
    '    return changePasswordFailuresRef.current + 1']], expect: 'kill' },
  { id: 'Q12 pre-send network error treated as unknown + lock', file: PAGE, edits: [[
    "if (kind === 'outcome-unknown') {", "if (kind === 'outcome-unknown' || kind === 'network') {"]], expect: 'kill' },
  { id: 'Q13 counter also counts pre-send network errors', file: PAGE, edits: [[
    "        kind === 'wrong-current-password' &&\n",
    "        (kind === 'wrong-current-password' || kind === 'network') &&\n"]], expect: 'survive-ok (decision: not required by AC)' },
  // Equivalence claims of the implementer (README "Not probed alone"): expected to survive.
  { id: 'E1 only explicit reset on success removed', file: PAGE, edits: [['      session.resetChangePasswordFailures()\n', '']], expect: 'survive (claimed equivalent)' },
  { id: 'E2 only clear() reset removed', file: SESSION, edits: [[
    '    refreshTokenRef.current = null\n    changePasswordFailuresRef.current = 0\n', '    refreshTokenRef.current = null\n']], expect: 'survive (claimed equivalent)' },
  { id: 'E3 only unlock (login with vaultKey) reset removed', file: SESSION, edits: [[
    '      if (vaultKey) changePasswordFailuresRef.current = 0\n', '']], expect: 'survive (claimed equivalent)' },
  { id: 'E4 success-reset AND clear() reset removed (login reset kept)', files: true, multi: [
    [PAGE, '      session.resetChangePasswordFailures()\n', ''],
    [SESSION, '    refreshTokenRef.current = null\n    changePasswordFailuresRef.current = 0\n', '    refreshTokenRef.current = null\n']], expect: 'survive (login reset alone covers)' },
  { id: 'E5 success-reset AND unlock reset removed (clear reset kept)', multi: [
    [PAGE, '      session.resetChangePasswordFailures()\n', ''],
    [SESSION, '      if (vaultKey) changePasswordFailuresRef.current = 0\n', '']], expect: 'survive (clear reset alone covers)' },
  { id: 'E6 all three resets removed', multi: [
    [PAGE, '      session.resetChangePasswordFailures()\n', ''],
    [SESSION, '      if (vaultKey) changePasswordFailuresRef.current = 0\n', ''],
    [SESSION, '    refreshTokenRef.current = null\n    changePasswordFailuresRef.current = 0\n', '    refreshTokenRef.current = null\n']], expect: 'kill' },
]

function count(hay, needle) { return hay.split(needle).length - 1 }

const results = []
for (const p of probes) {
  const edits = p.multi ?? p.edits.map(([f, t]) => [p.file, f, t])
  const files = [...new Set(edits.map((e) => e[0]))]
  const originals = Object.fromEntries(files.map((f) => [f, readFileSync(join(repo, f), 'utf8')]))
  const work = { ...originals }
  let ok = true
  for (const [f, from, to] of edits) {
    if (count(work[f], from) !== 1) { ok = false; break }
    work[f] = work[f].replace(from, to)
  }
  if (!ok) { results.push({ id: p.id, applied: false }); console.log(`${p.id}: NOT APPLIED`); continue }
  for (const f of files) writeFileSync(join(repo, f), work[f])
  let run
  try { run = spawnSync(SPECS[0], SPECS.slice(1), { cwd: WEB, encoding: 'utf8', timeout: 600_000 }) }
  finally { for (const f of files) writeFileSync(join(repo, f), originals[f]) }
  const o = `${run.stdout}\n${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, '')
  const summary = o.split('\n').filter((l) => /^\s*Tests\s+/.test(l)).pop()?.trim() ?? null
  const failed = o.split('\n').filter((l) => /^\s*(×|FAIL)\s/.test(l)).map((l) => l.trim()).slice(0, 8)
  const timedOutTests = (o.match(/timed out/g) || []).length
  const killed = run.status !== 0
  results.push({ id: p.id, applied: true, exit: run.status, killed, expect: p.expect, summary, timedOutTests, failed })
  console.log(`${p.id}: ${killed ? 'KILLED' : 'SURVIVED'} (exit ${run.status}) ${summary ?? ''} [expect ${p.expect}] timeouts=${timedOutTests}`)
}
writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
