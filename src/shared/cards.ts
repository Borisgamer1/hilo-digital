// Shared card model for the HiLo living-room game.
// 104 cards: values -1..11 in the 8 colours of the Schmidt Spiele deck:
// red, orange, yellow, lime, green, blue, navy, pink.

export type CardColor =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'lime'
  | 'green'
  | 'blue'
  | 'navy'
  | 'pink';

export interface Card {
  id: string;
  color: CardColor;
  value: number;
}

export type Rng = () => number;

export const CARD_COLORS: CardColor[] = [
  'red',
  'orange',
  'yellow',
  'lime',
  'green',
  'blue',
  'navy',
  'pink',
];

export const CARD_VALUES: number[] = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

export const CARD_COLOR_LABELS: { [key in CardColor]: string } = {
  red: 'Rot',
  orange: 'Orange',
  yellow: 'Gelb',
  lime: 'Hellgrün',
  green: 'Grün',
  blue: 'Blau',
  navy: 'Dunkelblau',
  pink: 'Pink',
};

export const CARD_COLOR_ORDER: { [key in CardColor]: number } = {
  red: 0,
  orange: 1,
  yellow: 2,
  lime: 3,
  green: 4,
  blue: 5,
  navy: 6,
  pink: 7,
};

export function cardColorIndex(color: CardColor): number {
  return CARD_COLOR_ORDER[color];
}

export function buildDeck(): Card[] {
  const deck: Card[] = [];
  let c = 0;
  for (c = 0; c < CARD_COLORS.length; c++) {
    const color = CARD_COLORS[c];
    let v = 0;
    for (v = 0; v < CARD_VALUES.length; v++) {
      const value = CARD_VALUES[v];
      deck.push({ id: color + ':' + String(value), color: color, value: value });
    }
  }
  return deck;
}

/** Fisher-Yates shuffle. Returns a new array and does not touch the input. */
export function shuffle<T>(items: T[], rng: Rng): T[] {
  const out = items.slice();
  let i = 0;
  for (i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/** Small deterministic PRNG for tests and reproducible deals. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function cardName(card: Card): string {
  return CARD_COLOR_LABELS[card.color] + ' ' + String(card.value);
}

/** Typographic minus for the card face. */
export function formatCardValue(value: number): string {
  return value < 0 ? '\u2212' + String(Math.abs(value)) : String(value);
}

export function formatSigned(value: number): string {
  return value > 0 ? '+' + String(value) : formatCardValue(value);
}
