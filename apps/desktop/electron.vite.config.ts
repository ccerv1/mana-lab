import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

const PROD_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: manalab-img:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
// Vite's dev server needs inline scripts and websockets for hot reload; production stays strict.
const DEV_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: manalab-img:; connect-src 'self' ws: http://localhost:*; object-src 'none'";

function csp(): Plugin {
  let dev = false;
  return {
    name: 'mana-lab-csp',
    configResolved(c) {
      dev = c.command === 'serve';
    },
    transformIndexHtml(html) {
      return html.replace('__CSP__', dev ? DEV_CSP : PROD_CSP);
    },
  };
}

/**
 * Third-party notices (spec 19.4): records every npm package that ends up in a bundle, with its
 * version, license and license text, as licenses-<name>.json next to the bundle.
 */
function bundledLicenses(name: string): Plugin {
  return {
    name: 'mana-lab-licenses',
    generateBundle(_options, bundle) {
      const dirs = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const file = id.replace(/\\/g, '/').replace(/^\0/, '');
          const at = file.lastIndexOf('/node_modules/');
          if (at < 0) continue;
          const rest = file.slice(at + '/node_modules/'.length).split('/');
          const pkg = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
          if (pkg) dirs.add(`${file.slice(0, at)}/node_modules/${pkg}`);
        }
      }
      const packages = [...dirs]
        .map((dir) => {
          const meta = existsSync(join(dir, 'package.json')) ? (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>) : {};
          const licenseFile = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f)) : undefined;
          const license = typeof meta.license === 'string' ? meta.license : typeof (meta.license as { type?: string } | undefined)?.type === 'string' ? (meta.license as { type: string }).type : 'UNKNOWN';
          return {
            name: String(meta.name ?? dir.split('/node_modules/').pop()),
            version: String(meta.version ?? ''),
            license,
            text: licenseFile ? readFileSync(join(dir, licenseFile), 'utf8') : null,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      this.emitFile({ type: 'asset', fileName: `licenses-${name}.json`, source: JSON.stringify(packages) });
    },
  };
}

export default defineConfig({
  main: {
    // Bundle workspace packages and zod into the main process; only electron/node builtins stay external.
    build: { externalizeDeps: false, rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/main/index.ts') } } },
    plugins: [bundledLicenses('main')],
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
    plugins: [bundledLicenses('preload')],
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    build: { rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') } } },
    plugins: [react(), tailwindcss(), csp(), bundledLicenses('renderer')],
  },
});
