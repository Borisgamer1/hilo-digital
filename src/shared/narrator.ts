// German narrator for the TV table.
//
// Primary voice: pre-generated MP3 clips (Piper TTS, CC0 German male voice,
// processed to a deep, dark narrator sound; see public/audio/narrator/CREDITS.md).
// They are static assets, work offline and do not depend on browser voices,
// which matters for Samsung Tizen 4 / Chromium 56 where speechSynthesis
// exists but TV browsers usually ship no German TTS engine.
//
// Dynamic player names: if the browser really exposes a German Web Speech
// voice, named announcements are spoken as a full sentence with that voice
// (low pitch). Otherwise the generic pre-generated clip plays and the name is
// shown in large type on the TV. Narration never blocks the game: it is queued
// and silently dropped when audio is still locked.

export type NarratorKey =
  | 'start'
  | 'round'
  | 'newgame'
  | 'lastround'
  | 'hilo'
  | 'hilochoice'
  | 'roundend'
  | 'double'
  | 'win'
  | 'tie';

export const NARRATOR_FILES: { [key in NarratorKey]: string } = {
  start: 'start.mp3',
  round: 'round.mp3',
  newgame: 'newgame.mp3',
  lastround: 'lastround.mp3',
  hilo: 'hilo.mp3',
  hilochoice: 'hilochoice.mp3',
  roundend: 'roundend.mp3',
  double: 'double.mp3',
  win: 'win.mp3',
  tie: 'tie.mp3',
};

export interface NarrationOptions {
  /** Player name for dynamic speech, if a German Web Speech voice exists. */
  name?: string;
  /** Full German sentence including the name for Web Speech (optional). */
  speech?: string;
  /** 1 = normal, 2 = major event (preferred when the queue is full). */
  priority?: number;
}

export interface Narrator {
  unlock(): void;
  setEnabled(on: boolean): void;
  isEnabled(): boolean;
  isUnlocked(): boolean;
  isBlocked(): boolean;
  hasSpeechVoice(): boolean;
  speak(key: NarratorKey, opts?: NarrationOptions): void;
  stop(): void;
}

interface QueueItem {
  key: NarratorKey;
  text: string;
  priority: number;
}

const MAX_QUEUE = 3;

