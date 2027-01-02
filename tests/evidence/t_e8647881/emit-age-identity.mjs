#!/usr/bin/env node
// t_e8647881 — writes ONE throw-away age identity (generated at run time by the
// self-test's generator) to the file given as argv[2], mode 0600. Never prints it.
import { writeFileSync } from 'node:fs';
import { generateAgeIdentity } from '../../../scripts/qa/gitleaks-config.selftest.mjs';

writeFileSync(process.argv[2], `${generateAgeIdentity()}\n`, { mode: 0o600 });
