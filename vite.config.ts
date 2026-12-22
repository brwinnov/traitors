import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/**
 * 2026.12.22-14: the day it was built (Irish time), then the number of the GitHub
 * deploy run, which goes up by one every time. Local builds end in "dev".
 */
const { GITHUB_RUN_NUMBER, GITHUB_SHA } = process.env;
const now = new Date();
const date = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' }).replaceAll('-', '.');
const build = { version: `${date}-${GITHUB_RUN_NUMBER ?? 'dev'}`, builtAt: now.toISOString(), commit: GITHUB_SHA ?? null };

/**
 * Puts the stylesheet inside the page. As a separate file it could go missing on a weak
 * connection or halfway through a deploy, which left a working page with no design.
 * The security policy then has to allow exactly this style block, by its hash.
 */
function inlineStyles(): Plugin {
  let hash = '';
  return {
    name: 'inline-styles',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const file = Object.values(bundle ?? {}).find((f) => f.type === 'asset' && f.fileName.endsWith('.css'));
        if (file?.type !== 'asset') throw new Error('No stylesheet to inline');
        const css = String(file.source).trim();
        hash = createHash('sha256').update(css).digest('base64');
        delete bundle![file.fileName];
        const page = html.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`);
        if (page === html) throw new Error('The page has no stylesheet link to replace');
        return page;
      },
    },
    writeBundle({ dir }) {
      const headers = readFileSync(`${dir}/_headers`, 'utf8');
      writeFileSync(`${dir}/_headers`, headers.replace('{STYLE_HASH}', `sha256-${hash}`));
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [inlineStyles()],
  define: {
    __BUILD__: JSON.stringify(build),
    // Public by design. Without it the pages show no human check.
    __TURNSTILE_KEY__: JSON.stringify(process.env.TURNSTILE_SITE_KEY ?? null),
  },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', assetsInlineLimit: 0 },
});
