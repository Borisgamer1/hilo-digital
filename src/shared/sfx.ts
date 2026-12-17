// HiLo sound effects: everything is synthesized live with the Web Audio API.
// No audio files, no network, no runtime dependencies. Written so that Babel
// can lower it to ES5 for the TV bundle (Chromium 56 / Tizen 4). The phone
// bundle uses the same code.
//
// Usage:
//   const sfx = createSfx();
//   button.addEventListener('click', () => { sfx.unlock(); sfx.play('click'); });
//   sfx.play('hilo');
//
// play() never throws and stays silent until unlock() was called from a user
// gesture (browser autoplay rules).

export type SfxName =
  | 'click'
  | 'draw'
  | 'flip'
  | 'place'
  | 'take'
  | 'swap'
  | 'deal'
  | 'hilo'
  | 'hiloChoice'
  | 'lastRound'
  | 'roundEnd'
  | 'tick'
  | 'double'
  | 'win'
  | 'turn'
  | 'warn'
  | 'error';

export interface SfxPlayer {
  unlock(): void;
  setEnabled(on: boolean): void;
  isEnabled(): boolean;
  isUnlocked(): boolean;
  isSupported(): boolean;
  play(name: SfxName): void;
  dispose(): void;
}

const MASTER_LEVEL = 0.62;

