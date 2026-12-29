#!/usr/bin/env node
// Mutation check for FE-003d (t_79831815): each probe breaks one security
// property of ResourceDetailModal.tsx, runs the modal spec, and expects it to
// FAIL. The source is restored in `finally` after every probe.
//
// Run from the repo root:  node tests/evidence/t_79831815/mutation-check.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const web = join(process.cwd(), 'apps/web')
const file = join(web, 'src/components/ResourceDetailModal.tsx')
const spec = 'src/components/ResourceDetailModal.test.tsx'

const probes = [
  {
    // Negative control requested by QA verdict #1331 / architect: without this
    // guard a lock or close landing mid-decrypt still writes the plaintext to
    // the system clipboard. Both Copy-password race tests must go red.
    id: 'N1 no stillValid(key) before copyText (Copy password race)',
    from: "if (stillValid(key)) await copyText(password, 'Password copied.')",
    to: "await copyText(password, 'Password copied.')",
  },
  {
    id: 'M1 plaintext kept after lock',
    from: '    setRevealed(null)\n    setPending(false)\n  }, [vaultKey])',
    to: '    setPending(false)\n  }, [vaultKey])',
  },
  {
    id: 'M2 late decryption accepted after lock',
    from: '(key: CryptoKey) => openRef.current && keyRef.current === key,',
    to: '(key: CryptoKey) => openRef.current || keyRef.current === key,',
  },
  {
    id: 'M3 secret triple cached by the metadata query',
    from: 'queryFn: async () => toMetadata(await sessionRequest((c) => c.get<ResourceDto>(resourcePath))),',
    to: 'queryFn: async () => (await sessionRequest((c) => c.get<ResourceDto>(resourcePath))) as unknown as ResourceMetadata,',
  },
  {
    id: 'M4 Reveal reuses cached data instead of fetching',
    from: '        dto = await sessionRequest((c) => c.get<ResourceDto>(resourcePath))\n',
    to: '        dto = (metadataRef.current ?? {}) as ResourceDto\n',
    extra: [['  const openRef = useRef(true)\n', '  const openRef = useRef(true)\n  const metadataRef = useRef<unknown>(null)\n']],
  },
  {
    id: 'M5 raw crypto error shown instead of the generic message',
    from: "      } catch {\n        // ADR-010 §7: one generic error, whatever the cause.\n        throw new SecretError('decrypt')",
    to: '      } catch (err) {\n        throw err',
    extra: [
      [
        "SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt']",
        'e instanceof SecretError ? SECRET_MESSAGES[e.kind] : `Error: ${String(e)} (tag check)`',
        2,
      ],
    ],
  },
  {
    id: 'M6 revealed value translatable',
    from: '<dd className="resource-detail__value" translate="no">',
    to: '<dd className="resource-detail__value">',
    extra: [['<code className="resource-detail__secret notranslate" translate="no">', '<code className="resource-detail__secret">']],
  },
  {
    id: 'M7 no focus trap',
    from: "    if (e.key !== 'Tab' || !dialogRef.current) return",
    to: '    if (e.key || !dialogRef.current) return',
  },
]

const original = readFileSync(file, 'utf8')
let failures = 0
for (const p of probes) {
  const edits = [[p.from, p.to], ...(p.extra ?? [])]
  let mutated = original
  for (const [from, to, expected = 1] of edits) {
    const count = mutated.split(from).length - 1
    if (count !== expected) {
      console.log(`${p.id}: ANCHOR MATCHED ${count} TIMES (expected ${expected}) — probe invalid`)
      failures++
      mutated = null
      break
    }
    mutated = mutated.split(from).join(to)
  }
  if (mutated === null) continue
  try {
    writeFileSync(file, mutated)
    const r = spawnSync('npx', ['vitest', 'run', spec], { cwd: web, encoding: 'utf8' })
    const out = `${r.stdout}\n${r.stderr}`
    const failed = r.status !== 0
    const summary = (out.match(/Tests\s+[^\n]+/) ?? ['(no summary)'])[0].trim()
    const names = [...out.matchAll(/ ×\s+(.+?)\s+\d+ms/g)].map((m) => m[1]).slice(0, 5)
    console.log(`${p.id}: ${failed ? 'KILLED' : 'SURVIVED'} — ${summary}`)
    for (const n of names) console.log(`    × ${n}`)
    if (!failed) failures++
  } finally {
    writeFileSync(file, original)
  }
}
console.log(failures === 0 ? 'ALL PROBES KILLED' : `${failures} PROBE(S) NOT KILLED`)
process.exit(failures === 0 ? 0 : 1)
