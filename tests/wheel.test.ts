import { describe, expect, it } from 'vitest';
import {
  WHEEL_COLORS,
  buildWheelSvg,
  wheelColorForSeat,
  wheelPointerOffset,
  wheelRotationFor,
} from '../src/shared/wheel';

describe('starter wheel helpers', () => {
  it('gives every seat its own colour for 2 to 6 players', () => {
    expect(WHEEL_COLORS).toHaveLength(6);
    for (let n = 2; n <= 6; n++) {
      const used: string[] = [];
      for (let i = 0; i < n; i++) used.push(wheelColorForSeat(i));
      expect(new Set(used).size).toBe(n);
    }
    expect(wheelColorForSeat(6)).toBe(wheelColorForSeat(0));
    expect(wheelColorForSeat(-1)).toBe(WHEEL_COLORS[5]);
  });

  it('rotates the winner segment under the pointer for every player count', () => {
    for (let n = 2; n <= 6; n++) {
      const seg = 360 / n;
      for (let idx = 0; idx < n; idx++) {
        for (let turns = 4; turns <= 6; turns++) {
          const rot = wheelRotationFor(idx, n, turns, 0);
          expect(rot).toBeGreaterThanOrEqual(turns * 360);
          expect(rot).toBeLessThan(turns * 360 + 360);
          expect(Math.abs(wheelPointerOffset(rot, idx, n))).toBeLessThan(0.0001);
          // A jitter inside the segment keeps the pointer inside the winner segment.
          const jitter = seg * 0.2;
          const rotJ = wheelRotationFor(idx, n, turns, jitter);
          expect(wheelPointerOffset(rotJ, idx, n)).toBeCloseTo(jitter, 6);
          expect(Math.abs(wheelPointerOffset(rotJ, idx, n))).toBeLessThan(seg / 2);
          // The neighbouring segments stay clearly outside the pointer.
          expect(Math.abs(wheelPointerOffset(rot, (idx + 1) % n, n))).toBeGreaterThan(seg * 0.45);
        }
      }
    }
  });

  it('builds one labelled segment per player with the seat colours', () => {
    const names = ['Anna', 'Boris', 'Cem', 'Dora', 'Emil', 'Fynn'];
    for (let n = 2; n <= 6; n++) {
      const svg = buildWheelSvg(names.slice(0, n), { winnerIndex: 1, idPrefix: 'test' });
      expect(svg).toContain('viewBox="-300 -300 600 600"');
      expect((svg.match(/class="wheel-seg"/g) || []).length).toBe(n);
      expect((svg.match(/class="wheel-label"/g) || []).length).toBe(n);
      expect((svg.match(/class="wheel-seg-win"/g) || []).length).toBe(1);
      expect(svg).toContain('data-seg="1"');
      for (let i = 0; i < n; i++) {
        expect(svg).toContain('>' + names[i] + '</text>');
        expect(svg).toContain('fill="' + wheelColorForSeat(i) + '"');
      }
      expect(svg).toContain('test-brass');
    }
    const noWinner = buildWheelSvg(['Anna', 'Ben']);
    expect(noWinner).not.toContain('wheel-seg-win');
  });

  it('keeps long names legible and escapes markup in names', () => {
    const longNames = ['Maximilian Ale', 'Bartholomäus X', 'Charlotte Luise', 'Friedrich Karl', 'Wilhelmine Eva', 'Alexander Paul'];
    const svg = buildWheelSvg(longNames, { winnerIndex: 0 });
    for (let i = 0; i < longNames.length; i++) {
      expect(svg).toContain('>' + longNames[i] + '</text>');
    }
    // Every label keeps a readable minimum font size (in viewBox units).
    const sizes: number[] = [];
    const re = /class="wheel-label"[^>]*font-size="([0-9.]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(svg)) !== null) sizes.push(parseFloat(m[1]));
    expect(sizes).toHaveLength(6);
    for (let i = 0; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThanOrEqual(12);
      expect(sizes[i]).toBeLessThanOrEqual(34);
    }
    const evil = buildWheelSvg(['<b>&"x"', 'Ben'], { winnerIndex: 0 });
    expect(evil).toContain('&lt;b&gt;&amp;&quot;x&quot;');
    expect(evil).not.toContain('<b>');
  });
});
