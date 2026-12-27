// Builds the web client into dist/, which TeleHawk.csproj embeds in the DLL. The file names are
// flat, because the server serves one folder.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import browserslistToEsbuild from 'browserslist-to-esbuild';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
process.chdir(import.meta.dirname);

await rm('dist', { recursive: true, force: true });
await mkdir('dist');

await esbuild.build({
  entryPoints: ['main.ts', 'audio-worklet.ts', 'app.css'],
  bundle: true,
  format: 'esm',
  outdir: 'dist',
  minify: true,
  target: browserslistToEsbuild(),
  external: ['*.woff2'],
});

await cp('index.html', 'dist/index.html');
await cp('manifest.webmanifest', 'dist/manifest.webmanifest');
await cp(require.resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'), 'dist/inter.woff2');

// The licenses of the third-party work that ends up in dist/.
const notices = await Promise.all(
  ['@fontsource-variable/inter', 'modern-normalize'].map(async (name) => {
    const folder = dirname(require.resolve(`${name}/package.json`));
    const { version } = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    return `${name} ${version}\n\n${await readFile(join(folder, 'LICENSE'), 'utf8')}`;
  }),
);
await writeFile('dist/third-party-notices.txt', notices.join('\n\n'));
