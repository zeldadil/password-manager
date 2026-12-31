#!/usr/bin/env node
/**
 * FE-003l (t_a79d6edc) — mutation check for the a11y lane.
 *
 * Each probe plants one accessibility defect in the app source, runs the a11y
 * spec that is supposed to catch it, and restores the file in `finally`. A probe
 * passes when the spec FAILS on the mutant (and the anchor text was found
 * exactly once, so the mutant is the intended one). The control run (no
 * mutation) must pass.
 *
 * Run from the repo root:  node tests/evidence/t_a79d6edc/mutation-check.mjs
 * Output: tests/evidence/t_a79d6edc/mutations.txt (overwritten).
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const web = join(root, 'apps', 'web')

const KB = 'src/a11y/keyboard.a11y.test.tsx'
const LB = 'src/a11y/labels.a11y.test.tsx'
const CT = 'src/a11y/contrast.a11y.test.ts'

const PROBES = [
  {
    id: 'M1',
    what: 'folder name dialog: focus trap removed',
    file: 'src/components/layout/FolderNameDialog.tsx',
    from: '      onKeyDown={handleTrapKeyDown}\n',
    to: '',
    spec: KB,
    test: 'rename folder',
  },
  {
    id: 'M2',
    what: 'resource detail modal: focus trap removed',
    file: 'src/components/ResourceDetailModal.tsx',
    from: '        onKeyDown={handleTrapKeyDown}\n',
    to: '',
    spec: KB,
    test: 'resource detail: focus on open',
  },
  {
    id: 'M3',
    what: 'folder name dialog: opener focus not restored (and tree restore off)',
    file: 'src/components/layout/FolderTree.tsx',
    from: '    if (returnFocusId === null || contextMenu || createDialog || renameDialog) return',
    to: '    if (returnFocusId !== "__never__") return',
    spec: KB,
    test: 'Escape restores the folder',
  },
  {
    id: 'M4',
    what: 'folder tree: no roving tab stop (every treeitem tabIndex -1)',
    file: 'src/components/layout/FolderTree.tsx',
    from: 'tabIndex={folder.id === tabStopId ? 0 : -1}',
    to: 'tabIndex={-1}',
    spec: KB,
    test: '/folders',
  },
  {
    id: 'M5',
    what: 'folder tree: arrow keys ignored',
    file: 'src/components/layout/FolderTree.tsx',
    from: "        case 'ArrowDown':\n          next = visible[index + 1]?.id",
    to: "        case 'ArrowDown__off':\n          next = visible[index + 1]?.id",
    spec: KB,
    test: 'is one tab stop',
  },
  {
    id: 'M6',
    what: 'folder actions menu: DOM focus no longer follows the arrow keys',
    file: 'src/components/layout/FolderContextMenu.tsx',
    from: '    itemRefs.current[focusedIndex]?.focus()',
    to: '    if (focusedIndex === 0) itemRefs.current[0]?.focus()',
    spec: KB,
    test: 'opens the folder actions menu; arrows move real focus',
  },
  {
    id: 'M7',
    what: 'route focus: back to the initial screen no longer moves focus (pre-fix behaviour)',
    file: 'src/a11y/RouteFocusManager.tsx',
    from: '      lastPath.current = pathname\n',
    to: '',
    spec: KB,
    test: 'primary navigation',
  },
  {
    id: 'M8',
    what: 'positive tabindex on the Lock button',
    file: 'src/components/layout/Header.tsx',
    from: '          aria-label="Lock vault"',
    to: '          aria-label="Lock vault"\n          tabIndex={1}',
    spec: KB,
    test: '/settings',
  },
  {
    id: 'M9',
    what: 'vault row actions lose their row name ("View" for every row)',
    file: 'src/pages/VaultPage.tsx',
    from: 'aria-label={`View ${row.name}`}',
    to: 'aria-label="View"',
    spec: LB,
    test: 'distinct name',
  },
  {
    id: 'M10',
    what: 'theme toggle gets a contradictory aria-pressed back',
    file: 'src/components/layout/Header.tsx',
    from: '          title={`Switch to ${theme === \'dark\' ? \'light\' : \'dark\'} mode`}\n',
    to: '          title={`Switch to ${theme === \'dark\' ? \'light\' : \'dark\'} mode`}\n          aria-pressed={theme === \'dark\'}\n',
    spec: LB,
    test: 'theme toggle',
  },
  {
    id: 'M11',
    what: 'masked password bullets exposed to screen readers',
    file: 'src/components/ResourceDetailModal.tsx',
    from: '<span aria-hidden="true">••••••••</span>',
    to: '<span>••••••••</span>',
    spec: LB,
    test: 'masked password',
  },
  {
    id: 'M12',
    what: 'revealed secret placed inside a live region',
    file: 'src/components/ResourceDetailModal.tsx',
    from: '<code className="resource-detail__secret notranslate" translate="no">',
    to: '<code className="resource-detail__secret notranslate" translate="no" aria-live="polite">',
    spec: LB,
    test: 'masked password',
  },
  {
    id: 'M13',
    what: 'folder actions menu rendered inside role="tree" again (axe aria-required-children)',
    file: 'src/components/layout/FolderTree.tsx',
    from: '            onFocusItem={setFocusedId}\n          />\n        ))}\n      </ul>\n',
    to: '            onFocusItem={setFocusedId}\n          />\n        ))}\n        {contextMenu && <div role="menu" aria-label="x"><button role="menuitem">x</button></div>}\n      </ul>\n',
    spec: LB,
    test: 'actions menu open',
  },
  {
    id: 'M14',
    what: 'dark --muted-foreground darkened below 4.5:1 on --card',
    file: 'src/theme.css',
    from: '  --muted-foreground: #7d8590;',
    to: '  --muted-foreground: #6e7681;',
    spec: CT,
    test: 'every text colour',
  },
  {
    id: 'M15',
    what: 'focus ring on a button set to the --border token (≈1.5:1)',
    file: 'src/pages/VaultPage.css',
    from: '.vault-new-link:focus-visible {\n  outline: 2px solid var(--accent);',
    to: '.vault-new-link:focus-visible {\n  outline: 2px solid var(--border);',
    spec: CT,
    test: 'every text colour',
  },
  {
    id: 'M16',
    what: 'outline removed from the tree focus with no replacement',
    file: 'src/components/layout/layout.css',
    from: '.folder-tree__item:focus-visible > .folder-tree__row {\n  outline: 2px solid var(--accent);',
    to: '.folder-tree__item-nofocus > .folder-tree__row {\n  outline: 2px solid var(--accent);',
    spec: CT,
    test: 'never removes the focus outline',
  },
]

function run(spec, test) {
  try {
    const out = execFileSync(
      'npx',
      ['vitest', 'run', '--config', 'vitest.a11y.config.ts', spec, '-t', test],
      { cwd: web, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 },
    )
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` }
  }
}

const summary = (out) => {
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '')
  // The final counter line, e.g. "      Tests  1 failed | 22 skipped (23)".
  const lines = plain.match(/^\s*Tests\s+\d+ (?:passed|failed|skipped)[^\n]*/gm) ?? []
  return (lines.pop() ?? '(no Tests line)').trim()
}

