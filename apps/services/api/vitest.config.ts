import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Vitest 5.x native config loader doesn't expose __dirname — use
// import.meta.dirname (Node 22+, which is what this project targets).
const sharedSrc = resolve(import.meta.dirname, '../../../packages/shared/src');

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // BE-OPB-5 (t_ee73a91a): the auth suites run the REAL pm-v1 client
    // derivation (tests/helpers/pm-v1-register.ts → @password-manager/crypto/client),
    // which needs argon2-browser's WASM loaded under Node. Same setup file as
    // packages/crypto (it only installs the library's documented loader hook).
    setupFiles: [resolve(import.meta.dirname, '../../../packages/crypto/tests/setup/argon2-browser-node.ts')],
    // t_5c4529f3: run test FILES one at a time.
    //
    // Most integration files drive real /auth/register + /auth/unlock calls,
    // and every one of those runs Argon2id with the production parameters
    // (64 MiB, t=3, p=4 — SEC-001). One derivation already wants every core of
    // a 4-vCPU runner, so running 3 such files in parallel workers
    // oversubscribes the CPU: per-test latency grows with the worker count
    // (measured locally: slowest test 0.8 s with 1 worker, 1.4 s with 2), and
    // on a CI runner that is also busy (pnpm -r --parallel runs apps/web next
    // to us) tests registering 2-3 users crossed the 5 s timeout
    // (run 52542860182, attempt 1: 12 x "Test timed out in 5000ms").
    //
    // Each file already owns its DB (mkdtemp) and its Fastify instance, so
    // there is no cross-file state to reset; what the files were sharing was
    // the CPU. Serialising files removes that coupling for little cost: the
    // KDF-bound files were CPU-bound against each other anyway, and the
    // KDF-free files take well under a second in total.
    //
    // Do NOT replace this with a longer testTimeout or with retries: that
    // would hide the contention instead of removing it.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@shared': sharedSrc,
    },
  },
});
