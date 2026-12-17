// Trusted HTML/SVG snippets for the HiLo cards, the HiLo logo and line icons.
// The card faces follow the Schmidt Spiele deck: white paper border, rounded
// coloured panel with a tone-on-tone labyrinth pattern and a bright centre,
// heavy white value with a soft drop shadow, and coloured corner values in
// large white cut-outs. The back is a near-black panel with a rainbow
// labyrinth and the chunky HiLo sticker logo. Everything is vector
// (SVG + HTML text). Card fields come from our own deck, never from user input.

import { Card, CardColor, formatCardValue } from './cards';

// ---------------------------------------------------------------------------
// Panel patterns (100 x 154 card coordinates, tone-on-tone, seamless tiles)
// ---------------------------------------------------------------------------

// Braided rectilinear mazes, generated once and kept as compact path data.
const RED_MAZE =
  'M16.5 0V5.5M27.5 0V5.5M33 0V5.5M16.5 5.5V11M22 5.5V11M27.5 5.5V11M38.5 5.5V11' +
  'M0 11V16.5M16.5 11V16.5M22 11V16.5M22 16.5V22M33 16.5V22M38.5 16.5V22' +
  'M16.5 22V27.5M27.5 22V27.5M33 22V27.5M38.5 22V27.5M5.5 27.5V33M16.5 27.5V33' +
  'M22 27.5V33M38.5 27.5V33M33 33V38.5M38.5 33V38.5' +
  'M0 0H5.5M11 0H16.5M5.5 5.5H11M5.5 11H11M27.5 11H33M0 16.5H5.5M5.5 16.5H11' +
  'M11 16.5H16.5M22 16.5H27.5M5.5 22H11M27.5 22H33M0 27.5H5.5M16.5 27.5H22' +
  'M27.5 27.5H33M5.5 33H11M11 33H16.5M16.5 33H22M22 33H27.5M33 33H38.5M33 38.5H38.5';

const YELLOW_MAZE =
  'M6.4 0V6.4M38.4 0V6.4M44.8 0V6.4M6.4 6.4V12.8M19.2 6.4V12.8M32 6.4V12.8' +
  'M6.4 12.8V19.2M12.8 12.8V19.2M19.2 12.8V19.2M25.6 12.8V19.2M38.4 12.8V19.2' +
  'M44.8 12.8V19.2M0 19.2V25.6M12.8 19.2V25.6M19.2 19.2V25.6M32 19.2V25.6' +
  'M38.4 19.2V25.6M6.4 25.6V32M19.2 25.6V32M32 25.6V32M44.8 25.6V32M0 32V38.4' +
  'M12.8 32V38.4M19.2 32V38.4M25.6 32V38.4M38.4 32V38.4M44.8 32V38.4M6.4 38.4V44.8' +
  'M38.4 38.4V44.8M19.2 0H25.6M25.6 0H32M32 0H38.4M6.4 6.4H12.8M12.8 6.4H19.2' +
  'M0 12.8H6.4M32 12.8H38.4M25.6 19.2H32M6.4 25.6H12.8M32 25.6H38.4M19.2 32H25.6' +
  'M38.4 32H44.8M12.8 38.4H19.2M25.6 38.4H32M38.4 38.4H44.8M0 44.8H6.4';

