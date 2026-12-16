// Compatibility check for the TV bundle:
//  - tv.js and peerjs.js must parse as strict ES5 (acorn ecmaVersion 5)
//  - tv.js must not use post-Chromium-56 built-ins or syntax
//  - tv.css must not use CSS features that Chromium 56 (Tizen 4) lacks
//  - dist/index.html must only load classic scripts (no ES modules)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const lines = [];
let failed = 0;

function log(s) { lines.push(s); console.log(s); }
function pass(s) { log('  OK   ' + s); }
function fail(s) { failed++; log('  FAIL ' + s); }

function parseEs5(rel) {
  const full = path.join(dist, rel);
  const code = fs.readFileSync(full, 'utf8');
  try {
    acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' });
    pass(rel + ': gültige ES5-Syntax (' + (code.length / 1024).toFixed(1) + ' KB)');
    return code;
  } catch (e) {
    fail(rel + ': keine ES5-Syntax: ' + e.message);
    return code;
  }
}

log('ES5-/Tizen-4-Prüfung für den TV-Client');
log('Datum: ' + new Date().toISOString());
log('');

log('1) JavaScript-Syntax (acorn, ecmaVersion 5, classic script)');
if (!fs.existsSync(path.join(dist, 'assets/tv.js'))) {
  fail('dist/assets/tv.js fehlt – zuerst npm run build ausführen');
  process.exit(1);
}
const tvCode = parseEs5('assets/tv.js');
parseEs5('assets/peerjs.js');

