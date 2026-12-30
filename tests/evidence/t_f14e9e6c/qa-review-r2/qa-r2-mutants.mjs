// QA r2 mutation + probe harness for t_f14e9e6c (PR #216 head 46f4e46).
// Run from repo root: node <this> <outdir>
import { readFileSync, writeFileSync, copyFileSync, unlinkSync, existsSync } from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'

const out = process.argv[2]
const file = 'apps/web/src/pages/TagsPage.tsx'
const testFile = 'apps/web/src/pages/TagsPage.test.tsx'
const probeFile = 'apps/web/src/pages/QaProbeR2.test.tsx'
const original = readFileSync(file, 'utf8')
const probeTail = readFileSync(new URL('./qa-probe-r2-tail.tsx', import.meta.url), 'utf8')

function rep(s, a, b) {
  const n = s.split(a).length - 1
  if (n !== 1) throw new Error(`SED DID NOT APPLY (${n} matches): ${a.slice(0, 60)}`)
  return s.replace(a, b)
}
const W = 'queryClient.setQueriesData<ResourceTagRow[]>('
const A = "await queryClient.invalidateQueries({ queryKey: ['resources'] })"
const mutants = {
  'Q1 no cache write': (s) => rep(s, W, '((..._i: unknown[]) => undefined)('),
  'Q2 refetch not awaited': (s) => rep(s, A, A.replace('await', 'void')),
  'Q3 Q1+Q2 (b61b7f1 behaviour)': (s) => mutants['Q2 refetch not awaited'](mutants['Q1 no cache write'](s)),
  'Q4 cache write hits the other rows': (s) => rep(s, 'r.id === resourceId ?', 'r.id !== resourceId ?'),
  'Q5 no refetch after an error': (s) =>
    rep(rep(s, 'onSettled: async () => {', 'onSettled: async (_d: unknown, _e: unknown) => {'), A, `if (!_e) ${A}`),
  'Q6 remove (x) not locked': (s) =>
    rep(s, 'disabled={resourceTagsMutation.isPending}\n                                aria-label', 'disabled={false}\n                                aria-label'),
  'Q7 input not locked': (s) => rep(s, 'disabled={resourceTagsMutation.isPending || patchingResourceId !== null}', 'disabled={false}'),
  'Q8 Assign button not locked': (s) =>
    rep(s, 'resourceTagsMutation.isPending ||\n                            patchingResourceId !== null ||\n                            !resourceTagInput', '!resourceTagInput'),
  'Q9 Q7+Q8 input and Assign not locked': (s) => mutants['Q8 Assign button not locked'](mutants['Q7 input not locked'](s)),
  'Q10 assign callback without resources dep': (s) =>
    rep(s, '[resourceTagInput, tags, resources, resourceTagsMutation]', '[resourceTagInput, tags, resourceTagsMutation]'),
  'Q11 remove callback without resources dep': (s) =>
    rep(s, '[resources, resourceTagsMutation],\n  )\n\n  if (isLoading)', '[resourceTagsMutation],\n  )\n\n  if (isLoading)'),
  'Q12 cache write keeps old tagIds': (s) => rep(s, 'tagIds: [...tagIds] }', 'tagIds: r.tagIds }'),
}

function vitest(target, extraEnv = {}) {
  const r = spawnSync('pnpm', ['exec', 'vitest', 'run', target], {
    cwd: 'apps/web',
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  })
  const txt = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '')
  const lines = txt.split('\n')
  const summary = (lines.find((l) => /^\s*Tests\s/.test(l)) ?? '(no summary)').trim()
  const failed = lines.filter((l) => /^\s*×/.test(l) || / × /.test(l)).map((l) => l.trim())
  const timeouts = lines.filter((l) => /timed out/i.test(l)).length
  return { status: r.status, summary, failed, timeouts, txt }
}
const log = (s) => {
  console.log(s)
  writeFileSync(`${out}/qa-r2-mutants.txt`, s + '\n', { flag: 'a' })
}

try {
  // control
  let r = vitest('src/pages/TagsPage.test.tsx')
  writeFileSync(`${out}/qa-r2-unit-tagspage.txt`, r.txt)
  log(`CONTROL (PR code): exit ${r.status} — ${r.summary}`)
  for (const [name, apply] of Object.entries(process.argv[3] === 'probes' ? {} : mutants)) {
    writeFileSync(file, apply(original))
    r = vitest('src/pages/TagsPage.test.tsx')
    log(`${name}: ${r.status === 0 ? 'SURVIVED' : 'KILLED'} — ${r.summary} (timeouts: ${r.timeouts})`)
    for (const l of r.failed) log(`    ${l}`)
    writeFileSync(file, original)
  }
  // probes: PR code, b61b7f1 code, Q5
  writeFileSync(probeFile, readFileSync(testFile, 'utf8') + probeTail)
  const variants = {
    'PR 46f4e46': original,
    'b61b7f1': execFileSync('git', ['show', `b61b7f1463087d2ec12cd5bfe6cf24acf8c97142:${file}`], { encoding: 'utf8' }),
    'Q5 no refetch after an error': mutants['Q5 no refetch after an error'](original),
  }
  for (const [name, src] of Object.entries(variants)) {
    writeFileSync(file, src)
    const pout = `${out}/qa-r2-probe-${name.split(' ')[0]}.txt`
    if (existsSync(pout)) unlinkSync(pout)
    writeFileSync(pout, '')
    r = vitest('src/pages/QaProbeR2.test.tsx', { QA_PROBE_OUT: pout })
    log(`PROBE on ${name}: exit ${r.status} — ${r.summary}`)
    log(readFileSync(pout, 'utf8').trimEnd().replace(/^/gm, '    '))
    writeFileSync(file, original)
  }
} finally {
  writeFileSync(file, original)
  if (existsSync(probeFile)) unlinkSync(probeFile)
}