const GREEN_MAZE =
  'M5.25 0V5.25M21 0V5.25M36.75 0V5.25M42 0V5.25M5.25 5.25V10.5M10.5 5.25V10.5' +
  'M26.25 5.25V10.5M36.75 5.25V10.5M42 5.25V10.5M10.5 10.5V15.75M15.75 10.5V15.75' +
  'M31.5 10.5V15.75M36.75 10.5V15.75M0 15.75V21M5.25 15.75V21M15.75 15.75V21' +
  'M21 15.75V21M36.75 15.75V21M42 15.75V21M15.75 21V26.25M21 21V26.25M31.5 21V26.25' +
  'M36.75 21V26.25M42 21V26.25M5.25 26.25V31.5M21 26.25V31.5M26.25 26.25V31.5' +
  'M36.75 26.25V31.5M42 26.25V31.5M5.25 31.5V36.75M10.5 31.5V36.75M21 31.5V36.75' +
  'M36.75 31.5V36.75M42 31.5V36.75M10.5 36.75V42M36.75 36.75V42M42 36.75V42' +
  'M5.25 5.25H10.5M15.75 5.25H21M21 5.25H26.25M26.25 5.25H31.5M10.5 10.5H15.75' +
  'M26.25 10.5H31.5M31.5 10.5H36.75M10.5 15.75H15.75M31.5 15.75H36.75M36.75 15.75H42' +
  'M5.25 21H10.5M10.5 21H15.75M15.75 21H21M26.25 21H31.5M0 26.25H5.25M15.75 26.25H21' +
  'M21 26.25H26.25M31.5 26.25H36.75M5.25 31.5H10.5M21 31.5H26.25M31.5 31.5H36.75' +
  'M0 36.75H5.25M5.25 36.75H10.5M10.5 36.75H15.75M15.75 36.75H21M21 36.75H26.25' +
  'M26.25 36.75H31.5M31.5 36.75H36.75M36.75 36.75H42M0 42H5.25M15.75 42H21' +
  'M21 42H26.25M26.25 42H31.5M31.5 42H36.75M36.75 42H42';

// Square-spiral quadrant (27 x 27) used four times, rotated around the tile.
const PINK_SPIRAL =
  'M24.5 8.5V2.5H2.5V24.5H18.7V8.3H8.3V18.7H14.5V13H11.5V15.6';

// Nested corner brackets (one quadrant, 28 x 28), rotated four ways.
const LIME_BRACKET = 'M2 2V26H26M7.6 2V20.4H26M13.2 2V14.8H26';

// Hexagonal spiral motifs (honeycomb brick, six placements per seamless tile).
const NAVY_MOTIFS: string[] = [
  'M0 -12.6L10.91 -6.3L10.91 6.3L0 12.6L-10.91 6.3L-10.91 -6.3L-4.58 -9.95L-2.33 -5.06L0 -6.4L5.54 -3.2L5.54 3.2L0 6.4L-5.54 3.2L-5.54 -3.2',
  'M25.6 -12.6L36.51 -6.3L36.51 6.3L25.6 12.6L14.69 6.3L14.69 -6.3L21.02 -9.95L23.27 -5.06L25.6 -6.4L31.14 -3.2L31.14 3.2L25.6 6.4L20.06 3.2L20.06 -3.2',
  'M12.8 9.57L23.71 15.87L23.71 28.47L12.8 34.77L1.89 28.47L1.89 15.87L8.22 12.22L10.47 17.11L12.8 15.77L18.34 18.97L18.34 25.37L12.8 28.57L7.26 25.37L7.26 18.97',
  'M0 31.74L10.91 38.04L10.91 50.64L0 56.94L-10.91 50.64L-10.91 38.04L-4.58 34.39L-2.33 39.28L0 37.94L5.54 41.14L5.54 47.54L0 50.74L-5.54 47.54L-5.54 41.14',
  'M25.6 31.74L36.51 38.04L36.51 50.64L25.6 56.94L14.69 50.64L14.69 38.04L21.02 34.39L23.27 39.28L25.6 37.94L31.14 41.14L31.14 47.54L25.6 50.74L20.06 47.54L20.06 41.14',
  'M12.8 -34.77L23.71 -28.47L23.71 -15.87L12.8 -9.57L1.89 -15.87L1.89 -28.47L8.22 -32.12L10.47 -27.23L12.8 -28.57L18.34 -25.37L18.34 -18.97L12.8 -15.77L7.26 -18.97L7.26 -25.37',
];