const lines = [`# FE-003l mutation check — ${new Date().toISOString()}`, '']
let ok = true

const control = run('src/a11y/', '')
const controlPass = control.code === 0
lines.push(`CONTROL  no mutation, whole a11y lane  → ${controlPass ? 'PASS' : 'FAIL'}  (${summary(control.out)})`)
ok &&= controlPass

for (const probe of PROBES) {
  const path = join(web, probe.file)
  const original = readFileSync(path, 'utf8')
  const count = original.split(probe.from).length - 1
  if (count !== 1) {
    lines.push(`${probe.id}  INVALID  anchor found ${count}× in ${probe.file} — ${probe.what}`)
    ok = false
    continue
  }
  try {
    writeFileSync(path, original.replace(probe.from, probe.to))
    const result = run(probe.spec, probe.test)
    const caught = result.code !== 0 && /\bfailed\b/.test(summary(result.out))
    lines.push(
      `${probe.id}  ${caught ? 'CAUGHT ' : 'MISSED '}  ${probe.what}\n      ${probe.spec} -t "${probe.test}" → ${summary(result.out)}`,
    )
    ok &&= caught
  } finally {
    writeFileSync(path, original)
  }
}

const status = execFileSync('git', ['status', '--porcelain', '--', 'apps/web/src'], {
  cwd: root,
  encoding: 'utf8',
})
lines.push('', `source restored (git status apps/web/src after the run): ${status.trim() === '' ? 'clean' : `\n${status}`}`)
lines.push('', ok ? 'RESULT: every probe caught, control green' : 'RESULT: FAILED — see above')
writeFileSync(join(here, 'mutations.txt'), `${lines.join('\n')}\n`)
console.log(lines.join('\n'))
process.exit(ok ? 0 : 1)