log('');
log('2) Verbotene moderne Syntax im TV-Bundle (zusätzlich zur ES5-Prüfung)');
const syntaxPatterns = [
  { re: /\?\./, name: 'optional chaining (?.)' },
  { re: /\?\?/, name: 'nullish coalescing (??)' },
  { re: /\basync\s+function\b|\basync\s*\(/, name: 'async function' },
  { re: /\bawait\b/, name: 'await' },
  { re: /`/, name: 'template literal' },
  { re: /=>/, name: 'arrow function' },
  { re: /\bclass\s+[A-Za-z_$]/, name: 'class' },
  { re: /\b(let|const)\s+[A-Za-z_$]/, name: 'let/const' },
  { re: /\.\.\./, name: 'spread/rest' },
  { re: /\bimport\s*\(/, name: 'dynamic import' },
];
let syntaxHits = 0;
syntaxPatterns.forEach(function (p) {
  if (p.re.test(tvCode)) {
    syntaxHits++;
    fail('tv.js enthält ' + p.name);
  }
});
if (syntaxHits === 0) pass('keine verbotene moderne Syntax in tv.js');

log('');
log('3) Moderne Browser-APIs im TV-Bundle (nicht in Chromium 56)');
const apiPatterns = [
  { re: /\bObject\.fromEntries\b/, name: 'Object.fromEntries (Chrome 73)' },
  { re: /\bObject\.hasOwn\b/, name: 'Object.hasOwn (Chrome 93)' },
  { re: /\bstructuredClone\b/, name: 'structuredClone (Chrome 98)' },
  { re: /\.replaceAll\s*\(/, name: 'String.replaceAll (Chrome 85)' },
  { re: /\.flatMap\s*\(/, name: 'Array.flatMap (Chrome 69)' },
  { re: /\.flat\s*\(/, name: 'Array.flat (Chrome 69)' },
  { re: /\bPromise\.any\b/, name: 'Promise.any (Chrome 85)' },
  { re: /\bPromise\.allSettled\b/, name: 'Promise.allSettled (Chrome 76)' },
  { re: /\.at\s*\(/, name: 'Array/String.at (Chrome 92)' },
  { re: /\bIntl\.Segmenter\b/, name: 'Intl.Segmenter (Chrome 87)' },
  { re: /\bglobalThis\b/, name: 'globalThis (Chrome 71)' },
  { re: /\bqueueMicrotask\b/, name: 'queueMicrotask (Chrome 71)' },
  { re: /\bResizeObserver\b/, name: 'ResizeObserver (Chrome 64)' },
  { re: /\.replaceChildren\s*\(/, name: 'Element.replaceChildren (Chrome 86)' },
];
let apiHits = 0;
apiPatterns.forEach(function (p) {
  if (p.re.test(tvCode)) {
    apiHits++;
    fail('tv.js nutzt ' + p.name);
  }
});
if (apiHits === 0) pass('keine modernen APIs ohne Fallback in tv.js');

log('');
log('4) CSS-Eigenschaften im TV-Stylesheet (Chromium 56)');
const cssPath = path.join(dist, 'assets/tv.css');
if (!fs.existsSync(cssPath)) {
  fail('dist/assets/tv.css fehlt');
} else {
  const css = fs.readFileSync(cssPath, 'utf8');
  const cssPatterns = [
    { re: /display\s*:\s*grid\b/, name: 'CSS Grid' },
    { re: /(^|[;{])\s*(row-|column-)?gap\s*:/, name: 'gap in Flex/Grid (Chrome 84)' },
    { re: /\bclamp\s*\(/, name: 'clamp() (Chrome 79)' },
    { re: /\b(min|max|minmax)\s*\(/, name: 'CSS min()/max()/minmax() (Chrome 79)' },
    { re: /aspect-ratio\s*:/, name: 'aspect-ratio (Chrome 88)' },
    { re: /backdrop-filter\s*:/, name: 'backdrop-filter (Chrome 76)' },
    { re: /(^|[;{])\s*inset\s*:/, name: 'inset shorthand (Chrome 87)' },
    { re: /position\s*:\s*sticky\b/, name: 'position: sticky (Chrome 56 ok, aber auf Tizen unsicher)' },
    { re: /@container\b/, name: 'Container Queries (Chrome 105)' },
    { re: /:is\s*\(|:where\s*\(/, name: ':is()/:where() (Chrome 88)' },
    { re: /color-mix\s*\(/, name: 'color-mix() (Chrome 111)' },
    { re: /:focus-visible\b/, name: ':focus-visible (Chrome 86)' },
    { re: /overscroll-behavior\s*:/, name: 'overscroll-behavior (Chrome 63)' },
    { re: /\btext-wrap\s*:/, name: 'text-wrap (Chrome 114)' },
  ];
  let cssHits = 0;
  cssPatterns.forEach(function (p) {
    if (p.re.test(css)) {
      cssHits++;
      fail('tv.css nutzt ' + p.name);
    }
  });
  if (cssHits === 0) pass('kein CSS Grid, kein Flex-gap, kein clamp(), kein backdrop-filter, kein sticky');
}

log('');
log('5) HTML: klassische Scripts, keine ES-Module');
const htmlPath = path.join(dist, 'index.html');
if (!fs.existsSync(htmlPath)) {
  fail('dist/index.html fehlt');
} else {
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (/type\s*=\s*["']module["']/i.test(html)) fail('index.html enthält type="module"');
  else pass('keine ES-Module in index.html');
  const scripts = [];
  const re = /<script\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(html)) !== null) scripts.push(m[1].trim());
  const external = scripts.filter(function (s) { return /src\s*=/.test(s); }).length;
  if (external >= 2 && scripts.every(function (s) { return !/type\s*=\s*["']module["']/i.test(s); })) {
    pass(scripts.length + ' klassische Script-Tags (peerjs.js vor tv.js)');
  } else {
    fail('Script-Tags in index.html prüfen: ' + JSON.stringify(scripts));
  }
  const peerIdx = html.indexOf('assets/peerjs.js');
  const tvIdx = html.indexOf('assets/tv.js');
  if (peerIdx >= 0 && tvIdx > peerIdx) pass('peerjs.js wird vor tv.js geladen');
  else fail('peerjs.js muss vor tv.js geladen werden');
}

log('');
log(failed === 0 ? 'ERGEBNIS: BESTANDEN – TV-Client ist ES5- und Tizen-4-tauglich.' : 'ERGEBNIS: ' + failed + ' Prüfung(en) fehlgeschlagen.');
try {
  fs.writeFileSync(path.join(dist, 'es5-report.txt'), lines.join('\n') + '\n');
} catch (e) { /* ignore */ }
process.exit(failed === 0 ? 0 : 1);