// Orange: hexagonal wire/Y-junction network (six placements per tile).
const ORANGE_MOTIFS: string[] = [
  'M0 0L0 -10.2M0 0L8.83 5.1M0 0L-8.83 5.1M8.83 -5.1L8.83 5.1M0 10.2L-8.83 5.1M-8.83 -5.1L0 -10.2',
  'M17.67 0L17.67 -10.2M17.67 0L26.5 5.1M17.67 0L8.84 5.1M26.5 -5.1L26.5 5.1M17.67 10.2L8.84 5.1M8.84 -5.1L17.67 -10.2',
  'M8.84 15.3L8.84 5.1M8.84 15.3L17.67 20.4M8.84 15.3L0 20.4M17.67 10.2L17.67 20.4M8.84 25.5L0 20.4M0 10.2L8.84 5.1',
  'M0 30.6L0 20.4M0 30.6L8.83 35.7M0 30.6L-8.83 35.7M8.83 25.5L8.83 35.7M0 40.8L-8.83 35.7M-8.83 25.5L0 20.4',
  'M17.67 30.6L17.67 20.4M17.67 30.6L26.5 35.7M17.67 30.6L8.84 35.7M26.5 25.5L26.5 35.7M17.67 40.8L8.84 35.7M8.84 25.5L17.67 20.4',
  'M8.84 -15.3L8.84 -25.5M8.84 -15.3L17.67 -10.2M8.84 -15.3L0 -10.2M17.67 -20.4L17.67 -10.2M8.84 -5.1L0 -10.2M0 -20.4L8.84 -25.5',
];

// Back labyrinth: square maze that repeats seamlessly over the dark panel.
const BACK_MAZE =
  'M5.6 0V5.6M33.6 0V5.6M39.2 0V5.6M11.2 5.6V11.2M22.4 5.6V11.2M28 5.6V11.2' +
  'M39.2 5.6V11.2M11.2 11.2V16.8M16.8 11.2V16.8M22.4 11.2V16.8M33.6 11.2V16.8' +
  'M5.6 16.8V22.4M16.8 16.8V22.4M28 16.8V22.4M33.6 16.8V22.4M39.2 16.8V22.4' +
  'M5.6 22.4V28M22.4 22.4V28M28 22.4V28M33.6 22.4V28M11.2 28V33.6M16.8 28V33.6' +
  'M28 28V33.6M39.2 28V33.6M5.6 33.6V39.2M22.4 33.6V39.2M28 33.6V39.2' +
  'M5.6 5.6H11.2M16.8 5.6H22.4M11.2 11.2H16.8M28 11.2H33.6M0 16.8H5.6' +
  'M11.2 16.8H16.8M22.4 16.8H28M33.6 16.8H39.2M16.8 22.4H22.4M33.6 22.4H39.2' +
  'M0 28H5.6M11.2 28H16.8M22.4 28H28M5.6 33.6H11.2M16.8 33.6H22.4M33.6 33.6H39.2' +
  'M0 39.2H5.6M11.2 39.2H16.8M22.4 39.2H28M33.6 39.2H39.2';

const CARD_BASE: { [key in CardColor]: string } = {
  red: '#d51c20',
  orange: '#ef7a1c',
  yellow: '#f5b90f',
  lime: '#93c62b',
  green: '#0a8538',
  blue: '#0f85d0',
  navy: '#1c3b95',
  pink: '#d41b63',
};

function paths(list: string[]): string {
  let out = '';
  let i = 0;
  for (i = 0; i < list.length; i++) out += '<path d="' + list[i] + '"/>';
  return out;
}

