// Glücksrad (wheel of fortune) for the round starter. Pure string/SVG helpers
// shared by the TV and the phones so both show the same wheel, the same
// player colours and the same names. No DOM access, ES5-safe output.

/** One distinct felt/jewel colour per seat (2-6 players). */
export const WHEEL_COLORS: string[] = [
  '#a8322a', // crimson
  '#1f6e58', // emerald
  '#2c5c9c', // royal blue
  '#b8791d', // amber
  '#6f4383', // plum
  '#1f7f86', // teal
];

export function wheelColorForSeat(seat: number): string {
  const n = WHEEL_COLORS.length;
  const idx = ((Math.floor(seat) % n) + n) % n;
  return WHEEL_COLORS[idx];
}

/**
 * Clockwise rotation (degrees) that brings segment `winnerIndex` of `count`
 * under the pointer at the top. `turns` full turns are added before the
 * landing; `jitter` (degrees, within +-segment/2) shifts the rest position
 * inside the winning segment.
 */
export function wheelRotationFor(winnerIndex: number, count: number, turns: number, jitter: number): number {
  const seg = 360 / count;
  const center = winnerIndex * seg + seg / 2;
  return turns * 360 + (360 - center) + jitter;
}

/**
 * Signed angle (degrees, -180..180) between the pointer at the top and the
 * centre of segment `winnerIndex` after rotating the wheel by `rotation`.
 * 0 = dead centre, |value| < segment/2 = pointer is inside the segment.
 */
export function wheelPointerOffset(rotation: number, winnerIndex: number, count: number): number {
  const seg = 360 / count;
  const center = winnerIndex * seg + seg / 2;
  let a = (center + rotation) % 360;
  if (a > 180) a -= 360;
  if (a < -180) a += 360;
  return a;
}

function escSvg(value: string): string {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

function polar(radius: number, angleDeg: number): { x: number; y: number } {
  // Angle measured clockwise from the top (12 o'clock).
  const rad = (angleDeg * Math.PI) / 180;
  return { x: radius * Math.sin(rad), y: -radius * Math.cos(rad) };
}

function segmentPath(index: number, count: number, radius: number): string {
  const seg = 360 / count;
  const a0 = index * seg;
  const a1 = (index + 1) * seg;
  const p0 = polar(radius, a0);
  const p1 = polar(radius, a1);
  const large = seg > 180 ? 1 : 0;
  return (
    'M 0 0 L ' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2) +
    ' A ' + String(radius) + ' ' + String(radius) + ' 0 ' + String(large) + ' 1 ' +
    p1.x.toFixed(2) + ' ' + p1.y.toFixed(2) + ' Z'
  );
}

export interface WheelSvgOptions {
  /** Highlight this segment as the winner (glow overlay path). */
  winnerIndex?: number;
  /** Final resting rotation (degrees): orients labels upright at rest. */
  rotation?: number;
  /** Prefix for gradient ids so several wheels can live in one document. */
  idPrefix?: string;
}

/**
 * Builds the wheel SVG (viewBox -300 -300 600 600). The caller rotates the
 * wrapping element; the SVG itself is static. Segment i belongs to names[i]
 * and uses the colour of seat i.
 */