export function createSfx(): SfxPlayer {
  let enabled = true;
  let unlocked = false;
  let ctx: any = null;
  let master: any = null;
  let dryBus: any = null;
  let reverbIn: any = null;
  let noiseBuf: any = null;
  let disposed = false;

  function audioCtor(): any {
    if (typeof window === 'undefined') return null;
    const w: any = window as any;
    return w.AudioContext || w.webkitAudioContext || null;
  }

  function isSupported(): boolean {
    return !!audioCtor();
  }

  function buildNoise(c: any): any {
    const len = Math.floor(c.sampleRate * 1.6);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    let i = 0;
    for (i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  function buildImpulse(c: any): any {
    // Short, dark plate-like impulse: decaying noise with a soft stereo spread.
    const seconds = 1.5;
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(2, len, c.sampleRate);
    let ch = 0;
    for (ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let i = 0;
      for (i = 0; i < len; i++) {
        const x = i / len;
        const decay = Math.pow(1 - x, 2.8);
        // A little extra early energy, then a smooth tail.
        let early = 0;
        if (x < 0.035) early = 0.4;
        data[i] = (Math.random() * 2 - 1) * (decay + early * (1 - x));
      }
    }
    return buf;
  }

  function ensureContext(): any {
    if (ctx) return ctx;
    const AC = audioCtor();
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch (e) {
      ctx = null;
      return null;
    }
    try {
      master = ctx.createGain();
      master.gain.value = MASTER_LEVEL;

      // Gentle glue so layered cues never clip or turn harsh.
      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        if (comp.threshold) comp.threshold.value = -16;
        if (comp.knee) comp.knee.value = 22;
        if (comp.ratio) comp.ratio.value = 3.2;
        if (comp.attack) comp.attack.value = 0.004;
        if (comp.release) comp.release.value = 0.2;
        master.connect(comp);
        comp.connect(ctx.destination);
      } else {
        master.connect(ctx.destination);
      }

      dryBus = ctx.createGain();
      dryBus.gain.value = 1;
      dryBus.connect(master);

      reverbIn = ctx.createGain();
      reverbIn.gain.value = 1;
      if (typeof ctx.createConvolver === 'function') {
        const conv = ctx.createConvolver();
        conv.buffer = buildImpulse(ctx);
        const wet = ctx.createGain();
        wet.gain.value = 0.55;
        reverbIn.connect(conv);
        conv.connect(wet);
        wet.connect(master);
      } else {
        // Without reverb support, send a little dry signal instead.
        const wetAlt = ctx.createGain();
        wetAlt.gain.value = 0.18;
        reverbIn.connect(wetAlt);
        wetAlt.connect(master);
      }

      noiseBuf = buildNoise(ctx);
    } catch (e) {
      ctx = null;
      master = null;
    }
    return ctx;
  }

  function unlock(): void {
    if (disposed) return;
    unlocked = true;
    const c = ensureContext();
    if (!c) return;
    try {
      if (c.state === 'suspended' && typeof c.resume === 'function') {
        const p: any = c.resume();
        if (p && p.catch) p.catch(function () { /* audio stays optional */ });
      }
      // Silent one-frame source: unlocks playback on stricter mobile browsers.
      const src = c.createBufferSource();
      const silent = c.createBuffer(1, 1, c.sampleRate || 44100);
      src.buffer = silent;
      src.connect(c.destination);
      src.start(0);
    } catch (e) { /* audio stays optional */ }
  }

  // -------------------------------------------------------------------------
  // Low-level voices
  // -------------------------------------------------------------------------

  function route(node: any, reverb: number): void {
    node.connect(dryBus);
    if (reverb > 0 && reverbIn) {
      const send = ctx.createGain();
      send.gain.value = reverb;
      node.connect(send);
      send.connect(reverbIn);
    }
  }

  /** Gain envelope: fast precise attack, exponential decay to silence. */
  function envGain(t: number, attack: number, peak: number, dur: number): any {
    const g = ctx.createGain();
    const safePeak = Math.max(0.0002, peak);
    const a = Math.max(0.003, attack);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(safePeak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(a + 0.02, dur));
    return g;
  }

  /** ADSR-ish envelope for sustained voices like brass. */
  function brassGain(t: number, attack: number, peak: number, hold: number, release: number): any {
    const g = ctx.createGain();
    const safePeak = Math.max(0.0002, peak);
    const a = Math.max(0.004, attack);
    const h = Math.max(a + 0.01, hold);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(safePeak, t + a);
    g.gain.exponentialRampToValueAtTime(safePeak * 0.72, t + h);
    g.gain.exponentialRampToValueAtTime(0.0001, t + h + Math.max(0.03, release));
    return g;
  }

  function tone(
    type: string,
    f0: number,
    f1: number,
    t: number,
    dur: number,
    peak: number,
    attack: number,
    reverb: number
  ): void {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), t);
    if (f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + Math.max(0.02, dur));
    }
    const g = envGain(t, attack, peak, dur);
    osc.connect(g);
    route(g, reverb);
    osc.start(t);
    osc.stop(t + Math.max(0.06, dur) + 0.05);
  }

  function noise(
    t: number,
    dur: number,
    peak: number,
    filterType: string,
    f0: number,
    f1: number,
    q: number,
    attack: number,
    reverb: number
  ): void {
    if (!noiseBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = filterType;
    filt.Q.value = q;
    filt.frequency.setValueAtTime(Math.max(30, f0), t);
    if (f1 !== f0) {
      filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + Math.max(0.02, dur));
    }
    const g = envGain(t, attack, peak, dur);
    src.connect(filt);
    filt.connect(g);
    route(g, reverb);
    const offset = Math.random() * 0.8;
    src.start(t, offset);
    src.stop(t + Math.max(0.06, dur) + 0.05);
  }

  function thump(t: number, f0: number, f1: number, dur: number, peak: number, reverb: number): void {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, f1), t + dur * 0.85);
    const g = envGain(t, 0.006, peak, dur);
    osc.connect(g);
    route(g, reverb);
    osc.start(t);
    osc.stop(t + dur + 0.06);
  }

  /** Additive bell: a few inharmonic sine partials, each decaying on its own. */
  function bell(
    t: number,
    freq: number,
    dur: number,
    peak: number,
    reverb: number,
    bright?: boolean
  ): void {
    const ratios = bright ? [1, 2.01, 3.02, 4.18, 5.43] : [1, 2.0, 2.99, 4.2];
    const weights = bright ? [1, 0.46, 0.28, 0.17, 0.1] : [1, 0.38, 0.2, 0.1];
    let i = 0;
    for (i = 0; i < ratios.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const f = freq * ratios[i];
      if (f > 9000) continue;
      osc.frequency.setValueAtTime(f, t);
      const partDur = dur * (i === 0 ? 1 : Math.max(0.45, 1 - i * 0.14));
      const g = envGain(t, 0.005 + i * 0.002, peak * weights[i], partDur);
      osc.connect(g);
      route(g, reverb * (i === 0 ? 1 : 0.7));
      osc.start(t);
      osc.stop(t + partDur + 0.06);
    }
  }

  /** Detuned saw stack through a moving low-pass: a warm, brass-like voice. */
  function brass(
    t: number,
    freq: number,
    dur: number,
    peak: number,
    attack: number,
    reverb: number,
    cutoffPeak: number
  ): void {
    const hold = t + dur * 0.72;
    const release = dur * 0.28;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.Q.value = 0.7;
    filt.frequency.setValueAtTime(Math.min(cutoffPeak, Math.max(180, freq * 2.2)), t);
    filt.frequency.exponentialRampToValueAtTime(Math.max(200, cutoffPeak), t + attack + 0.06);
    filt.frequency.exponentialRampToValueAtTime(Math.max(160, freq * 1.8), hold + release);

    const g = brassGain(t, attack, peak, hold, release);
    const oscs: any[] = [];
    const detunes = [-6, 5, 0];
    const types = ['sawtooth', 'sawtooth', 'triangle'];
    const levels = [0.36, 0.36, 0.32];
    let i = 0;
    for (i = 0; i < 3; i++) {
      const osc = ctx.createOscillator();
      osc.type = types[i];
      osc.frequency.setValueAtTime(freq, t);
      osc.detune.setValueAtTime(detunes[i], t);
      const gg = ctx.createGain();
      gg.gain.value = levels[i];
      osc.connect(gg);
      gg.connect(filt);
      osc.start(t);
      osc.stop(hold + release + 0.08);
      oscs.push(osc);
    }
    // Sub sine one octave below adds body without extra buzz.
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq / 2, t);
    const subG = ctx.createGain();
    subG.gain.value = 0.42;
    sub.connect(subG);
    subG.connect(filt);
    sub.start(t);
    sub.stop(hold + release + 0.08);
    filt.connect(g);
    route(g, reverb);
  }

  /** High, airy noise + bright partials for magic/sparkle tails. */
  function shimmer(t: number, dur: number, peak: number, reverb: number): void {
    noise(t, dur, peak, 'highpass', 4200, 6200, 0.6, Math.min(0.18, dur * 0.35), reverb);
    tone('sine', 2349.32, 2349.32, t + 0.02, dur * 0.7, peak * 0.22, 0.05, reverb);
    tone('sine', 2959.96, 2959.96, t + 0.07, dur * 0.62, peak * 0.16, 0.05, reverb);
    tone('sine', 3520, 3520, t + 0.13, dur * 0.55, peak * 0.12, 0.05, reverb);
  }

  function paperSnap(t: number, peak: number, reverb: number): void {
    noise(t, 0.035, peak, 'highpass', 2600, 3200, 0.7, 0.004, reverb);
    noise(t + 0.004, 0.075, peak * 0.55, 'bandpass', 1500, 1100, 0.9, 0.006, reverb);
  }

  // -------------------------------------------------------------------------
  // Cues
  // -------------------------------------------------------------------------

  function cue(name: SfxName): void {
    const t = ctx.currentTime + 0.012;

    if (name === 'click') {
      noise(t, 0.022, 0.055, 'highpass', 2000, 2400, 0.6, 0.003, 0);
      tone('sine', 920, 680, t, 0.04, 0.05, 0.004, 0);
    } else if (name === 'draw') {
      noise(t, 0.17, 0.15, 'bandpass', 780, 2800, 1.1, 0.018, 0.08);
      noise(t + 0.03, 0.12, 0.07, 'bandpass', 380, 900, 0.8, 0.03, 0);
      tone('triangle', 300, 430, t, 0.13, 0.024, 0.03, 0.06);
    } else if (name === 'flip') {
      paperSnap(t, 0.15, 0.08);
      bell(t + 0.012, 1480, 0.16, 0.042, 0.12, true);
      thump(t, 170, 115, 0.06, 0.06, 0);
    } else if (name === 'place') {
      thump(t, 155, 62, 0.17, 0.21, 0.04);
      noise(t, 0.05, 0.11, 'lowpass', 1100, 500, 0.7, 0.003, 0);
      noise(t + 0.006, 0.028, 0.05, 'bandpass', 2300, 1800, 0.8, 0.003, 0);
    } else if (name === 'take') {
      noise(t, 0.15, 0.12, 'bandpass', 650, 2400, 1.1, 0.02, 0.08);
      bell(t + 0.05, 1174.66, 0.2, 0.04, 0.14, true);
      thump(t, 190, 120, 0.08, 0.085, 0);
    } else if (name === 'swap') {
      noise(t, 0.17, 0.14, 'bandpass', 520, 2700, 1.2, 0.025, 0.08);
      thump(t + 0.13, 145, 62, 0.17, 0.2, 0.04);
      noise(t + 0.132, 0.045, 0.09, 'lowpass', 1000, 480, 0.7, 0.003, 0);
      bell(t + 0.14, 880, 0.16, 0.032, 0.12, false);
    } else if (name === 'deal') {
      noise(t, 0.1, 0.07, 'bandpass', 500, 1500, 0.8, 0.03, 0.05);
      let i = 0;
      for (i = 0; i < 5; i++) {
        const tt = t + 0.05 + i * 0.042;
        noise(tt, 0.052, 0.06 - i * 0.004, 'bandpass', 2100 + i * 180, 1500, 1.1, 0.004, 0.06);
      }
      tone('triangle', 240, 310, t, 0.24, 0.025, 0.05, 0.08);
    } else if (name === 'hilo') {
      // Big, bright HiLo sting in D major add9.
      thump(t, 92, 42, 0.55, 0.28, 0.12);
      noise(t, 0.42, 0.055, 'lowpass', 1800, 420, 0.7, 0.008, 0.15);
      brass(t, 293.66, 0.62, 0.075, 0.05, 0.34, 2900); // D4
      brass(t + 0.07, 440, 0.58, 0.068, 0.05, 0.34, 3000); // A4
      brass(t + 0.14, 587.33, 0.56, 0.064, 0.05, 0.34, 3200); // D5
      brass(t + 0.21, 739.99, 0.58, 0.06, 0.05, 0.34, 3400); // F#5
      brass(t + 0.28, 659.25, 0.64, 0.052, 0.05, 0.34, 3200); // E5 (add9 colour)
      bell(t + 0.2, 1174.66, 0.95, 0.05, 0.32, true);
      shimmer(t + 0.26, 0.95, 0.06, 0.3);
      thump(t + 0.42, 110, 56, 0.4, 0.13, 0.12);
    } else if (name === 'hiloChoice') {
      // Curious rising interval: "which way?"
      bell(t, 587.33, 0.3, 0.06, 0.24, false);
      bell(t + 0.15, 739.99, 0.42, 0.07, 0.28, true);
      tone('triangle', 293.66, 293.66, t, 0.32, 0.022, 0.04, 0.16);
      tone('triangle', 369.99, 369.99, t + 0.15, 0.42, 0.024, 0.04, 0.16);
      noise(t + 0.14, 0.05, 0.035, 'highpass', 3200, 3800, 0.6, 0.004, 0.1);
    } else if (name === 'lastRound') {
      // Cinematic warning: low horn swell, deep hits, tense riser.
      const chord = [73.42, 110, 146.83, 174.61]; // D2 A2 D3 F3 (dark D minor)
      let i = 0;
      for (i = 0; i < chord.length; i++) {
        brass(t, chord[i], 1.35, 0.085 - i * 0.008, 0.2, 0.36, i < 2 ? 900 : 1500);
      }
      thump(t + 0.04, 74, 34, 0.7, 0.31, 0.14);
      noise(t + 0.04, 0.16, 0.075, 'lowpass', 320, 180, 0.7, 0.005, 0.12);
      noise(t, 0.78, 0.05, 'bandpass', 280, 2800, 1.4, 0.35, 0.15);
      thump(t + 0.58, 66, 36, 0.5, 0.22, 0.14);
      noise(t + 0.58, 0.12, 0.055, 'lowpass', 280, 160, 0.7, 0.005, 0.12);
      bell(t + 0.74, 880, 0.55, 0.035, 0.3, true);
      brass(t + 0.58, 233.08, 0.7, 0.045, 0.04, 0.36, 1700); // Bb3 tension
    } else if (name === 'roundEnd') {
      // Warm gong / temple bell with a soft low body.
      thump(t, 115, 54, 0.32, 0.2, 0.1);
      bell(t, 293.66, 1.25, 0.09, 0.32, false);
      bell(t + 0.03, 440, 1.0, 0.052, 0.3, false);
      tone('triangle', 146.83, 146.83, t, 0.95, 0.035, 0.04, 0.24);
      tone('sine', 220, 220, t, 0.85, 0.03, 0.06, 0.24);
      shimmer(t + 0.1, 0.7, 0.03, 0.25);
    } else if (name === 'tick') {
      noise(t, 0.014, 0.045, 'highpass', 3200, 3600, 0.6, 0.002, 0);
      tone('sine', 1380, 1080, t, 0.024, 0.042, 0.003, 0);
    } else if (name === 'double') {
      thump(t, 165, 50, 0.19, 0.25, 0.06);
      noise(t, 0.045, 0.09, 'bandpass', 1300, 800, 0.9, 0.004, 0.06);
      brass(t, 293.66, 0.24, 0.06, 0.02, 0.24, 2600);
      brass(t + 0.02, 440, 0.24, 0.055, 0.02, 0.24, 2800);
      brass(t + 0.04, 587.33, 0.28, 0.05, 0.02, 0.24, 3000);
      bell(t + 0.05, 1760, 0.48, 0.045, 0.26, true);
      shimmer(t + 0.08, 0.5, 0.045, 0.24);
    } else if (name === 'win') {
      // Rising fanfare: D -> G -> A -> D with bells and timpani-like hits.
      const hit = function (tt: number, vol: number): void {
        thump(tt, 120, 46, 0.3, vol, 0.1);
        noise(tt, 0.07, vol * 0.32, 'lowpass', 420, 220, 0.7, 0.004, 0.08);
      };
      // Chord 1: D major
      hit(t, 0.18);
      brass(t, 293.66, 0.34, 0.062, 0.025, 0.32, 2600);
      brass(t, 369.99, 0.34, 0.058, 0.025, 0.32, 2800);
      brass(t, 440, 0.34, 0.055, 0.025, 0.32, 2900);
      brass(t, 587.33, 0.34, 0.05, 0.025, 0.32, 3100);
      // Chord 2: G major
      const t2 = t + 0.3;
      hit(t2, 0.19);
      brass(t2, 392, 0.34, 0.06, 0.025, 0.32, 2700);
      brass(t2, 493.88, 0.34, 0.056, 0.025, 0.32, 2900);
      brass(t2, 587.33, 0.34, 0.052, 0.025, 0.32, 3000);
      brass(t2, 783.99, 0.34, 0.048, 0.025, 0.32, 3300);
      // Chord 3: A major
      const t3 = t + 0.6;
      hit(t3, 0.2);
      brass(t3, 440, 0.32, 0.06, 0.025, 0.32, 2800);
      brass(t3, 554.37, 0.32, 0.056, 0.025, 0.32, 3000);
      brass(t3, 659.25, 0.32, 0.052, 0.025, 0.32, 3200);
      brass(t3, 880, 0.32, 0.048, 0.025, 0.32, 3500);
      // Final chord: D major, higher and longer.
      const t4 = t + 0.92;
      hit(t4, 0.24);
      brass(t4, 293.66, 0.95, 0.07, 0.03, 0.36, 2800);
      brass(t4, 440, 0.95, 0.065, 0.03, 0.36, 3000);
      brass(t4, 587.33, 0.95, 0.062, 0.03, 0.36, 3200);
      brass(t4, 739.99, 0.95, 0.058, 0.03, 0.36, 3400);
      brass(t4, 880, 0.95, 0.052, 0.03, 0.36, 3600);
      bell(t4, 1174.66, 1.2, 0.055, 0.34, true);
      bell(t4 + 0.06, 1479.98, 1.0, 0.04, 0.32, true);
      shimmer(t4 + 0.1, 1.25, 0.06, 0.32);
    } else if (name === 'turn') {
      // Soft, friendly two-note chime: "you're up".
      bell(t, 440, 0.42, 0.065, 0.24, false);
      bell(t + 0.15, 587.33, 0.62, 0.072, 0.26, true);
      tone('sine', 220, 220, t, 0.4, 0.026, 0.03, 0.16);
      tone('sine', 293.66, 293.66, t + 0.15, 0.55, 0.028, 0.03, 0.16);
    } else if (name === 'warn') {
      // Low, soft double thump. No sharp edges.
      thump(t, 128, 72, 0.19, 0.16, 0.06);
      noise(t, 0.06, 0.05, 'lowpass', 520, 260, 0.7, 0.006, 0);
      thump(t + 0.17, 116, 64, 0.23, 0.17, 0.08);
      noise(t + 0.17, 0.07, 0.045, 'lowpass', 460, 240, 0.7, 0.006, 0);
    } else if (name === 'error') {
      // Muted short thud for invalid actions.
      thump(t, 140, 78, 0.13, 0.14, 0.02);
      noise(t, 0.065, 0.06, 'lowpass', 560, 300, 0.8, 0.005, 0);
      tone('triangle', 185, 150, t, 0.11, 0.03, 0.006, 0.02);
    }
  }

  function play(name: SfxName): void {
    if (disposed || !enabled || !unlocked) return;
    const c = ctx;
    if (!c || c.state === 'closed') return;
    try {
      if (c.state === 'suspended' && typeof c.resume === 'function') {
        const p: any = c.resume();
        if (p && p.catch) p.catch(function () { /* audio stays optional */ });
      }
      cue(name);
    } catch (e) {
      // Audio is optional; never break gameplay.
    }
  }

  return {
    unlock: unlock,
    setEnabled: function (on: boolean): void {
      enabled = !!on;
    },
    isEnabled: function (): boolean {
      return enabled;
    },
    isUnlocked: function (): boolean {
      return unlocked && !!ctx;
    },
    isSupported: isSupported,
    play: play,
    dispose: function (): void {
      disposed = true;
      unlocked = false;
      const c = ctx;
      ctx = null;
      master = null;
      dryBus = null;
      reverbIn = null;
      noiseBuf = null;
      if (c && typeof c.close === 'function') {
        try {
          const p: any = c.close();
          if (p && p.catch) p.catch(function () { /* ignore */ });
        } catch (e) { /* ignore */ }
      }
    },
  };
}
