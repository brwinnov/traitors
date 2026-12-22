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
 * Puts the script and the stylesheet inside the page, so the three always arrive together.
 * For a minute or so after a deploy, old and new files are served side by side. As separate
 * files that could leave a page without its design, or blank. The security policy allows
 * exactly these two blocks, by their hashes.
 */
function singlePage(): Plugin {
  const hashOf = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  let styleHash = '';
  let scriptHash = '';
  return {
    name: 'single-page',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle = {} }) {
        const files = Object.values(bundle);
        const styles = files.filter((f) => f.type === 'asset' && f.fileName.endsWith('.css'));
        const scripts = files.filter((f) => f.type === 'chunk');
        const [style] = styles;
        const [script] = scripts;
        if (styles.length !== 1 || scripts.length !== 1 || style?.type !== 'asset' || script?.type !== 'chunk') {
          throw new Error('Expected exactly one script and one stylesheet');
        }
        const css = String(style.source).trim();
        // These two sequences would end or confuse the script block.
        const js = script.code.trim().replace(/<\/(script)/gi, '<\\/$1').replaceAll('<!--', '<\\!--');
        styleHash = hashOf(css);
        scriptHash = hashOf(js);
        delete bundle[style.fileName];
        delete bundle[script.fileName];
        const page = html
          .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
          .replace(/<script type="module"[^>]*><\/script>/, () => `<script type="module">${js}</script>`);
        if (!page.includes(css) || !page.includes(js)) throw new Error('Could not place the script or the styles in the page');
        return page;
      },
    },
    writeBundle({ dir }) {
      const headers = readFileSync(`${dir}/_headers`, 'utf8');
      writeFileSync(`${dir}/_headers`, headers.replace("'{STYLE_HASH}'", styleHash).replace("'{SCRIPT_HASH}'", scriptHash));
    },
  };
}

export default defineConfig({
  root: 'web',
  plugins: [singlePage()],
  define: {
    __BUILD__: JSON.stringify(build),
    // Public by design. Without it the pages show no human check.
    __TURNSTILE_KEY__: JSON.stringify(process.env.TURNSTILE_SITE_KEY ?? null),
  },
  build: { outDir: '../dist', emptyOutDir: true, target: ['chrome84', 'safari14', 'firefox90'] /* smart TVs run old browsers */, assetsInlineLimit: 0 },
});
