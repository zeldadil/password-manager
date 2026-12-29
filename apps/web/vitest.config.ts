import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Resolve packages with Vite's client conditions, the same ones the production
  // `vite build` uses. react-router v7 ships dual CJS/ESM builds; without this,
  // vitest resolves `react-router` to its CJS build but `react-router/dom` to its
  // ESM build, so the app gets two router contexts and every `useNavigate()` throws
  // "may be used only in the context of a <Router>" (t_875f36cf).
  resolve: { conditions: ['module', 'browser', 'development|production'] },
  esbuild: {
    jsx: 'automatic',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // Fail fast on a Node major other than the pinned one (t_cf31ee46).
    globalSetup: ['./vitest.node-guard.ts'],
    // argon2-browser's WASM loader for Node (t_7a8b2791): lets the pm-v1 tests
    // run the real client derivation (FE-OPB-1, src/auth/pmV1.test.ts).
    setupFiles: ['../../packages/crypto/tests/setup/argon2-browser-node.ts', './src/setupTests.ts'],
  },
})
