// Mutation probe for t_21e1cd4b (run: node tests/evidence/t_21e1cd4b/mutate.cjs).
// Each mutant breaks one claim of the delete feature; the unit lane must turn red.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const web = path.resolve(__dirname, "../../../apps/web");
const API = "src/api/resourceDelete.ts";
const DIALOG = "src/components/DeleteResourceDialog.tsx";
const MODAL = "src/components/ResourceDetailModal.tsx";
const FORM = "src/components/ResourceForm.tsx";
const VAULT = "src/pages/VaultPage.tsx";
const STORE = "src/stores/resourceSaveStore.ts";
const TESTS = [
  "src/api/resourceDelete.test.ts",
  "src/components/DeleteResourceDialog.test.tsx",
  "src/components/ResourceDetailModal.delete.test.tsx",
  "src/components/ResourceForm.delete.test.tsx",
  "src/pages/VaultPage.delete.test.tsx",
  "src/stores/resourceSaveStore.test.ts",
];
const mutants = [
  // ── api/resourceDelete.ts ──
  ["A1 403 reported as a generic failure", API, "if (status === 403) return DELETE_MESSAGES.forbidden(name)", "if (status === 403) return DELETE_MESSAGES.failed(name)"],
  ["A2 404 reported as a generic failure", API, "if (status === 404) return DELETE_MESSAGES.gone(name)", ""],
  ["A3 5xx reported as 'nothing deleted'", API, "if (status > 0 && status < 500) return DELETE_MESSAGES.failed(name)", "if (status > 0) return DELETE_MESSAGES.failed(name)"],
  ["A4 cached lists keep the deleted row", API, "row?.id !== id", "true"],
  ["A5 lists not refetched after the delete", API, "    await queryClient.invalidateQueries({ queryKey: ['resources'] })\n", ""],
  ["A6 deleted entry's detail read refetched (GET of a deleted id)", API, "queryKey: ['resource-metadata', id], refetchType: 'none'", "queryKey: ['resource-metadata', id]"],
  ["A7 Delete never offered", API, "return resource != null", "return false"],
  ["A8 DELETE sent to the wrong path", API, "return client.delete(resourcePath(id))", "return client.delete(`/resources`)"],
  // ── DeleteResourceDialog.tsx ──
  ["D1 focus not moved to Cancel on open", DIALOG, "    cancelRef.current?.focus()\n", ""],
  ["D2 Escape does not cancel", DIALOG, "if (e.key === 'Escape') {", "if (e.key === 'Esc') {"],
  ["D3 keyboard events leak to the window behind", DIALOG, "      e.stopPropagation()\n      if (e.key === 'Escape')", "      if (e.key === 'Escape')"],
  ["D4 no focus trap", DIALOG, "if (e.key !== 'Tab' || !box) return", "return"],
  ["D5 cancel allowed while the DELETE runs", DIALOG, "if (!pending) onCancel()", "onCancel()"],
  ["D6 failure not shown", DIALOG, "if (mounted.current) setError(describeDeleteError(err, resourceName))", "if (mounted.current) setError(null)"],
  ["D7 focus not given back to the opener", DIALOG, "if (opener && opener !== document.body && opener.isConnected) opener.focus()", ""],
  ["D8 confirm button not in the danger style", DIALOG, 'className="btn btn--danger"', 'className="btn btn--primary"'],
  ["D9 entry name not recalled", DIALOG, "Delete “{resourceName}”?", "Delete this entry?"],
  ["D10 focus dropped to the body while pending", DIALOG, "    boxRef.current?.focus()\n", ""],
  // ── ResourceDetailModal.tsx ──
  ["M1 window's Escape still active under the confirmation", MODAL, "    if (confirmingDelete) return\n", ""],
  ["M2 onDeleted not called (onClose instead)", MODAL, "    if (onDeleted) onDeleted()\n    else onClose()", "    onClose()"],
  ["M3 no announcement from the window", MODAL, "    useResourceSaveStore.getState().announce(DELETE_MESSAGES.deleted(name))\n    if (onDeleted)", "    if (onDeleted)"],
  ["M4 late answer of an ended session still announced", MODAL, "    if (useResourceSaveStore.getState().generation !== generation) return\n    // Drop", "    // Drop"],
  ["M5 revealed password kept after the delete", MODAL, "    setRevealed(null)\n    useResourceSaveStore", "    useResourceSaveStore"],
  ["M6 window not inert under the confirmation", MODAL, "toggleAttribute('inert', confirmingDelete)", "toggleAttribute('inert', false)"],
  ["M7 cache not updated by the window", MODAL, "    void forgetDeletedResource(queryClient, resourceId)\n", ""],
  // ── ResourceForm.tsx ──
  ["F1 confirmation names the typed rename, not the stored entry", FORM, "resourceName={initialRef.current.name}", "resourceName={values.name}"],
  ["F2 no return to /vault after the delete", FORM, "    if (mountedRef.current) navigate('/vault')\n", ""],
  ["F3 no announcement from the form", FORM, "    useResourceSaveStore.getState().announce(DELETE_MESSAGES.deleted(name))\n    if (mountedRef", "    if (mountedRef"],
  ["F4 Delete offered on create", FORM, "{!isCreate && canDeleteResource(resource.data ? { id: resourceId as string } : null) ? (", "{isCreate || canDeleteResource(resource.data ? { id: resourceId as string } : null) ? ("],
  // ── VaultPage.tsx ──
  ["V1 announcement not shown in the live region", VAULT, "    setStatus(announcement)\n", ""],
  ["V2 focus not moved to the heading after a delete", VAULT, "    headingRef.current?.focus()\n", ""],
  ["V3 announcement left in the store", VAULT, "    useResourceSaveStore.getState().clearAnnouncement()\n", ""],
  ["V4 onDeleted not wired", VAULT, "          onDeleted={handleDeleted}\n", ""],
  // ── resourceSaveStore.ts ──
  ["S1 reset keeps the announcement", STORE, "      announcement: null,\n      generation: state.generation + 1,", "      generation: state.generation + 1,"],
];
const out = [];
for (const [name, file, from, to] of mutants) {
  const p = `${web}/${file}`;
  const orig = fs.readFileSync(p, "utf8");
  const n = orig.split(from).length - 1;
  if (n !== 1) {
    out.push(`${name}: INVALID PROBE (from occurs ${n}x)`);
    continue;
  }
  try {
    fs.writeFileSync(p, orig.replace(from, to));
    const r = spawnSync("npx", ["vitest", "run", ...TESTS], { cwd: web, encoding: "utf8" });
    const txt = (r.stdout || "") + (r.stderr || "");
    const failed = [...txt.matchAll(/^\s*× (.*?)(?: \d+ms)?$/gm)].map((m) => m[1].trim());
    const summary = (txt.match(/Tests\s+.*$/m) || ["?"])[0];
    const verdict = r.status !== 0 && failed.length ? "KILLED" : r.status !== 0 ? "ERROR (no failing test: syntax?)" : "SURVIVED";
    out.push(`${name}: ${verdict} — ${summary}`);
    for (const f of failed) out.push(`    × ${f}`);
  } finally {
    fs.writeFileSync(p, orig);
  }
}
fs.writeFileSync(path.join(__dirname, "mutation-results.txt"), out.join("\n") + "\n");
console.log(out.join("\n"));