function patternDef(color: CardColor): string {
  const id = 'hilo-p-' + color;
  let inner = '';
  if (color === 'red') {
    inner =
      '<pattern id="' + id + '" width="38.5" height="38.5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">' +
      '<path d="' + RED_MAZE + '" fill="none" stroke="#f24a3b" stroke-width="2.4" stroke-linecap="square"/>' +
      '</pattern>';
  } else if (color === 'orange') {
    inner =
      '<pattern id="' + id + '" width="17.67" height="30.6" patternUnits="userSpaceOnUse">' +
      '<g fill="none" stroke="#ffa63a" stroke-width="2.2" stroke-linejoin="round">' + paths(ORANGE_MOTIFS) + '</g>' +
      '</pattern>';
  } else if (color === 'yellow') {
    inner =
      '<pattern id="' + id + '" width="44.8" height="44.8" patternUnits="userSpaceOnUse">' +
      '<path d="' + YELLOW_MAZE + '" fill="none" stroke="#ffda55" stroke-width="3.5" stroke-linecap="square"/>' +
      '</pattern>';
  } else if (color === 'lime') {
    inner =
      '<pattern id="' + id + '" width="56" height="56" patternUnits="userSpaceOnUse">' +
      '<g fill="none" stroke="#c6ea66" stroke-width="3.2" stroke-linejoin="miter" stroke-linecap="butt">' +
      '<path d="' + LIME_BRACKET + '"/>' +
      '<path d="' + LIME_BRACKET + '" transform="translate(28 0) rotate(90 14 14)"/>' +
      '<path d="' + LIME_BRACKET + '" transform="translate(28 28) rotate(180 14 14)"/>' +
      '<path d="' + LIME_BRACKET + '" transform="translate(0 28) rotate(270 14 14)"/>' +
      '</g></pattern>';
  } else if (color === 'green') {
    inner =
      '<pattern id="' + id + '" width="42" height="42" patternUnits="userSpaceOnUse">' +
      '<path d="' + GREEN_MAZE + '" fill="none" stroke="#42bf6c" stroke-width="1.75" stroke-linecap="square"/>' +
      '</pattern>';
  } else if (color === 'blue') {
    inner =
      '<pattern id="' + id + '" width="20" height="20" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
      '<g fill="none" stroke="#69c9f2" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">' +
      '<path d="M0 3L5 8L10 3L15 8L20 3"/><path d="M0 13L5 18L10 13L15 18L20 13"/>' +
      '</g></pattern>';
  } else if (color === 'navy') {
    inner =
      '<pattern id="' + id + '" width="25.6" height="44.34" patternUnits="userSpaceOnUse">' +
      '<g fill="none" stroke="#4475dd" stroke-width="2.3" stroke-linejoin="round">' + paths(NAVY_MOTIFS) + '</g>' +
      '</pattern>';
  } else {
    inner =
      '<pattern id="' + id + '" width="54" height="54" patternUnits="userSpaceOnUse">' +
      '<g fill="none" stroke="#f25497" stroke-width="3" stroke-linejoin="miter">' +
      '<path d="' + PINK_SPIRAL + '"/>' +
      '<path d="' + PINK_SPIRAL + '" transform="translate(27 0) rotate(90 13.5 13.5)"/>' +
      '<path d="' + PINK_SPIRAL + '" transform="translate(27 27) rotate(180 13.5 13.5)"/>' +
      '<path d="' + PINK_SPIRAL + '" transform="translate(0 27) rotate(270 13.5 13.5)"/>' +
      '</g></pattern>';
  }
  return inner;
}

// ---------------------------------------------------------------------------
// HiLo sticker logo (viewBox 336 x 108)
// ---------------------------------------------------------------------------

const LOGO_FONT = 'Montserrat, Arial Black, Arial, sans-serif';
const LOGO_BOX = '<rect x="131" y="22" width="66" height="72" rx="12"/>';
const LOGO_UP = 'M152 28L168 49H160V67H144V49H136Z';
const LOGO_DOWN = 'M178 88L162 67H170V49H186V67H194Z';

