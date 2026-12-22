import { defineConfig } from 'vite';

/**
 * 2026.12.22-14: the day it was built (Irish time), then the number of the GitHub
 * deploy run, which goes up by one every time. Local builds end in "dev".
 */
const { GITHUB_RUN_NUMBER, GITHUB_SHA } = process.env;
const now = new Date();
const date = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' }).replaceAll('-', '.');
const build = { version: `${date}-${GITHUB_RUN_NUMBER ?? 'dev'}`, builtAt: now.toISOString(), commit: GITHUB_SHA ?? null };

export default defineConfig({
  root: 'web',
  define: {
    __BUILD__: JSON.stringify(build),
    // Public by design. Without it the pages show no human check.
    __TURNSTILE_KEY__: JSON.stringify(process.env.TURNSTILE_SITE_KEY ?? null),
  },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', assetsInlineLimit: 0 },
});
