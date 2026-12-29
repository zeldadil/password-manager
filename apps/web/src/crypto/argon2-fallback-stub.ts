/**
 * Build-time stand-in for the two files argon2-browser's lib/argon2.js reaches
 * through `require('../dist/argon2.wasm')` and `require('../dist/argon2.js')`
 * (FE-OPB-1, t_2d3834a5).
 *
 * Those `require` calls sit in fallback branches that only run when no loader
 * hook is installed. The web app always installs both hooks first
 * (src/crypto/argon2Loader.ts), so the branches are dead code in the browser.
 * Bundling the real files there fails (the WASM becomes a top-level-await module
 * that `require` cannot load), so vite.config.ts aliases those two relative
 * specifiers — and only those — to this empty module. The real files are still
 * shipped, as `?url` assets, by argon2Loader.ts. No crypto code is touched.
 */
export {}
