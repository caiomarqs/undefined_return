import { defineConfig } from 'vitest/config';

export default defineConfig({
  cacheDir: '.vite',
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
