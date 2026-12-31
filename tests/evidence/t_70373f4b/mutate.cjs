// Mutation probes for FE-003j (t_70373f4b): each new test must FAIL on its mutant.
// Usage: node mutate70.cjs <apps/web dir> [probeId...]
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const web = process.argv[2]
const only = process.argv.slice(3)

const P = (id, file, from, to, test, filter) => ({ id, file, from, to, test, filter })
const probes = [
  // Decryption logic
  P(
    'D1',
    'src/api/resources.ts',
    "if (!vaultKey) throw new Error('vault key required')",
    'if (false as boolean) throw new Error()',
    'src/api/resources.test.ts',
    'without a vault key fails before',
  ),
  P(
    'D2',
    'src/api/resources.ts',
    'decryptResourceSecret(vaultKey, id, {',
    'decryptResourceSecret(vaultKey, stored.id, {',
    'src/api/resources.test.ts',
    'not the id in the GET reply',
  ),
  P(
    'D3',
    'src/api/resources.ts',
    'Object.assign(body, await seal(vaultKey, id,',
    'Object.assign(body, await seal(vaultKey, stored.id,',
    'src/api/resources.test.ts',
    'not the id in the GET reply',
  ),
  P(
    'D4',
    'src/components/ResourceDetailModal.tsx',
    'decryptResourceSecret(key, resourceId, {',
    'decryptResourceSecret(key, dto.id, {',
    'src/components/ResourceDetailModal.test.tsx',
    'not the id in the reply',
  ),
  P(
    'D5',
    'src/components/ResourceDetailModal.tsx',
    "if (!key) return\n    setError(null)\n    setNotice('')\n    setPending(true)\n    try {\n      const password = await decryptNow(key)\n      if (stillValid(key)) setRevealed(password)",
    "if (!key) return\n    setNotice('')\n    setPending(true)\n    try {\n      const password = await decryptNow(key)\n      if (stillValid(key)) setRevealed(password)",
    'src/components/ResourceDetailModal.test.tsx',
    'successful retry after a decryption error',
  ),
  P(
    'D6',
    'src/components/ResourceDetailModal.tsx',
    "        // ADR-010 §7: one generic error, whatever the cause.\n        throw new SecretError('decrypt')",
    "        // ADR-010 §7: one generic error, whatever the cause.\n        throw new SecretError('load')",
    'src/components/ResourceDetailModal.test.tsx',
    'FE-003j',
  ),
  // Optimistic-update rollback
  P(
    'O1',
    'src/api/optimisticEdit.ts',
    "      // Ended during the refetch: reset() already dropped the overlay.\n      if (!stillValid()) return 'discarded' as const\n",
    '',
    'src/api/optimisticEdit.test.ts',
    'post-save refetch',
  ),
  P(
    'O2',
    'src/api/optimisticEdit.ts',
    "  try {\n    await Promise.all([\n      queryClient.invalidateQueries({ queryKey: ['resources'] }),\n      queryClient.invalidateQueries({ queryKey: ['resource-metadata', resourceId] }),\n    ])\n  } catch {\n    // A failed refetch is shown by the screens' own error states.\n  }",
    "  await Promise.all([\n    queryClient.invalidateQueries({ queryKey: ['resources'] }),\n    queryClient.invalidateQueries({ queryKey: ['resource-metadata', resourceId] }),\n  ])",
    'src/api/optimisticEdit.test.ts',
    'rejected PATCH \\+ rejected refetch',
  ),
  P(
    'O3',
    'src/api/optimisticEdit.ts',
    "  try {\n    await Promise.all([\n      queryClient.invalidateQueries({ queryKey: ['resources'] }),\n      queryClient.invalidateQueries({ queryKey: ['resource-metadata', resourceId] }),\n    ])\n  } catch {\n    // A failed refetch is shown by the screens' own error states.\n  }",
    "  await Promise.all([\n    queryClient.invalidateQueries({ queryKey: ['resources'] }),\n    queryClient.invalidateQueries({ queryKey: ['resource-metadata', resourceId] }),\n  ])",
    'src/api/optimisticEdit.test.ts',
    'saved PATCH \\+ rejected refetch',
  ),
  P(
    'O4',
    'src/api/optimisticEdit.ts',
    "      if (!stillValid()) return 'discarded' as const\n      useResourceSaveStore.getState().settle(resourceId, ticket)\n      // 401",
    "      if (!stillValid()) return 'discarded' as const\n      // 401",
    'src/api/optimisticEdit.test.ts',
    'shows the server row again',
  ),
  // Generator entropy
  P(
    'G1',
    'src/generator/generator.ts',
    'return CLASS_ORDER.filter((c) => classes.includes(c))',
    'return classes.filter(() => true)',
    'src/generator/generator.test.ts',
    'adds no entropy',
  ),
  P(
    'G2',
    'src/generator/generator.ts',
    'if (v < limit) return v % n',
    'if (v < limit) return v % Math.max(1, n - 1)',
    'src/generator/generator.test.ts',
    'measured per-character entropy',
  ),
  P(
    'G3',
    'src/generator/generator.ts',
    'if (Object.keys(validateOptions(opts)).length > 0) return 0',
    'if (lengthError(opts.length) || Object.keys(validateOptions(opts)).length > 0) return 0',
    'src/generator/generator.test.ts',
    'ignores the separator and the password-only',
  ),
  P(
    'G4',
    'src/generator/generator.ts',
    "  if (bits < 75) return 'Fair'",
    "  if (bits < 74.99) return 'Fair'",
    'src/generator/generator.test.ts',
    'flip exactly',
  ),
  P(
    'G5',
    'src/generator/generator.ts',
    "symbols: { label: 'Symbols (!@#…)', chars: '!\"#$%&\\'()*+,-./:;<=>?@[\\\\]^_`{|}~' }",
    "symbols: { label: 'Symbols (!@#…)', chars: '!\"#$%&\\'()*+,-./:;<=>?@[\\\\]^_`{|}' }",
    'src/generator/generator.test.ts',
    '94 printable',
  ),
  // List filtering
  P(
    'F1',
    'src/hooks/useTags.ts',
    'filter[search]=${encodeURIComponent(search)}',
    'filter[search]=${encodeURI(search)}',
    'src/pages/VaultPage.tagFilter.test.tsx',
    'encodes a search term',
  ),
  P(
    'F2',
    'src/hooks/useTags.ts',
    'filter[search]=${encodeURIComponent(search)}',
    'filter[search]=${encodeURI(search)}',
    'src/pages/VaultPage.test.tsx',
    'encodes query characters',
  ),
  P(
    'F3',
    'src/pages/VaultPage.tsx',
    'const trimmedSearch = debouncedSearch.trim()',
    'const trimmedSearch = debouncedSearch',
    'src/pages/VaultPage.test.tsx',
    'whitespace-only term',
  ),
  P(
    'F4',
    'src/pages/VaultPage.tsx',
    'const trimmedSearch = debouncedSearch.trim()',
    'const trimmedSearch = debouncedSearch.trimStart()',
    'src/pages/VaultPage.test.tsx',
    'trims the term',
  ),
  P(
    'F5',
    'src/pages/VaultPage.tsx',
    'overlaid.some((r) => (r.tagIds?.length ?? 0) > 0)',
    'overlaid.some((r) => r.tagIds !== undefined)',
    'src/pages/VaultPage.test.tsx',
    'tagIds is null',
  ),
  P(
    'F6',
    'src/hooks/useTags.ts',
    'UUID_V4_CANONICAL.test(value)',
    'UUID_V4_CANONICAL.test(value.trim())',
    'src/pages/VaultPage.tagFilter.test.tsx',
    'surrounding spaces',
  ),
  P(
    'F7',
    'src/pages/TagsPage.tsx',
    'nameToId.get(n.toLowerCase())',
    'nameToId.get(n)',
    'src/pages/TagsPage.test.tsx',
    'case-insensitively',
  ),
  // Form validation
  P(
    'V1',
    'src/components/ResourceForm.tsx',
    "if (nameError && e.target.value.trim() !== '') setNameError(false)",
    'if (nameError) setNameError(false)',
    'src/components/ResourceForm.test.tsx',
    'only spaces are typed',
  ),
  P(
    'V2',
    'src/components/ResourceForm.tsx',
    "if (nameError && e.target.value.trim() !== '') setNameError(false)",
    '',
    'src/components/ResourceForm.test.tsx',
    'only spaces are typed',
  ),
  P(
    'V3',
    'src/pages/FoldersPage.tsx',
    'if (trimmed === renaming.original) {',
    'if (renaming.value === renaming.original) {',
    'src/pages/FoldersPage.test.tsx',
    'unchanged name',
  ),
  P(
    'V4',
    'src/pages/FoldersPage.tsx',
    'await rename.mutateAsync({ id: renaming.id, name: trimmed })',
    'await rename.mutateAsync({ id: renaming.id, name: renaming.value })',
    'src/pages/FoldersPage.test.tsx',
    'padded new name',
  ),
  P(
    'V5',
    'src/pages/FoldersPage.tsx',
    'setRenaming({ ...renaming, error: folderErrorMessage(error, FOLDER_MESSAGES.renameFailed) })',
    'setRenaming(null)',
    'src/pages/FoldersPage.test.tsx',
    'refused rename keeps',
  ),
  P(
    'V6',
    'src/pages/TagsPage.tsx',
    '      if (ids.length === 0) return\n',
    '',
    'src/pages/TagsPage.test.tsx',
    'only unknown names',
  ),
  // V7 (drop `if (!raw) return`) is an EQUIVALENT mutant: blank input yields no
  // names, so the `ids.length === 0` guard returns anyway. Kept out of the run.
]

const results = []
for (const p of probes) {
  if (only.length && !only.includes(p.id)) continue
  const file = path.join(web, p.file)
  const orig = fs.readFileSync(file, 'utf8')
  const n = orig.split(p.from).length - 1
  if (n !== 1) {
    results.push(`${p.id} INVALID (from occurs ${n}x in ${p.file})`)
    continue
  }
  fs.writeFileSync(file, orig.replace(p.from, p.to))
  let r
  try {
    r = spawnSync('npx', ['vitest', 'run', p.test, '-t', p.filter], {
      cwd: web,
      encoding: 'utf8',
      timeout: 300000,
    })
  } finally {
    fs.writeFileSync(file, orig)
  }
  const out = (r.stdout || '') + (r.stderr || '')
  const tests = (out.match(/Tests\s+[^\n]*/) || ['?'])[0].trim()
  const killed = r.status !== 0 && /failed/.test(tests)
  results.push(
    `${p.id} ${killed ? 'KILLED' : 'SURVIVED'} exit=${r.status} [${tests}] ${p.file} :: ${p.filter}`,
  )
  console.log(results[results.length - 1])
}
console.log('\nSUMMARY')
console.log(results.join('\n'))
