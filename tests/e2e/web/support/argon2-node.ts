/**
 * Load argon2-browser's WASM under Node for the E2E seeding client (QA-002a,
 * t_6adb0178). TEST HARNESS ONLY — the browser side of the suite runs the
 * library exactly as shipped.
 *
 * argon2-browser 1.18.0's Emscripten loader picks `fetch()` for its `.wasm`
 * whenever a global `fetch` exists; Node has one, so it tries to fetch a bare
 * filesystem path and aborts. Same fix as the crypto unit tests
 * (packages/crypto/tests/setup/argon2-browser-node.ts, which cannot be imported
 * here: it relies on `import.meta`, and the Playwright specs load as CommonJS):
 * the library's documented `loadArgon2WasmModule` hook hands the Emscripten
 * module the pinned WASM bytes directly, so it never calls fetch. Same pinned
 * files (dist/argon2.js + dist/argon2.wasm), resolved through packages/crypto,
 * which owns the dependency. No crypto is changed.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const cryptoRequire = createRequire(path.resolve(__dirname, '../../../../packages/crypto/package.json'));
const libDir = path.dirname(cryptoRequire.resolve('argon2-browser/package.json'));

type Hooked = typeof globalThis & { loadArgon2WasmModule?: () => Promise<unknown>; self?: unknown };
const g = globalThis as Hooked;

g.loadArgon2WasmModule = async () => {
  const wasmBinary = readFileSync(path.join(libDir, 'dist/argon2.wasm'));
  // dist/argon2.js reads its initial `Module` from `self.Module` at evaluation time.
  const hadSelf = Object.prototype.hasOwnProperty.call(g, 'self');
  const previousSelf = g.self;
  g.self = { Module: { wasmBinary } };
  try {
    return cryptoRequire(path.join(libDir, 'dist/argon2.js'));
  } finally {
    if (hadSelf) g.self = previousSelf;
    else delete g.self;
  }
};
