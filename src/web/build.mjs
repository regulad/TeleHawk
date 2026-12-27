// Builds the web client into dist/, which TeleHawk.csproj embeds in the DLL. The file names are
// flat, because the server serves one folder.
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import browserslistToEsbuild from 'browserslist-to-esbuild';
import * as esbuild from 'esbuild';
import { zipSync } from 'fflate';
import * as mupdf from 'mupdf';

const require = createRequire(import.meta.url);
process.chdir(import.meta.dirname);

await rm('dist', { recursive: true, force: true });
await mkdir('dist');

const options = {
  bundle: true,
  format: 'esm',
  outdir: 'dist',
  minify: true,
  target: browserslistToEsbuild(),
  external: ['*.woff2'],
};

// pdf.js is split off, so that it loads only when a skin needs it, and its worker is a file of its own.
await esbuild.build({
  ...options,
  entryPoints: { main: 'main.ts', app: 'app.css', 'pdf-worker': require.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs') },
  splitting: true,
});
// A worklet is loaded alone, so it shares no chunk with the page.
await esbuild.build({ ...options, entryPoints: ['audio-worklet.ts'] });

await cp('index.html', 'dist/index.html');
await cp('manifest.webmanifest', 'dist/manifest.webmanifest');
await cp(require.resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'), 'dist/inter.woff2');

// Delta's standard DS skin, its iPhone files only, packed as a .deltaskin again. Its art is mostly
// PDF, which pdf.js takes seconds to draw, so it is drawn here once, as PNG at three pixels to a
// point, the densest an iPhone has. pdf.js is then only for the user's own skins.
const present = new Set(await readdir('delta-skin'));
const info = JSON.parse(await readFile('delta-skin/info.json', 'utf8'));
const packed = {};
for (const representation of Object.values(info.representations.iphone).flatMap(Object.values)) {
  const art = representation.assets.resizable ?? representation.assets.large;
  if (!present.has(art)) {
    continue;
  }

  const bytes = await readFile(join('delta-skin', art));
  if (!art.endsWith('.pdf')) {
    packed[art] = bytes;
    continue;
  }

  const page = mupdf.Document.openDocument(bytes, 'application/pdf').loadPage(0);
  const [left, , right] = page.getBounds();
  const scale = (representation.mappingSize.width * 3) / (right - left);
  const name = art.replace(/\.pdf$/, '.png');
  packed[name] = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true).asPNG();
  representation.assets = { large: name };
}
packed['info.json'] = Buffer.from(JSON.stringify(info));
// A fixed date, so that the same files make the same archive.
await writeFile('dist/delta.deltaskin', zipSync(packed, { mtime: new Date(1980, 0, 1) }));
// The licenses of the third-party work that ends up in dist/.
const notices = await Promise.all(
  ['@fontsource-variable/inter', 'fflate', 'idb-keyval', 'modern-normalize', 'pdfjs-dist'].map(async (name) => {
    const folder = dirname(require.resolve(`${name}/package.json`));
    const { version } = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    const license = (await readdir(folder)).find((file) => /^licen[cs]e/i.test(file));
    return `${name} ${version}\n\n${await readFile(join(folder, license), 'utf8')}`;
  }),
);
// This one has no license file in its package, only the name of the license in package.json.
const vibrator = JSON.parse(await readFile(require.resolve('ios-vibrator-pro-max/package.json'), 'utf8'));
notices.push(`ios-vibrator-pro-max ${vibrator.version}, by Sam Denty
${vibrator.license} license: https://spdx.org/licenses/${vibrator.license}.html`);
notices.push(`Delta's standard Nintendo DS skin, by Riley Testut: the iPhone files of it
https://github.com/rileytestut/MelonDSDeltaCore/tree/0a8a09a9416ba1c28abf00d4639f155915fb3c49
GNU Affero General Public License, version 3, as Delta is (https://github.com/rileytestut/Delta).
The license's text is TeleHawk's own LICENSE.md.
`);await writeFile('dist/third-party-notices.txt', notices.join('\n\n'));
