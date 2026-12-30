// Mutation check for t_f14e9e6c r2: apply one mutant to TagsPage.tsx at a
// time, run TagsPage.test.tsx, restore. Run from repo root:
//   node tests/evidence/t_f14e9e6c/r2-mutants.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const file = "apps/web/src/pages/TagsPage.tsx";
const original = readFileSync(file, "utf8");

const mutants = {
  "R1 no cache write on success (only awaited refetch)": (s) =>
    s.replace(
      "queryClient.setQueriesData<ResourceTagRow[]>(",
      "((..._ignored: unknown[]) => undefined)(",
    ),
  "R2 refetch not awaited (cache write kept)": (s) =>
    s.replace(
      "await queryClient.invalidateQueries({ queryKey: ['resources'] })",
      "void queryClient.invalidateQueries({ queryKey: ['resources'] })",
    ),
  "R3 neither (b61b7f1 behaviour)": (s) =>
    mutants["R2 refetch not awaited (cache write kept)"](
      mutants["R1 no cache write on success (only awaited refetch)"](s),
    ),
};

try {
  for (const [name, apply] of Object.entries(mutants)) {
    const mutated = apply(original);
    if (mutated === original) throw new Error(`mutant did not apply: ${name}`);
    writeFileSync(file, mutated);
    const r = spawnSync(
      "pnpm",
      ["exec", "vitest", "run", "src/pages/TagsPage.test.tsx"],
      {
        cwd: "apps/web",
        encoding: "utf8",
      },
    );
    const out = r.stdout + r.stderr;
    const failed = out.split("\n").filter((l) => l.includes(" × "));
    const summary =
      out.split("\n").find((l) => l.includes("Tests ")) ?? "(no summary)";
    console.log(
      `${name}: ${r.status === 0 ? "SURVIVED" : "KILLED"} — ${summary.trim()}`,
    );
    for (const l of failed) console.log(`    ${l.trim()}`);
  }
} finally {
  writeFileSync(file, original);
}