export function buildWheelSvg(names: string[], opts?: WheelSvgOptions): string {
  const count = Math.max(2, names.length);
  const seg = 360 / count;
  const prefix = (opts && opts.idPrefix) || 'wheel';
  const winnerIndex = opts && typeof opts.winnerIndex === 'number' ? opts.winnerIndex : -1;
  const restRotation = opts && typeof opts.rotation === 'number' && isFinite(opts.rotation) ? opts.rotation : 0;
  const R_SEG = 274;
  const R_RIM = 286;
  const R_LABEL = 168;

  let defs =
    '<defs>' +
    '<linearGradient id="' + prefix + '-brass" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#f9e3a8"></stop>' +
    '<stop offset="0.28" stop-color="#d9a94a"></stop>' +
    '<stop offset="0.52" stop-color="#8a5f1f"></stop>' +
    '<stop offset="0.74" stop-color="#e7bd63"></stop>' +
    '<stop offset="1" stop-color="#7a5219"></stop>' +
    '</linearGradient>' +
    '<radialGradient id="' + prefix + '-shade" cx="0.5" cy="0.5" r="0.5">' +
    '<stop offset="0" stop-color="#ffffff" stop-opacity="0.08"></stop>' +
    '<stop offset="0.58" stop-color="#000000" stop-opacity="0"></stop>' +
    '<stop offset="1" stop-color="#000000" stop-opacity="0.46"></stop>' +
    '</radialGradient>' +
    '<radialGradient id="' + prefix + '-win" cx="0.5" cy="0.5" r="0.5">' +
    '<stop offset="0" stop-color="#fff6d2" stop-opacity="0.95"></stop>' +
    '<stop offset="0.7" stop-color="#ffe7a3" stop-opacity="0.55"></stop>' +
    '<stop offset="1" stop-color="#ffd77a" stop-opacity="0.25"></stop>' +
    '</radialGradient>' +
    '</defs>';

  let segs = '';
  let wins = '';
  let dividers = '';
  let labels = '';
  let i = 0;
  for (i = 0; i < count; i++) {
    const d = segmentPath(i, count, R_SEG);
    const color = wheelColorForSeat(i);
    segs += '<path class="wheel-seg" data-seg="' + String(i) + '" d="' + d + '" fill="' + color + '" stroke="rgba(16,9,4,0.55)" stroke-width="2"></path>';
    if (i === winnerIndex) {
      wins += '<path class="wheel-seg-win" data-seg="' + String(i) + '" d="' + d + '" fill="url(#' + prefix + '-win)"></path>';
    }
    const edge = polar(R_SEG - 4, i * seg);
    const inner = polar(66, i * seg);
    dividers +=
      '<line x1="' + inner.x.toFixed(2) + '" y1="' + inner.y.toFixed(2) + '" x2="' + edge.x.toFixed(2) + '" y2="' + edge.y.toFixed(2) +
      '" stroke="url(#' + prefix + '-brass)" stroke-width="5" stroke-linecap="round"></line>';

    const rawName = String(names[i] == null ? '' : names[i]);
    const len = Math.max(1, rawName.length);
    const maxFont = count <= 2 ? 34 : (count === 3 ? 31 : (count === 4 ? 29 : 26));
    let fs = Math.min(maxFont, 184 / (len * 0.56));
    if (fs < 12) fs = 12;
    fs = Math.round(fs * 10) / 10;
    const mid = (i + 0.5) * seg;
    // Flip labels that would sit upside down at the final rest position, so
    // every name is easy to read when the wheel stops (and while it turns).
    let restAngle = (mid + restRotation - 90) % 360;
    if (restAngle < 0) restAngle += 360;
    const flip = restAngle > 90 && restAngle < 270;
    const tf = 'rotate(' + (mid - 90).toFixed(2) + ') translate(' + String(R_LABEL) + ' 0)' + (flip ? ' rotate(180)' : '');
    const safe = escSvg(rawName);
    labels +=
      '<g transform="' + tf + '">' +
      '<text class="wheel-label-shadow" x="0" y="0" dy="0.42em" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-weight="600" font-size="' + String(fs) + '" fill="rgba(14,8,3,0.62)">' + safe + '</text>' +
      '<text class="wheel-label" data-seg="' + String(i) + '" x="0" y="0" dy="0.35em" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-weight="600" font-size="' + String(fs) + '" fill="#fdf3dc">' + safe + '</text>' +
      '</g>';
  }

  let studs = '';
  let s = 0;
  for (s = 0; s < 24; s++) {
    const p = polar(R_RIM, s * 15);
    studs += '<circle cx="' + p.x.toFixed(2) + '" cy="' + p.y.toFixed(2) + '" r="3.1" fill="#fff1c4" opacity="' + (s % 2 === 0 ? '0.62' : '0.34') + '"></circle>';
  }

  return (
    '<svg class="wheel-svg" viewBox="-300 -300 600 600" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
    defs +
    '<circle cx="0" cy="0" r="296" fill="rgba(8,5,2,0.55)"></circle>' +
    '<circle cx="0" cy="0" r="' + String(R_RIM) + '" fill="none" stroke="url(#' + prefix + '-brass)" stroke-width="18"></circle>' +
    '<circle cx="0" cy="0" r="296" fill="none" stroke="#2a1a0b" stroke-width="3"></circle>' +
    '<circle cx="0" cy="0" r="' + String(R_SEG + 2) + '" fill="none" stroke="rgba(18,10,4,0.6)" stroke-width="3"></circle>' +
    segs +
    '<circle cx="0" cy="0" r="' + String(R_SEG) + '" fill="url(#' + prefix + '-shade)"></circle>' +
    wins +
    dividers +
    labels +
    studs +
    '</svg>'
  );
}
