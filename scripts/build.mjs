// Build script for both clients:
//  - TV: ES5 classic scripts (tv.js + ES5-transpiled PeerJS 1.3.2) and Chrome-56-safe CSS
//  - Phone: modern JS/CSS
//  - static output in dist/, ready for GitHub Pages / Cloudflare Pages

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';
import * as babel from '@babel/core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const assets = path.join(dist, 'assets');
const fontsOut = path.join(assets, 'fonts');

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function mkdir(p) { fs.mkdirSync(p, { recursive: true }); }
function read(p) { return fs.readFileSync(p, 'utf8'); }

async function buildPeerJsEs5() {
  const peerSrc = read(path.join(root, 'node_modules/peerjs/dist/peerjs.js'));
  const transformed = babel.transformSync(peerSrc, {
    filename: 'peerjs.js',
    presets: [['@babel/preset-env', { targets: { ie: '11' }, modules: false }]],
    sourceType: 'script',
    comments: false,
    compact: false,
  });
  if (!transformed || !transformed.code) throw new Error('Babel did not return code for PeerJS');
  // Minify the already-ES5 code without lowering syntax further.
  const min = await transform(transformed.code, {
    loader: 'js',
    minify: true,
    target: 'es5',
    legalComments: 'none',
  });
  if (min.warnings.length) console.warn('[peerjs] warnings:', min.warnings);
  const banner = '/*! PeerJS 1.3.2 (MIT) - transpiled to ES5 for Chromium 56 / Tizen 4 */\n';
  fs.writeFileSync(path.join(assets, 'peerjs.js'), banner + min.code);
  console.log('  peerjs.js  ' + ((banner.length + min.code.length) / 1024).toFixed(1) + ' KB');
}

async function buildCss(name, files, target) {
  const css = files.map(function (f) { return read(path.join(root, f)); }).join('\n');
  const res = await transform(css, { loader: 'css', minify: true, target: target, legalComments: 'none' });
  if (res.warnings.length) console.warn('[' + name + '] CSS warnings:', res.warnings);
  fs.writeFileSync(path.join(assets, name + '.css'), res.code);
  console.log('  ' + name + '.css  ' + (res.code.length / 1024).toFixed(1) + ' KB');
}

async function buildJs(name, entry, target) {
  const outfile = path.join(assets, name + '.js');
  // esbuild bundles and minifies. For the TV bundle, esbuild first emits
  // modern JS and Babel lowers all syntax (let/const, arrows, spread, …)
  // to ES5; esbuild then minifies the ES5 result without further lowering.
  const res = await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: 'iife',
    target: [target === 'es5' ? 'es2019' : target],
    minify: target !== 'es5',
    write: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  let code = res.outputFiles[0].text;
  if (target === 'es5') {
    const lowered = babel.transformSync(code, {
      filename: name + '.js',
      presets: [['@babel/preset-env', { targets: { ie: '11' }, modules: false }]],
      sourceType: 'script',
      comments: false,
      compact: false,
    });
    if (!lowered || !lowered.code) throw new Error('Babel did not return code for ' + name);
    const min = await transform(lowered.code, {
      loader: 'js',
      minify: true,
      target: 'es5',
      legalComments: 'none',
    });
    if (min.warnings.length) console.warn('[' + name + '] warnings:', min.warnings);
    code = min.code;
  }
  fs.writeFileSync(outfile, code);
  console.log('  ' + name + '.js  ' + (Buffer.byteLength(code) / 1024).toFixed(1) + ' KB');
}

function copyFile(from, to) {
  fs.copyFileSync(path.join(root, from), path.join(root, to));
}

async function main() {
  rmrf(dist);
  mkdir(assets);
  mkdir(fontsOut);

  console.log('Baue HiLo …');

  // PeerJS 1.3.2 -> ES5 classic script (defines window.Peer)
  await buildPeerJsEs5();

  // Fonts (static weights; no variable fonts on Chromium 56)
  const fontFiles = [
    ['node_modules/@fontsource/fraunces/files/fraunces-latin-600-normal.woff2', 'fraunces-600.woff2'],
    ['node_modules/@fontsource/fraunces/files/fraunces-latin-700-normal.woff2', 'fraunces-700.woff2'],
    ['node_modules/@fontsource/instrument-sans/files/instrument-sans-latin-400-normal.woff2', 'instrument-sans-400.woff2'],
    ['node_modules/@fontsource/instrument-sans/files/instrument-sans-latin-500-normal.woff2', 'instrument-sans-500.woff2'],
    ['node_modules/@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff2', 'instrument-sans-600.woff2'],
    ['node_modules/@fontsource/instrument-sans/files/instrument-sans-latin-700-normal.woff2', 'instrument-sans-700.woff2'],
    ['node_modules/@fontsource/montserrat/files/montserrat-latin-700-normal.woff2', 'montserrat-700.woff2'],
    ['node_modules/@fontsource/montserrat/files/montserrat-latin-800-normal.woff2', 'montserrat-800.woff2'],
    ['node_modules/@fontsource/montserrat/files/montserrat-latin-900-italic.woff2', 'montserrat-900-italic.woff2'],
  ];
  fontFiles.forEach(function (pair) {
    fs.copyFileSync(path.join(root, pair[0]), path.join(fontsOut, pair[1]));
  });
  console.log('  fonts      ' + fontFiles.length + ' Dateien');

  // Clients
  await buildJs('tv', 'src/tv/main.ts', 'es5');
  await buildJs('phone', 'src/phone/main.ts', 'es2018');

  // Styles
  await buildCss('tv', ['src/shared/card.css', 'src/tv/tv.css'], ['chrome49']);
  await buildCss('phone', ['src/shared/card.css', 'src/phone/phone.css'], ['chrome80']);

  // HTML
  copyFile('src/tv/index.html', 'dist/index.html');
  copyFile('src/phone/index.html', 'dist/join.html');
  copyFile('public/favicon.svg', 'dist/favicon.svg');
  if (fs.existsSync(path.join(root, 'public'))) {
    fs.readdirSync(path.join(root, 'public')).forEach(function (name) {
      if (name === 'favicon.svg') return;
      const src = path.join(root, 'public', name);
      const dst = path.join(dist, name);
      if (fs.statSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true });
      else fs.copyFileSync(src, dst);
    });
  }

  // Small build marker for tests and support.
  fs.writeFileSync(path.join(dist, 'build-info.json'), JSON.stringify({
    name: 'hilo-living-room',
    builtAt: new Date().toISOString(),
    peerjs: '1.3.2-es5',
  }, null, 2));

  console.log('Fertig. Statische Ausgabe in dist/');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});
