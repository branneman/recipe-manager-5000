import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/recipe-manager-5000/',
  test: {
    globals: true,
    environment: 'jsdom',
    // Legacy suite only: the rewrite's node:test files (scripts/, shared/, server/, client/)
    // are run by `npm test`, not by vitest.
    include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    coverage: {
      reporter: ['text', 'json', 'html'],
    },
  },
})
