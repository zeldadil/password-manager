import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { createApiDevProxy } from './dev-proxy.ts'

// argon2-browser's lib/argon2.js has fallback `require('../dist/argon2.wasm')` and
// `require('../dist/argon2.js')` branches that never run in the browser, because
// src/crypto/argon2Loader.ts installs the library's loader hooks first. Bundling
// them breaks the build, so only those two relative specifiers are aliased to an
// empty module; the real files ship as `?url` assets (FE-OPB-1, t_2d3834a5).
const argon2FallbackStub = fileURLToPath(
  new URL('./src/crypto/argon2-fallback-stub.ts', import.meta.url),
)

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [{ find: /^\.\.\/dist\/argon2\.(wasm|js)$/, replacement: argon2FallbackStub }],
  },
  server: {
    // Forward the Web UI's relative API calls (/auth/*, /api/v1/*) to the API
    // under `pnpm dev`. Target: API_PROXY_TARGET, else http://HOST:PORT (the API's
    // own env vars), else http://127.0.0.1:3000. See dev-proxy.ts.
    proxy: createApiDevProxy(process.env),
  },
})
