// Mutation probes for FE-003i (t_c7258993). Each probe rewrites one source
// file, runs the named spec files, records pass/fail, and restores the file.
// Run from apps/web: node <this file> > out.txt
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const PAGE = 'src/pages/VaultPage.optimistic.test.tsx'
const RUNNER = 'src/api/optimisticEdit.test.ts'
const STORE = 'src/stores/resourceSaveStore.test.ts'

const probes = [
  {
    id: 'M1 no rollback on API error',
    file: 'src/api/optimisticEdit.ts',
    edits: [
      [
        "    async (error: unknown) => {\n      useResourceSaveStore.getState().settle(resourceId, token)\n",
        '    async (error: unknown) => {\n',
      ],
    ],
    specs: [RUNNER, PAGE],
  },
  {
    id: 'M2 vault list ignores the optimistic overlay',
    file: 'src/pages/VaultPage.tsx',
    edits: [
      [
        'const r = overlayRow(resource, pending)',
        'const r = resource as typeof resource & { pendingSave?: boolean }',
      ],
    ],
    specs: [PAGE],
  },
  {
    id: 'M3 form waits for the PATCH before leaving (not optimistic)',
    file: 'src/components/ResourceForm.tsx',
    edits: [['void startOptimisticEdit({', 'await startOptimisticEdit({']],
    specs: [PAGE],
  },
  {
    id: 'M4 session clear keeps overlay and notices',
    file: 'src/auth/SessionProvider.tsx',
    edits: [['    useResourceSaveStore.getState().reset()\n', '']],
    specs: [PAGE],
  },
  {
    id: 'M5 store keeps the raw patch (no allow-list)',
    file: 'src/stores/resourceSaveStore.ts',
    edits: [['...sanitizePatch({ ...patch })', '...patch']],
    specs: [STORE],
  },
  {
    id: 'M6 settle ignores the edit token',
    file: 'src/stores/resourceSaveStore.ts',
    edits: [['      if (state.pending[resourceId]?.token !== token) return state\n', '']],
    specs: [STORE, RUNNER],
  },
  {
    id: 'M7 overlay dropped before the refetch on success',
    file: 'src/api/optimisticEdit.ts',
    edits: [
      [
        '      await refetch(queryClient, resourceId)\n      useResourceSaveStore.getState().settle(resourceId, token)\n',
        '      useResourceSaveStore.getState().settle(resourceId, token)\n      await refetch(queryClient, resourceId)\n',
      ],
    ],
    specs: [RUNNER],
  },
  {
    id: 'M8 notice left after a 401 (session ended)',
    file: 'src/api/optimisticEdit.ts',
    edits: [['if (!(error instanceof ApiError && error.isUnauthorized)) {', 'if (true) {']],
    specs: [RUNNER],
  },
]

for (const probe of probes) {
  const original = readFileSync(probe.file, 'utf8')
  let mutated = original
  for (const [from, to] of probe.edits) {
    if (!mutated.includes(from)) {
      console.log(`${probe.id}: EDIT NOT FOUND (${JSON.stringify(from).slice(0, 60)})`)
      process.exitCode = 1
    }
    mutated = mutated.replace(from, to)
  }
  writeFileSync(probe.file, mutated)
  try {
    const run = spawnSync('npx', ['vitest', 'run', ...probe.specs], { encoding: 'utf8' })
    const out = `${run.stdout}\n${run.stderr}`
    const summary = (out.match(/Tests\s+[^\n]+/) ?? ['no summary'])[0]
    const failed = [...out.matchAll(/FAIL\s+(\S+) > ([^\n]+)/g)].map((m) => `   - ${m[1]} > ${m[2]}`)
    console.log(`${probe.id}: exit=${run.status} | ${summary.trim()} -> ${run.status === 0 ? 'SURVIVED' : 'KILLED'}`)
    for (const line of [...new Set(failed)]) console.log(line)
  } finally {
    writeFileSync(probe.file, original)
  }
}
