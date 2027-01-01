// Mutation probe for t_3d558494 (run: node tests/evidence/t_3d558494/mutate.cjs). Each mutant must turn the unit lane red.
const fs = require("fs");
const { spawnSync } = require("child_process");
const web = require("path").resolve(__dirname, "../../../apps/web");
const PAGE = "src/pages/RegisterPage.tsx";
const CSS = "src/auth/auth.css";
const mutants = [
  [
    "M1 lead sentence weakened",
    PAGE,
    "cannot be reset or recovered.'",
    "should be kept safe.'",
  ],
  [
    'M2 "permanently unreadable" dropped',
    PAGE,
    "becomes permanently unreadable",
    "may be hard to open",
  ],
  [
    'M3 "no account recovery" dropped',
    PAGE,
    "this version has no account recovery",
    "support may help",
  ],
  [
    "M4 warning not in aria-describedby",
    PAGE,
    ": LOSS_WARNING_ID\n",
    ": undefined\n",
  ],
  [
    "M5 warning hidden",
    PAGE,
    "id={LOSS_WARNING_ID}>",
    "id={LOSS_WARNING_ID} hidden>",
  ],
  [
    "M6 warning block removed",
    PAGE,
    "<strong>{REGISTER_MESSAGES.lossWarningLead}</strong>{' '}\n            {REGISTER_MESSAGES.lossWarningDetail}",
    "",
  ],
  [
    "M7 error dropped from describedby",
    PAGE,
    "`register-error ${LOSS_WARNING_ID}`",
    "LOSS_WARNING_ID",
  ],
  [
    "M8 stripe not --warning",
    CSS,
    "border-left-color: var(--warning);",
    "border-left-color: var(--accent);",
  ],
  // qa B1 on PR #281 (SEC-001 V6 amended): the acknowledgement gate.
  [
    "M9 gate dropped from isSubmitDisabled",
    PAGE,
    "|| !confirmPassword || !acknowledged\n",
    "|| !confirmPassword\n",
  ],
  [
    "M10 submit guard dropped (bypass of the disabled button)",
    PAGE,
    "    if (!acknowledged) return\n",
    "",
  ],
  [
    "M11 box starts ticked",
    PAGE,
    "const [acknowledged, setAcknowledged] = useState(false)",
    "const [acknowledged, setAcknowledged] = useState(true)",
  ],
  [
    "M12 label not linked by for/id",
    PAGE,
    "htmlFor={ACKNOWLEDGE_ID}",
    'htmlFor="register-acknowledge-x"',
  ],
  [
    "M13 box not required",
    PAGE,
    "            required\n            disabled={loading}\n            aria-describedby={LOSS_WARNING_ID}",
    "            disabled={loading}\n            aria-describedby={LOSS_WARNING_ID}",
  ],
  // qa's non-blocking M3 on PR #281: the warning taken out of the a11y tree.
  [
    "M14 warning aria-hidden",
    PAGE,
    "id={LOSS_WARNING_ID}>",
    'id={LOSS_WARNING_ID} aria-hidden="true">',
  ],
];
const out = [];
for (const [name, file, from, to] of mutants) {
  const path = `${web}/${file}`;
  const orig = fs.readFileSync(path, "utf8");
  const n = orig.split(from).length - 1;
  if (n !== 1) {
    out.push(`${name}: INVALID PROBE (from occurs ${n}x)`);
    continue;
  }
  try {
    fs.writeFileSync(path, orig.replace(from, to));
    const r = spawnSync(
      "npx",
      [
        "vitest",
        "run",
        "src/pages/RegisterPage.test.tsx",
        "src/auth/AuthLayout.test.tsx",
      ],
      { cwd: web, encoding: "utf8" },
    );
    const txt = (r.stdout || "") + (r.stderr || "");
    const failed = [...txt.matchAll(/^\s*× (.*?)(?: \d+ms)?$/gm)].map((m) =>
      m[1].trim(),
    );
    const summary = (txt.match(/Tests\s+.*$/m) || ["?"])[0];
    out.push(
      `${name}: ${r.status !== 0 && failed.length ? "KILLED" : "SURVIVED"} — ${summary}`,
    );
    for (const f of failed) out.push(`    × ${f}`);
  } finally {
    fs.writeFileSync(path, orig);
  }
}
fs.writeFileSync(
  require("path").join(__dirname, "mutation-results.txt"),
  out.join("\n") + "\n",
);
console.log(out.join("\n"));