function logoTemplate(mode: 'dark' | 'white' | 'color'): string {
  if (mode !== 'color') {
    const fill = mode === 'dark' ? '#1a1218' : '#fdfbf5';
    const sw = mode === 'dark' ? '16' : '11';
    return (
      '<g fill="' + fill + '" stroke="' + fill + '" stroke-width="' + sw + '" stroke-linejoin="round" stroke-linecap="round">' +
      '<text x="20" y="92" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-1.8">Hi</text>' +
      '<text x="204" y="92" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-2.8">Lo</text>' +
      LOGO_BOX +
      '<path d="' + LOGO_UP + '"/><path d="' + LOGO_DOWN + '"/>' +
      '</g>'
    );
  }
  return (
    '<text x="20" y="92" fill="url(#hilo-grad-hi)" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-1.8">Hi</text>' +
    '<text x="204" y="92" fill="url(#hilo-grad-lo)" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-2.8">Lo</text>' +
    '<rect x="131" y="22" width="66" height="72" rx="12" fill="url(#hilo-grad-box)"/>' +
    '<path d="' + LOGO_UP + '" fill="url(#hilo-grad-up)" stroke="#fdfbf5" stroke-width="2.6" stroke-linejoin="round"/>' +
    '<path d="' + LOGO_DOWN + '" fill="url(#hilo-grad-down)" stroke="#fdfbf5" stroke-width="2.6" stroke-linejoin="round"/>'
  );
}

