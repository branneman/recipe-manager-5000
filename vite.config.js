import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/recipe-manager-5000/',
  test: {
    globals: true,
    // Custom environment: wraps jsdom but keeps Node's AbortController/AbortSignal
    // globals, so they share a realm with Node's Request (undici) — see the header
    // comment in that file. Plain 'jsdom' makes react-router navigations throw
    // "RequestInit: Expected signal ... to be an instance of AbortSignal".
    environment: './src/test-utils/vitest-jsdom-environment.js',
    // Legacy suite only: the rewrite's node:test files (scripts/, shared/, server/, client/)
    // are run by `npm test`, not by vitest.
    include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    coverage: {
      reporter: ['text', 'json', 'html'],
    },
  },
})
