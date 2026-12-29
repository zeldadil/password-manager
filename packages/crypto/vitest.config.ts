import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup/argon2-browser-node.ts'],
    deps: {
      interopDefault: true,
    },
  },
});
