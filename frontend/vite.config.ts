import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { visualizer } from 'rollup-plugin-visualizer';

const resolvePackage = createRequire(import.meta.url).resolve;
const bundleReport = process.env.NUTRIPLAN_BUNDLE_REPORT;

export default defineConfig({
  plugins: [
    react(),
    bundleReport
      ? visualizer({ filename: resolve(bundleReport), gzipSize: true, template: 'treemap' })
      : false,
  ],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      react: dirname(resolvePackage('react/package.json')),
      'react-dom': dirname(resolvePackage('react-dom/package.json')),
    },
  },
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        // Zod's explanatory comments mention @__PURE__ away from an expression.
        // Rollup strips these comments; they have no effect on runtime correctness.
        if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('/zod/')) return;
        warn(warning);
      },
    },
  },
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
      '/docs': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
  test: {
    // Keep jsdom workers bounded when backend/Docker checks run on the same host.
    maxWorkers: 2,
    alias: {
      '@testing-library/react': resolvePackage(
        '@testing-library/react/dist/@testing-library/react.esm.js',
      ),
      'react-router-dom': resolvePackage('react-router-dom/dist/index.js'),
      'react-router': resolvePackage('react-router/dist/index.js'),
      'lucide-react': resolvePackage('lucide-react/dist/esm/lucide-react.js'),
    },
    server: {
      deps: {
        inline: [
          '@testing-library/react',
          'react-dom',
          'react-router-dom',
          'react-router',
          '@tanstack/react-query',
        ],
      },
    },
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
