// Mutation probes for FE-003k (t_8f8fb1fb): each flow of
// tests/integration/web/vault-flows.integration.test.tsx must FAIL when the
// production code it exercises is broken.
//
// Usage (from anywhere): node mutate.cjs <repo root> [probeId...]
// Each probe replaces one string that must occur exactly once in its file,
// runs only the targeted flow (-t), and restores the file in `finally`.
// A probe that makes vitest report no test run is an INVALID probe, not a kill.
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const repo = process.argv[2]
const only = process.argv.slice(3)
const SPEC = 'tests/integration/web/vault-flows.integration.test.tsx'
const CONFIG = 'tests/integration/web/vitest.config.ts'

const P = (id, file, from, to, flow, why) => ({ id, file, from, to, flow, why })
const CRUD = '1\\. resource CRUD'
const FOLDERS = '2\\. folder CRUD'
const DRAG = '3\\. folder drag-drop'
const TAGS = '4\\. tag assign'
const SEARCH = '5\\. search'
const GEN = '6\\. generator'

const probes = [
  // 1. Resource CRUD
  P('C1', 'apps/web/src/api/resources.ts', 'username: orNull(v.username),', 'username: null,', CRUD,
    'create drops the username'),
  P('C2', 'apps/web/src/components/ResourceDetailModal.tsx', 'if (stillValid(key)) setRevealed(password)',
    "if (stillValid(key)) setRevealed('')", CRUD, 'Reveal shows nothing'),
  P('C3', 'apps/web/src/pages/VaultPage.tsx', '    refetch().catch(() => {})\n  }, [refetch])\n\n  const handleClearSearch',
    '  }, [refetch])\n\n  const handleClearSearch', CRUD, 'Refresh does not re-read'),
  P('C4', 'apps/web/src/components/ResourceForm.tsx', 'resource.error.httpStatus === 404)) {',
    'resource.error.httpStatus === 499)) {', CRUD, 'a deleted resource is not reported as not found'),
  // qa's mutant (review of PR #273, B1): the plaintext password rides along in the create POST body.
  // Must fail on the wire-leak assertion, which checks the whole test's traffic, not only the last step.
  P('Q3', 'apps/web/src/api/resources.ts', "client.post<ResourceDto>('/resources', { id, ...metadata, ...secret })",
    "client.post<ResourceDto>('/resources', { id, ...metadata, ...secret, hint: password })", CRUD,
    'the create POST body carries the plaintext password'),
  // 2. Folder CRUD
  P('F1', 'apps/web/src/pages/FoldersPage.tsx', "parentId: parentId === '' ? null : parentId })",
    'parentId: null })', FOLDERS, 'the chosen parent is ignored'),
  P('F2', 'apps/web/src/hooks/useFolders.ts', '    queryClient.invalidateQueries({ queryKey: FOLDERS_QUERY_KEY }),\n', '',
    FOLDERS, 'writes do not re-read the folder list'),
  // 3. Folder drag-drop
  P('D1', 'apps/web/src/components/layout/FolderTree.tsx', 'onMove?.(sourceId, targetId)', 'onMove?.(sourceId, null)',
    DRAG, 'a drop on a folder moves to the root'),
  P('D2', 'apps/web/src/components/layout/FolderTree.tsx', 'if (current === sourceId) return false',
    'if (current === `${sourceId}-never`) return false', DRAG, 'no cycle guard'),
  P('D3', 'apps/web/src/components/layout/FolderTree.tsx', '          handleDrop(null)\n', '', DRAG,
    'a drop on the tree background does nothing'),
  // 4. Tag assign
  P('T1', 'apps/web/src/pages/TagsPage.tsx', 'nameToId.get(n.toLowerCase())', 'nameToId.get(n)', TAGS,
    'assign by name is case-sensitive'),
  P('T2', 'apps/web/src/pages/TagsPage.tsx', 'current.tagIds.filter((t) => t !== tagId)',
    'current.tagIds.filter((t) => t === tagId)', TAGS, 'remove keeps the wrong tag'),
  P('T3', 'apps/web/src/hooks/useTags.ts', '  if (tagId) filters.push(`filter[tag]=${encodeURIComponent(tagId)}`)\n', '',
    TAGS, 'the tag filter is not sent'),
  // 5. Search
  P('S1', 'apps/web/src/hooks/useTags.ts', '  if (search) filters.push(`filter[search]=${encodeURIComponent(search)}`)\n', '',
    SEARCH, 'the search term is not sent'),
  P('S2', 'apps/web/src/pages/VaultPage.tsx', 'const SEARCH_DEBOUNCE_MS = 300', 'const SEARCH_DEBOUNCE_MS = 0', SEARCH,
    'no debounce: one request per keystroke'),
  P('S3', 'apps/web/src/hooks/useTags.ts', '  if (tagId) filters.push(`filter[tag]=${encodeURIComponent(tagId)}`)\n', '',
    SEARCH, 'search is not ANDed with the tag filter'),
  // 6. Generator → create
  P('G1', 'apps/web/src/components/ResourceForm.tsx', '    setPassword(generated)\n    if (generated', '    if (generated',
    GEN, '"Fill form" does not fill the password'),
  P('G2', 'apps/web/src/generator/generator.ts', 'return picked.join(opts.separator)', "return picked.join('-')", GEN,
    'the separator option is ignored'),
  P('G3', 'apps/web/src/generator/generator.ts', 'for (let i = 0; i < opts.length; i++)', 'for (let i = 0; i < 20; i++)',
    GEN, 'the length option is ignored'),
]

const results = []
for (const p of probes) {
  if (only.length && !only.includes(p.id)) continue
  const file = path.join(repo, p.file)
  const orig = fs.readFileSync(file, 'utf8')
  const n = orig.split(p.from).length - 1
  if (n !== 1) {
    results.push(`${p.id} INVALID (from occurs ${n}x in ${p.file})`)
    console.log(results[results.length - 1])
    continue
  }
  fs.writeFileSync(file, orig.replace(p.from, p.to))
  let r
  try {
    r = spawnSync('npx', ['vitest', 'run', '--config', CONFIG, SPEC, '-t', p.flow], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 600000,
    })
  } finally {
    fs.writeFileSync(file, orig)
  }
  const out = (r.stdout || '') + (r.stderr || '')
  const tests = (out.match(/Tests\s+[^\n]*/) || ['?'])[0].trim()
  // The failing assertion: the indented "→ …" line right under the "×" test line
  // (test titles contain "→" too, so a bare "→" match would pick a title).
  const failedLine = ((out.match(/×[^\n]*\n\s+(→ [^\n]*)/) || [])[1] || '').slice(0, 160)
  const verdict = r.status !== 0 && /1 failed/.test(tests) ? 'KILLED' : /no tests/i.test(out) ? 'INVALID' : 'SURVIVED'
  results.push(`${p.id} ${verdict} exit=${r.status} [${tests}] ${p.file} — ${p.why}\n     ${failedLine}`)
  console.log(results[results.length - 1])
}
console.log('\nSUMMARY')
console.log(results.join('\n'))
