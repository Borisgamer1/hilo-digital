import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSfx, type SfxName } from '../src/shared/sfx';

class MockParam {
  value = 0;
  setValueAtTime(v: number, _t: number): this {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v: number, _t: number): this {
    this.value = v;
    return this;
  }
}

class MockNode {
  id: number;
  isSource = false;
  type = '';
  Q = new MockParam();
  frequency = new MockParam();
  detune = new MockParam();
  gain = new MockParam();
  loop = false;
  buffer: any = null;
  onended: any = null;
  connectedTo = new Set<any>();
  stopCalls = 0;
  disconnectCalls = 0;
  started = false;

  constructor(id: number) {
    this.id = id;
  }
  connect(dest: any): any {
    this.connectedTo.add(dest);
    return dest;
  }
  disconnect(): void {
    this.connectedTo.clear();
    this.disconnectCalls += 1;
  }
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopCalls += 1;
  }
}

let nodeSeq = 0;

class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state = 'running';
  currentTime = 0;
  sampleRate = 44100;
  destination = new MockNode(++nodeSeq);
  resumeCalls = 0;
  closeCalls = 0;
  allNodes: MockNode[] = [];
  listeners: Record<string, Function[]> = {};

  constructor() {
    MockAudioContext.instances.push(this);
  }
  private reg<T extends MockNode>(node: T): T {
    this.allNodes.push(node);
    return node;
  }
  createGain(): MockNode {
    return this.reg(new MockNode(++nodeSeq));
  }
  createOscillator(): MockNode {
    const n = this.reg(new MockNode(++nodeSeq));
    n.isSource = true;
    return n;
  }
  createBufferSource(): MockNode {
    const n = this.reg(new MockNode(++nodeSeq));
    n.isSource = true;
    return n;
  }
  createBiquadFilter(): MockNode {
    return this.reg(new MockNode(++nodeSeq));
  }
  createConvolver(): MockNode {
    const n = this.reg(new MockNode(++nodeSeq)) as any;
    n.buffer = null;
    return n;
  }
  createDynamicsCompressor(): MockNode {
    const n = this.reg(new MockNode(++nodeSeq)) as any;
    n.threshold = new MockParam();
    n.knee = new MockParam();
    n.ratio = new MockParam();
    n.attack = new MockParam();
    n.release = new MockParam();
    return n;
  }
  createBuffer(channels: number, length: number): any {
    return {
      numberOfChannels: channels,
      length,
      getChannelData: () => new Float32Array(length),
    };
  }
  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = 'running';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
  addEventListener(type: string, fn: Function): void {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  removeEventListener(type: string, fn: Function): void {
    const list = this.listeners[type] || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  emit(type: string): void {
    const list = (this.listeners[type] || []).slice();
    for (let i = 0; i < list.length; i++) list[i]();
  }
}

function advance(ms: number): void {
  const ctx = MockAudioContext.instances[MockAudioContext.instances.length - 1];
  if (ctx) ctx.currentTime += ms / 1000;
  vi.advanceTimersByTime(ms);
}

describe('createSfx voice management', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nodeSeq = 0;
    MockAudioContext.instances = [];
    (globalThis as any).window = { AudioContext: MockAudioContext };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).window;
  });

  it('stays silent until unlocked, then unlocks on a user gesture', () => {
    const sfx = createSfx();
    expect(sfx.isSupported()).toBe(true);
    expect(sfx.isUnlocked()).toBe(false);
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(0);
    expect(MockAudioContext.instances.length).toBe(0);

    sfx.unlock();
    expect(sfx.isUnlocked()).toBe(true);
    expect(sfx.getStats().contextState).toBe('running');
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(1);
    sfx.dispose();
  });

  it('cleans up every voice and disconnects all nodes after the cue ends', () => {
    const sfx = createSfx();
    sfx.unlock();
    sfx.play('click');
    expect(sfx.getStats().activeVoices).toBe(1);
    expect(sfx.getStats().activeNodes).toBeGreaterThan(0);

    // Run the cleanup timers of all voices.
    advance(3000);
    expect(sfx.getStats().activeVoices).toBe(0);
    expect(sfx.getStats().activeNodes).toBe(0);

    const ctx = MockAudioContext.instances[0];
    // Every oscillator/buffer source was stopped and disconnected.
    const sources = ctx.allNodes.filter((n) => n.isSource);
    expect(sources.length).toBeGreaterThan(0);
    for (let i = 0; i < sources.length; i++) {
      expect(sources[i].disconnectCalls).toBeGreaterThan(0);
    }
    // Only the silent unlock blip may stay unstopped; all cue sources are stopped.
    const cueSources = sources.filter((n) => n.stopCalls > 0);
    expect(cueSources.length).toBeGreaterThan(0);
    for (let i = 0; i < cueSources.length; i++) {
      expect(cueSources[i].connectedTo.size).toBe(0);
    }
    sfx.dispose();
  });

  it('coalesces identical cues in a burst and never restarts long cues', () => {
    const sfx = createSfx();
    sfx.unlock();
    sfx.play('click');
    sfx.play('click');
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(1);
    expect(sfx.getStats().droppedVoices).toBe(2);

    sfx.play('roundEnd');
    expect(sfx.getStats().createdVoices).toBe(2);
    advance(400);
    // Still sounding: the second roundEnd must not cut the first one off.
    sfx.play('roundEnd');
    expect(sfx.getStats().createdVoices).toBe(2);
    expect(sfx.getStats().droppedVoices).toBe(3);

    // After the burst window a new click is allowed again.
    advance(200);
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(3);
    sfx.dispose();
  });

  it('caps simultaneous voices instead of flooding the audio graph', () => {
    const sfx = createSfx();
    sfx.unlock();
    const names: SfxName[] = [
      'deal', 'hilo', 'hiloChoice', 'lastRound', 'roundEnd', 'double', 'turn', 'win', 'rank',
      'wheelSpin', 'wheelWin',
      'click', 'draw', 'flip', 'place', 'take', 'swap', 'tick', 'warn', 'error',
    ];
    for (let i = 0; i < names.length; i++) sfx.play(names[i]);
    const stats = sfx.getStats();
    expect(stats.activeVoices).toBeGreaterThan(0);
    expect(stats.activeVoices).toBeLessThanOrEqual(14);
    expect(stats.createdVoices + stats.droppedVoices).toBe(names.length);
    expect(stats.droppedVoices).toBeGreaterThan(0);
    // Node budget is enforced even when many heavy cues arrive at once.
    expect(stats.activeNodes).toBeLessThanOrEqual(460);
    // Everything is cleaned up again once the sounds are over.
    advance(5000);
    expect(sfx.getStats().activeVoices).toBe(0);
    expect(sfx.getStats().activeNodes).toBe(0);
    sfx.dispose();
  });

  it('does not schedule while suspended, resumes on next unlock and stays reliable', () => {
    const sfx = createSfx();
    sfx.unlock();
    const ctx = MockAudioContext.instances[0];
    const before = sfx.getStats().createdVoices;

    // Simulate an OS interruption / suspend.
    ctx.state = 'suspended';
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(before);
    expect(sfx.getStats().droppedVoices).toBe(1);
    expect(ctx.resumeCalls).toBeGreaterThan(0);
    // Still frozen: the next cue is skipped as well instead of piling up nodes.
    ctx.state = 'suspended';
    sfx.play('hilo');
    expect(sfx.getStats().createdVoices).toBe(before);
    expect(sfx.getStats().droppedVoices).toBe(2);

    // Next user interaction resumes cleanly.
    ctx.state = 'suspended';
    sfx.unlock();
    expect(ctx.state).toBe('running');
    advance(10);
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(before + 1);
    sfx.dispose();
  });

  it('rebuilds the graph after the context closed unexpectedly', () => {
    const sfx = createSfx();
    sfx.unlock();
    const first = MockAudioContext.instances[0];
    first.state = 'closed';
    first.emit('statechange');
    expect(sfx.getStats().activeVoices).toBe(0);
    sfx.play('click');
    expect(MockAudioContext.instances.length).toBe(2);
    expect(sfx.getStats().createdVoices).toBe(1);
    sfx.dispose();
    expect(first.closeCalls).toBe(0);
    expect(MockAudioContext.instances[1].closeCalls).toBe(1);
  });

  it('stops all voices immediately when disabled', () => {
    const sfx = createSfx();
    sfx.unlock();
    sfx.play('hilo');
    sfx.play('win');
    expect(sfx.getStats().activeVoices).toBe(2);
    sfx.setEnabled(false);
    expect(sfx.getStats().activeVoices).toBe(0);
    expect(sfx.getStats().activeNodes).toBe(0);
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(2);
    sfx.setEnabled(true);
    advance(300);
    sfx.play('click');
    expect(sfx.getStats().createdVoices).toBe(3);
    sfx.dispose();
  });
});