/** Hidden SVG sprite with all card patterns, the card back and the HiLo logo. */
export function cardSpriteHtml(): string {
  let patterns = '';
  const colors: CardColor[] = ['red', 'orange', 'yellow', 'lime', 'green', 'blue', 'navy', 'pink'];
  let i = 0;
  for (i = 0; i < colors.length; i++) patterns += patternDef(colors[i]);
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="0" height="0" focusable="false" aria-hidden="true">' +
    '<defs>' +
    patterns +
    // Shared light: bright centre, deeper rim (as on the printed panels).
    '<radialGradient id="hilo-glow" cx="50%" cy="48%" r="64%">' +
    '<stop offset="0" stop-color="#ffffff" stop-opacity="0.19"/>' +
    '<stop offset="0.55" stop-color="#ffffff" stop-opacity="0.05"/>' +
    '<stop offset="1" stop-color="#ffffff" stop-opacity="0"/>' +
    '</radialGradient>' +
    '<radialGradient id="hilo-vignette" cx="50%" cy="50%" r="72%">' +
    '<stop offset="0.5" stop-color="#000000" stop-opacity="0"/>' +
    '<stop offset="1" stop-color="#000000" stop-opacity="0.23"/>' +
    '</radialGradient>' +
    '<radialGradient id="hilo-sheen" cx="32%" cy="24%" r="70%">' +
    '<stop offset="0" stop-color="#ffffff" stop-opacity="0.08"/>' +
    '<stop offset="0.5" stop-color="#ffffff" stop-opacity="0.02"/>' +
    '<stop offset="1" stop-color="#ffffff" stop-opacity="0"/>' +
    '</radialGradient>' +
    // Card back: dark panel, rainbow maze, rainbow logo gradients.
    '<linearGradient id="hilo-back-base" gradientUnits="userSpaceOnUse" x1="0" y1="5.2" x2="0" y2="148.8">' +
    '<stop offset="0" stop-color="#1b181e"/>' +
    '<stop offset="1" stop-color="#100d13"/>' +
    '</linearGradient>' +
    '<linearGradient id="hilo-back-rain" gradientUnits="userSpaceOnUse" x1="0" y1="5.2" x2="0" y2="148.8">' +
    '<stop offset="0" stop-color="#f45224"/>' +
    '<stop offset="0.1" stop-color="#f7701b"/>' +
    '<stop offset="0.22" stop-color="#f0a51b"/>' +
    '<stop offset="0.34" stop-color="#e4c928"/>' +
    '<stop offset="0.45" stop-color="#74c63a"/>' +
    '<stop offset="0.55" stop-color="#20b597"/>' +
    '<stop offset="0.65" stop-color="#178fd2"/>' +
    '<stop offset="0.76" stop-color="#3257dd"/>' +
    '<stop offset="0.87" stop-color="#7b40d6"/>' +
    '<stop offset="1" stop-color="#cb3fae"/>' +
    '</linearGradient>' +
    '<pattern id="hilo-back-maze" width="39.2" height="39.2" patternUnits="userSpaceOnUse">' +
    '<path d="' + BACK_MAZE + '" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="square"/>' +
    '</pattern>' +
    '<mask id="hilo-back-mask" maskUnits="userSpaceOnUse" x="5.2" y="5.2" width="89.6" height="143.6">' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" fill="url(#hilo-back-maze)"/>' +
    '</mask>' +
    '<clipPath id="hilo-back-clip"><rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2"/></clipPath>' +
    '<linearGradient id="hilo-grad-hi" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#ffb01f"/>' +
    '<stop offset="0.28" stop-color="#ffe52e"/>' +
    '<stop offset="0.7" stop-color="#d9e42e"/>' +
    '<stop offset="1" stop-color="#8fd020"/>' +
    '</linearGradient>' +
    '<linearGradient id="hilo-grad-lo" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#8a45d6"/>' +
    '<stop offset="0.45" stop-color="#c03cc0"/>' +
    '<stop offset="0.75" stop-color="#e62b9c"/>' +
    '<stop offset="1" stop-color="#ff4fa0"/>' +
    '</linearGradient>' +
    '<linearGradient id="hilo-grad-up" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#ffe838"/>' +
    '<stop offset="1" stop-color="#8fd224"/>' +
    '</linearGradient>' +
    '<linearGradient id="hilo-grad-down" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#ff57ad"/>' +
    '<stop offset="1" stop-color="#9a3bd4"/>' +
    '</linearGradient>' +
    '<linearGradient id="hilo-grad-box" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#221b25"/>' +
    '<stop offset="1" stop-color="#100d14"/>' +
    '</linearGradient>' +
    '<g id="hilo-logo-art">' +
    '<g transform="translate(2.5 4.5)" opacity="0.55">' + logoTemplate('dark') + '</g>' +
    logoTemplate('dark') +
    logoTemplate('white') +
    logoTemplate('color') +
    '</g>' +
    '<g id="hilo-back-art">' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="url(#hilo-back-base)"/>' +
    '<g clip-path="url(#hilo-back-clip)">' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" fill="url(#hilo-back-rain)" mask="url(#hilo-back-mask)"/>' +
    '</g>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="none" stroke="#000000" stroke-opacity="0.55" stroke-width="0.8"/>' +
    '<rect x="6" y="6" width="88" height="142" rx="3.6" fill="none" stroke="#ffffff" stroke-opacity="0.06" stroke-width="0.6"/>' +
    '<use xlink:href="#hilo-logo-art" transform="translate(8.4 60.5) scale(0.2476)"/>' +
    '</g>' +
    '</defs>' +
    '</svg>'
  );
}

/** Adds the shared SVG sprite once per document. Call before rendering cards. */
export function ensureCardSprite(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('hilo-card-sprite')) return;
  const holder = document.createElement('div');
  holder.id = 'hilo-card-sprite';
  holder.setAttribute('aria-hidden', 'true');
  holder.style.position = 'absolute';
  holder.style.width = '0';
  holder.style.height = '0';
  holder.style.overflow = 'hidden';
  holder.innerHTML = cardSpriteHtml();
  document.body.appendChild(holder);
}

