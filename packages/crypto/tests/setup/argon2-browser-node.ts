/** @fileoverview Vitest setup — load argon2-browser's WASM under Node (t_7a8b2791).
 *
 * Why: argon2-browser 1.18.0's Emscripten loader picks `fetch()` for the `.wasm`
 * file whenever a global `fetch` exists. Node >= 18 has one, so under Node it tries
 * to fetch a bare filesystem path and aborts. This file is test-only. No apps/ code
 * loads argon2-browser yet: wiring its loader in the browser belongs to FE-OPB-1
 * (t_2d3834a5). The Playwright conformance spec already runs the library in real engines.
 *
 * The library offers a documented hook for exactly this, `loadArgon2WasmModule`
 * (lib/argon2.js, `loadWasmModule`). This setup installs it so the Emscripten module
 * receives the WASM bytes directly (`Module.wasmBinary`) and never calls fetch.
 * It loads the SAME pinned files (dist/argon2.js + dist/argon2.wasm, the "lib" build
 * already listed in tests/e2e/argon2id-conformance.spec.ts); no crypto is changed.
 */

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireFromCrypto = createRequire(path.join(pkgRoot, 'package.json'));
const libDir = path.dirname(requireFromCrypto.resolve('argon2-browser/package.json'));

type Hooked = typeof globalThis & { loadArgon2WasmModule?: () => Promise<unknown>; self?: unknown };
const g = globalThis as Hooked;

g.loadArgon2WasmModule = async () => {
  const wasmBinary = readFileSync(path.join(libDir, 'dist/argon2.wasm'));
  // dist/argon2.js reads its initial `Module` from `self.Module` at evaluation time.
  const hadSelf = Object.prototype.hasOwnProperty.call(g, 'self');
  const previousSelf = g.self;
  g.self = { Module: { wasmBinary } };
  try {
    return requireFromCrypto(path.join(libDir, 'dist/argon2.js'));
  } finally {
    if (hadSelf) g.self = previousSelf;
    else delete g.self;
  }
};