export function createNarrator(baseUrl?: string, onBlocked?: () => void): Narrator {
  const hasWindow = typeof window !== 'undefined';
  const base = baseUrl || 'audio/narrator/';
  let enabled = true;
  let unlocked = false;
  let blocked = false;
  let activeAudio: any = null;
  let activePriority = 0;
  let speaking = false;
  let activeSpeech = false;
  let queue: QueueItem[] = [];
  let speechTimer: any = null;
  const audioCache: { [key: string]: any } = {};

  function speechSupported(): boolean {
    if (!hasWindow) return false;
    const w = window as any;
    return !!(w.speechSynthesis && typeof w.SpeechSynthesisUtterance !== 'undefined');
  }

  function germanVoice(): any {
    if (!speechSupported()) return null;
    const w = window as any;
    let voices: any[] = [];
    try {
      voices = w.speechSynthesis.getVoices() || [];
    } catch (e) {
      voices = [];
    }
    let i = 0;
    for (i = 0; i < voices.length; i++) {
      const lang = String(voices[i].lang || '').toLowerCase();
      if (lang.indexOf('de') === 0) return voices[i];
    }
    return null;
  }

  function getAudio(key: NarratorKey): any {
    if (!hasWindow) return null;
    if (audioCache[key]) return audioCache[key];
    let el: any = null;
    try {
      el = new Audio(base + NARRATOR_FILES[key]);
      el.preload = 'auto';
      el.volume = 0.95;
    } catch (e) {
      el = null;
    }
    audioCache[key] = el;
    return el;
  }

  function preload(): void {
    const keys: NarratorKey[] = ['start', 'round', 'newgame', 'lastround', 'hilo', 'hilochoice', 'roundend', 'double', 'win', 'tie'];
    let i = 0;
    for (i = 0; i < keys.length; i++) getAudio(keys[i]);
  }

  function markBlocked(): void {
    if (blocked) return;
    blocked = true;
    if (onBlocked) {
      try { onBlocked(); } catch (e) { /* ignore */ }
    }
  }

  function finish(): void {
    speaking = false;
    activeAudio = null;
    activeSpeech = false;
    activePriority = 0;
    if (speechTimer) {
      clearTimeout(speechTimer);
      speechTimer = null;
    }
    // Pick the next queued item on a fresh tick so event handlers return first.
    setTimeout(pump, 30);
  }

  function speakViaSpeech(text: string, priority: number): boolean {
    if (!speechSupported()) return false;
    const voice = germanVoice();
    if (!voice) return false;
    try {
      const w = window as any;
      const u = new w.SpeechSynthesisUtterance(text);
      u.lang = 'de-DE';
      u.voice = voice;
      u.pitch = 0.65;
      u.rate = 0.95;
      u.volume = 1;
      speaking = true;
      activeSpeech = true;
      activePriority = priority;
      u.onend = finish;
      u.onerror = finish;
      w.speechSynthesis.cancel();
      w.speechSynthesis.speak(u);
      // Safety net: never stay "speaking" forever if the engine stalls.
      if (speechTimer) clearTimeout(speechTimer);
      speechTimer = setTimeout(finish, Math.min(14000, 2500 + text.length * 110));
      return true;
    } catch (e) {
      speaking = false;
      activeSpeech = false;
      return false;
    }
  }

  function playAudio(item: QueueItem): void {
    const el = getAudio(item.key);
    if (!el) {
      finish();
      return;
    }
    activeAudio = el;
    activePriority = item.priority;
    speaking = true;
    try {
      el.currentTime = 0;
    } catch (e) { /* ignore */ }
    const done = function (): void {
      if (activeAudio !== el) return;
      finish();
    };
    el.onended = done;
    el.onerror = done;
    let p: any = null;
    try {
      p = el.play();
    } catch (e) {
      markBlocked();
      done();
      return;
    }
    if (p && typeof p.then === 'function') {
      p.then(function () { /* started */ }, function () {
        // Not allowed yet (autoplay policy) or failed: skip this cue.
        if (activeAudio === el) {
          markBlocked();
          done();
        }
      });
    }
  }

  function pump(): void {
    if (speaking || !enabled || queue.length === 0) return;
    if (!unlocked) {
      queue = [];
      return;
    }
    // Prefer the most important cue, keep older normal cues behind it.
    let best = 0;
    let i = 0;
    for (i = 1; i < queue.length; i++) {
      if (queue[i].priority > queue[best].priority) best = i;
    }
    const item = queue.splice(best, 1)[0];
    if (item.text && speakViaSpeech(item.text, item.priority)) return;
    playAudio(item);
  }

  return {
    unlock: function (): void {
      unlocked = true;
      blocked = false;
      preload();
      // Nudge the speech engine so getVoices() populates where voices exist.
      if (speechSupported()) {
        try {
          const w = window as any;
          w.speechSynthesis.getVoices();
        } catch (e) { /* ignore */ }
      }
    },
    setEnabled: function (on: boolean): void {
      enabled = !!on;
      if (!enabled) {
        queue = [];
        try {
          if (activeAudio) activeAudio.pause();
        } catch (e) { /* ignore */ }
        if (speechSupported()) {
          try { (window as any).speechSynthesis.cancel(); } catch (e) { /* ignore */ }
        }
        speaking = false;
        activeAudio = null;
        activeSpeech = false;
        activePriority = 0;
      }
    },
    isEnabled: function (): boolean { return enabled; },
    isUnlocked: function (): boolean { return unlocked; },
    isBlocked: function (): boolean { return blocked; },
    hasSpeechVoice: function (): boolean { return !!germanVoice(); },
    speak: function (key: NarratorKey, opts?: NarrationOptions): void {
      if (!enabled || !unlocked) return;
      const priority = opts && opts.priority ? opts.priority : 1;
      const text = opts && opts.speech && germanVoice() ? opts.speech : '';
      const item: QueueItem = { key: key, text: text, priority: priority };
      // Major announcements may interrupt a still-running lower-priority cue.
      if (speaking && priority > activePriority && priority >= 2) {
        if (activeAudio) {
          try { activeAudio.pause(); } catch (e) { /* ignore */ }
        }
        if (activeSpeech && speechSupported()) {
          try { (window as any).speechSynthesis.cancel(); } catch (e) { /* ignore */ }
        }
        speaking = false;
        activeAudio = null;
        activeSpeech = false;
        activePriority = 0;
        if (speechTimer) {
          clearTimeout(speechTimer);
          speechTimer = null;
        }
      }
      if (queue.length >= MAX_QUEUE) {
        // Drop the oldest low-priority cue, never a big announcement.
        let drop = -1;
        let i = 0;
        for (i = 0; i < queue.length; i++) {
          if (queue[i].priority < priority) drop = i;
        }
        if (drop < 0) drop = 0;
        queue.splice(drop, 1);
      }
      queue.push(item);
      pump();
    },
    stop: function (): void {
      queue = [];
      if (activeAudio) {
        try { activeAudio.pause(); } catch (e) { /* ignore */ }
      }
      if (speechSupported()) {
        try { (window as any).speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      }
      speaking = false;
      activeAudio = null;
      activeSpeech = false;
      activePriority = 0;
      if (speechTimer) {
        clearTimeout(speechTimer);
        speechTimer = null;
      }
    },
  };
}