export function cardFrontHtml(card: Card): string {
  const v = formatCardValue(card.value);
  const wide = v.length > 1 ? ' is-wide' : '';
  return (
    '<div class="card-face card-front color-' + card.color + '">' +
    '<svg class="cf-art" viewBox="0 0 100 154" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="' + CARD_BASE[card.color] + '"/>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="url(#hilo-p-' + card.color + ')"/>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="url(#hilo-glow)"/>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="url(#hilo-sheen)"/>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="url(#hilo-vignette)"/>' +
    '<path d="M5.2 5.2H37.2V27.8Q37.2 39 26 39H5.2Z" fill="#fbf9f4"/>' +
    '<path d="M94.8 148.8H62.8V126.2Q62.8 115 74 115H94.8Z" fill="#fbf9f4"/>' +
    '<rect x="5.2" y="5.2" width="89.6" height="143.6" rx="4.2" fill="none" stroke="#000000" stroke-opacity="0.12" stroke-width="0.7"/>' +
    '</svg>' +
    '<span class="cf-big' + wide + '">' + v + '</span>' +
    '<span class="cf-corner cf-tl' + wide + '">' + v + '</span>' +
    '<span class="cf-corner cf-br' + wide + '">' + v + '</span>' +
    '</div>'
  );
}

export function cardBackHtml(): string {
  return (
    '<div class="card-face card-back">' +
    '<svg class="cb-art" viewBox="0 0 100 154" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
    '<use xlink:href="#hilo-back-art"/>' +
    '</svg>' +
    '</div>'
  );
}

/** Inner HTML for a .card element. Pass a card to include its front face. */
export function cardInnerHtml(card?: Card | null): string {
  return '<div class="card-inner">' + cardBackHtml() + (card ? cardFrontHtml(card) : '') + '</div>';
}

/** A complete .card element as HTML. faceUp is ignored when card is missing. */
export function cardHtml(card: Card | null | undefined, faceUp: boolean, extraClass?: string): string {
  return (
    '<div class="card' + (faceUp && card ? ' is-faceup' : '') + (extraClass ? ' ' + extraClass : '') + '">' +
    cardInnerHtml(card) +
    '</div>'
  );
}

// Line icons (20px grid, 1.6 stroke) for buttons and status rows.
const ICON_PATHS: { [key: string]: string } = {
  users:
    '<path d="M14.5 19v-1.6a3.2 3.2 0 0 0-3.2-3.2H6.2A3.2 3.2 0 0 0 3 17.4V19"/><circle cx="8.7" cy="7" r="3.2"/><path d="M17 4.2a3.2 3.2 0 0 1 0 6.2M20 19v-1.6a3.2 3.2 0 0 0-2.4-3.1"/>',
  qr: '<rect x="3" y="3" width="6.5" height="6.5" rx="1"/><rect x="14.5" y="3" width="6.5" height="6.5" rx="1"/><rect x="3" y="14.5" width="6.5" height="6.5" rx="1"/><path d="M14.5 14.5h2.5v2.5h-2.5zM18.5 18.5H21V21h-2.5zM14.5 20.5h1.5M20.5 14.5V17"/>',
  soundOn:
    '<path d="M4 9.5v5h3.2l4.3 3.6V5.9L7.2 9.5H4z"/><path d="M15 9a4.2 4.2 0 0 1 0 6M17.6 6.4a7.8 7.8 0 0 1 0 11.2"/>',
  soundOff:
    '<path d="M4 9.5v5h3.2l4.3 3.6V5.9L7.2 9.5H4z"/><path d="M15.2 9.4l4.6 5.2M19.8 9.4l-4.6 5.2"/>',
  fullscreen:
    '<path d="M3.5 8V3.5H8M12 3.5h4.5V8M16.5 12v4.5H12M8 16.5H3.5V12"/>',
  expandOff:
    '<path d="M8 3.5V8H3.5M16.5 8H12V3.5M12 16.5V12h4.5M3.5 12H8v4.5"/>',
  arrowRight: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  arrowUp: '<path d="M12 20V5M6 11l6-6 6 6"/>',
  arrowLeft: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
  check: '<path d="M4.5 12.5l4.8 4.8L19.5 7"/>',
  x: '<path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/>',
  rotate:
    '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/>',
  stack:
    '<path d="M12 3 3 7.5 12 12l9-4.5L12 3z"/><path d="M3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
  discard:
    '<rect x="5" y="3.5" width="11" height="14" rx="1.6"/><path d="M8.5 3.5V2.5h4v1M8 8h5M8 11.5h5M19 8v11.5h-9"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  swap: '<path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"/>',
  crown: '<path d="M3.5 8.5 8 12l4-7 4 7 4.5-3.5L19 18.5H5L3.5 8.5z"/><path d="M5.5 21h13"/>',
  offline: '<path d="M3 3l18 18M8.5 15.5a5 5 0 0 1 7 0M5.2 12.2a10 10 0 0 1 3.2-2.1M18.8 12.2a10 10 0 0 0-3.2-2.1M2 8.8a14.5 14.5 0 0 1 4-2.5M22 8.8a14.5 14.5 0 0 0-9.7-3.3"/><circle cx="12" cy="19" r="0.8" fill="currentColor"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.2"/>',
  card: '<rect x="6" y="3.5" width="12" height="17" rx="2"/><path d="M12 8v8M8.5 12h7"/>',
  bell: '<path d="M6 9.5a6 6 0 0 1 12 0c0 4 1.6 5.6 2.2 6.2H3.8C4.4 15.1 6 13.5 6 9.5z"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M17.7 6.3l-2.5 2.5M8.8 15.2l-2.5 2.5"/>',
  arrowsH: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  arrowsV: '<path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/>',
};

export function iconSvg(name: string, className?: string): string {
  const path = ICON_PATHS[name] || ICON_PATHS.info;
  return (
    '<svg class="icon' + (className ? ' ' + className : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    path +
    '</svg>'
  );
}

/** The real HiLo sticker logo as inline SVG (uses the shared sprite). */
export function brandMarkHtml(): string {
  return (
    '<span class="brand-logo" aria-hidden="true">' +
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 336 108" focusable="false">' +
    '<use xlink:href="#hilo-logo-art"/>' +
    '</svg>' +
    '</span>'
  );
}

// Monochrome silhouette layers for the large, tone-on-tone felt embossing.
function logoDebossShapes(color: string, arrowColor: string): string {
  return (
    '<g fill="' + color + '" stroke="' + color + '" stroke-width="11" stroke-linejoin="round" stroke-linecap="round">' +
    '<text x="20" y="92" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-1.8">Hi</text>' +
    '<text x="204" y="92" font-family="' + LOGO_FONT + '" font-weight="900" font-style="italic" font-size="88" letter-spacing="-2.8">Lo</text>' +
    '<rect x="131" y="22" width="66" height="72" rx="12" fill="' + arrowColor + '" stroke-width="4"/>' +
    '<path d="' + LOGO_UP + '" fill="' + color + '" stroke="none"/>' +
    '<path d="' + LOGO_DOWN + '" fill="' + color + '" stroke="none"/>' +
    '</g>'
  );
}

/**
 * Huge HiLo logo pressed into the green felt: no extra layout space, no colour.
 * Dark upper-left edge, soft lower-right highlight and a slightly deeper body
 * make it read as an embossing/debossing in the table cloth.
 */
export function feltLogoHtml(): string {
  return (
    '<svg class="felt-logo-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 336 108" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">' +
    '<g transform="translate(1.6 2.1)" opacity="0.17">' + logoDebossShapes('#4d8d75', '#5b9a82') + '</g>' +
    '<g transform="translate(-1.4 -1.7)" opacity="0.22">' + logoDebossShapes('#02140e', '#031811') + '</g>' +
    '<g opacity="0.24">' + logoDebossShapes('#0b3024', '#1c5140') + '</g>' +
    '</svg>'
  );
}
