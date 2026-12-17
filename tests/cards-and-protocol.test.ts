import { describe, expect, it } from 'vitest';
import {
  CARD_COLORS,
  CARD_COLOR_LABELS,
  CARD_VALUES,
  buildDeck,
  cardName,
  createRng,
  formatCardValue,
  formatSigned,
  shuffle,
} from '../src/shared/cards';
import {
  DEFAULT_RELAY_BASE,
  getRelayBase,
  isHostSlug,
  normalizeRelayBase,
  relayDisabled,
  relayNamespace,
  relayRoomUrl,
} from '../src/shared/relay';
import {
  DEFAULT_STUN_URLS,
  ROOM_ALPHABET,
  buildJoinUrl,
  generateRoomCode,
  getDefaultIceServers,
  getPeerOptions,
  isValidRoomCode,
  normalizeRoomCode,
  parseRoomFromQuery,
  peerIdForRoom,
} from '../src/shared/protocol';

function withWindow<T>(w: any, fn: () => T): T {
  const g = globalThis as any;
  const had = Object.prototype.hasOwnProperty.call(g, 'window');
  const prev = g.window;
  g.window = w;
  try {
    return fn();
  } finally {
    if (had) g.window = prev;
    else delete g.window;
  }
}

describe('card deck', () => {
  it('has exactly 104 cards: values -1..11 in 8 colours', () => {
    const deck = buildDeck();
    expect(deck).toHaveLength(104);
    expect(CARD_COLORS).toHaveLength(8);
    expect(CARD_VALUES).toEqual([-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(CARD_VALUES).toHaveLength(13);
    expect(8 * 13).toBe(104);
  });

  it('contains every colour/value combination exactly once', () => {
    const deck = buildDeck();
    const ids = new Set(deck.map(function (c) { return c.id; }));
    expect(ids.size).toBe(104);
    const seen = new Set<string>();
    deck.forEach(function (c) {
      seen.add(c.color + '/' + String(c.value));
      expect(c.value).toBeGreaterThanOrEqual(-1);
      expect(c.value).toBeLessThanOrEqual(11);
      expect(CARD_COLORS).toContain(c.color);
    });
    expect(seen.size).toBe(104);
    CARD_COLORS.forEach(function (color) {
      const own = deck.filter(function (c) { return c.color === color; });
      expect(own).toHaveLength(13);
      expect(own.map(function (c) { return c.value; }).sort(function (a, b) { return a - b; })).toEqual(CARD_VALUES);
    });
  });

  it('gives every colour a German label', () => {
    expect(CARD_COLOR_LABELS.red).toBe('Rot');
    expect(CARD_COLOR_LABELS.orange).toBe('Orange');
    expect(CARD_COLOR_LABELS.yellow).toBe('Gelb');
    expect(CARD_COLOR_LABELS.lime).toBe('Hellgrün');
    expect(CARD_COLOR_LABELS.green).toBe('Grün');
    expect(CARD_COLOR_LABELS.blue).toBe('Blau');
    expect(CARD_COLOR_LABELS.navy).toBe('Dunkelblau');
    expect(CARD_COLOR_LABELS.pink).toBe('Pink');
    expect(cardName({ id: 'x', color: 'blue', value: 7 })).toBe('Blau 7');
  });

  it('shuffles deterministically for a seed, keeps all cards and does not mutate input', () => {
    const deck = buildDeck();
    const before = deck.map(function (c) { return c.id; }).join(',');
    const a = shuffle(deck, createRng(99));
    const b = shuffle(deck, createRng(99));
    const copy = shuffle(deck, createRng(100));
    expect(a.map(function (c) { return c.id; })).toEqual(b.map(function (c) { return c.id; }));
    expect(a.map(function (c) { return c.id; }).join(',')).not.toBe(before);
    expect(copy.map(function (c) { return c.id; }).join(',')).not.toBe(a.map(function (c) { return c.id; }).join(','));
    expect(deck.map(function (c) { return c.id; }).join(',')).toBe(before);
    expect(new Set(a.map(function (c) { return c.id; })).size).toBe(104);
  });

  it('formats values with a typographic minus', () => {
    expect(formatCardValue(-1)).toBe('\u22121');
    expect(formatCardValue(0)).toBe('0');
    expect(formatCardValue(11)).toBe('11');
    expect(formatSigned(5)).toBe('+5');
    expect(formatSigned(-1)).toBe('\u22121');
    expect(formatSigned(0)).toBe('0');
  });
});

describe('room codes, join links and protocol helpers', () => {
  it('generates 5 character codes without ambiguous characters', () => {
    const rng = createRng(42);
    let i = 0;
    for (i = 0; i < 200; i++) {
      const code = generateRoomCode(rng);
      expect(code).toHaveLength(5);
      expect(isValidRoomCode(code)).toBe(true);
      Array.prototype.forEach.call(code, function (ch: string) {
        expect(ROOM_ALPHABET.indexOf(ch)).toBeGreaterThanOrEqual(0);
        expect('01IO'.indexOf(ch)).toBe(-1);
      });
    }
  });

  it('normalizes user input and validates codes', () => {
    expect(normalizeRoomCode(' k7-m4 p ')).toBe('K7M4P');
    expect(normalizeRoomCode('ab')).toBe('AB');
    expect(isValidRoomCode('K7M4P')).toBe(true);
    expect(isValidRoomCode('K7M4')).toBe(false);
    expect(isValidRoomCode('K7M40')).toBe(false); // 0 is not in the alphabet
    expect(isValidRoomCode('K7M4I')).toBe(false); // I is not in the alphabet
  });

  it('builds peer ids from room codes', () => {
    expect(peerIdForRoom('k7m4p')).toBe('hilo-tv-k7m4p');
    expect(peerIdForRoom(' K7M4P ')).toBe('hilo-tv-k7m4p');
  });

  it('builds join URLs for root, index.html, sub-path hosting and an explicit base', () => {
    expect(buildJoinUrl('http://localhost:3000/', 'K7M4P')).toBe('http://localhost:3000/join.html?room=K7M4P');
    expect(buildJoinUrl('http://localhost:3000/index.html?x=1', 'K7M4P')).toBe('http://localhost:3000/join.html?room=K7M4P');
    expect(buildJoinUrl('https://user.github.io/hilo/', 'K7M4P')).toBe('https://user.github.io/hilo/join.html?room=K7M4P');
    expect(buildJoinUrl('https://tv.example/x', 'K7M4P', 'https://play.example/hilo')).toBe(
      'https://play.example/hilo/join.html?room=K7M4P',
    );
  });

  it('parses the room from a query string', () => {
    expect(parseRoomFromQuery('?room=k7m4p')).toBe('K7M4P');
    expect(parseRoomFromQuery('?foo=1&room=AB2CD&bar=2')).toBe('AB2CD');
    expect(parseRoomFromQuery('?room=ab%2Dcd')).toBe('ABCD');
    expect(parseRoomFromQuery('')).toBe('');
  });
});

describe('WebSocket relay helpers', () => {
  it('builds lowercase room namespaces and wss room URLs', () => {
    expect(relayNamespace('k7m4p')).toBe('hilo-v2-k7m4p');
    expect(relayNamespace(' K7M4P ')).toBe('hilo-v2-k7m4p');
    expect(relayRoomUrl('K7M4P', DEFAULT_RELAY_BASE)).toBe('wss://relay.open-rooms.dev/rooms/hilo-v2-k7m4p');
    expect(relayRoomUrl('K7M4P', 'https://relay.example/')).toBe('wss://relay.example/rooms/hilo-v2-k7m4p');
  });

  it('normalises override bases and recognises host slugs', () => {
    expect(normalizeRelayBase('https://relay.example///')).toBe('wss://relay.example');
    expect(normalizeRelayBase('http://localhost:8787/')).toBe('ws://localhost:8787');
    expect(getRelayBase()).toBe(DEFAULT_RELAY_BASE);
    expect(withWindow({ HILO_RELAY_URL: 'https://relay.example/' }, () => getRelayBase())).toBe('wss://relay.example');
    expect(isHostSlug('tv-abc123')).toBe(true);
    expect(isHostSlug('ph-abc123')).toBe(false);
    expect(isHostSlug(null)).toBe(false);
    expect(withWindow(undefined, () => relayDisabled())).toBe(false);
    expect(withWindow({ HILO_DISABLE_RELAY: true }, () => relayDisabled())).toBe(true);
  });
});

describe('PeerJS / ICE options', () => {
  it('uses reliable STUN servers on several ports and keeps direct paths preferred', () => {
    const opts = withWindow(undefined, () => getPeerOptions());
    expect(opts.host).toBe('0.peerjs.com');
    expect(opts.port).toBe(443);
    expect(opts.secure).toBe(true);
    expect(opts.key).toBe('peerjs');
    expect(opts.config.iceTransportPolicy).toBe('all');
    const urls: string[] = [];
    opts.config.iceServers.forEach((s: any) => {
      if (Array.isArray(s.urls)) urls.push.apply(urls, s.urls);
      else urls.push(s.urls);
    });
    expect(urls).toContain('stun:stun.cloudflare.com:3478');
    expect(urls).toContain('stun:stun.cloudflare.com:443');
    expect(urls).toContain('stun:stun.cloudflare.com:53');
    expect(urls).toContain('stun:stun.l.google.com:19302');
    expect(DEFAULT_STUN_URLS).toContain('stun:stun.cloudflare.com:3478');
    // Dead public TURN relays must not delay ICE gathering.
    expect(urls.join(' ')).not.toContain('0.peerjs.com');
    expect(urls.join(' ')).not.toContain('openrelay.metered.ca');
  });

  it('returns fresh default ICE server objects', () => {
    const a = getDefaultIceServers();
    const b = getDefaultIceServers();
    expect(a).not.toBe(b);
    expect((a[0].urls as string[]).slice()).toEqual((b[0].urls as string[]).slice());
    (a[0].urls as string[]).push('stun:mutated.example:3478');
    expect(b[0].urls).not.toContain('stun:mutated.example:3478');
  });

  it('appends TURN relays from window.HILO_ICE_SERVERS without dropping STUN', () => {
    const turn = {
      urls: ['turn:relay.example:3478?transport=udp', 'turn:relay.example:3478?transport=tcp', 'turns:relay.example:443?transport=tcp'],
      username: 'user',
      credential: 'secret',
    };
    const opts = withWindow({ HILO_ICE_SERVERS: [turn] }, () => getPeerOptions());
    expect(opts.config.iceTransportPolicy).toBe('all');
    const servers = opts.config.iceServers;
    expect(servers).toHaveLength(2);
    expect(servers[0].urls).toContain('stun:stun.cloudflare.com:3478');
    expect(servers[1]).toEqual(turn);
  });

  it('lets window.HILO_PEER_CONFIG override broker and ICE config', () => {
    const customConfig = { iceServers: [{ urls: 'stun:custom.example:3478' }] };
    const opts = withWindow(
      {
        HILO_ICE_SERVERS: [{ urls: 'turn:ignored.example:3478' }],
        HILO_PEER_CONFIG: { host: 'peer.example', port: 8443, path: '/peer', secure: true, key: 'mykey', config: customConfig },
      },
      () => getPeerOptions()
    );
    expect(opts.host).toBe('peer.example');
    expect(opts.port).toBe(8443);
    expect(opts.path).toBe('/peer');
    expect(opts.key).toBe('mykey');
    expect(opts.config).toBe(customConfig);
  });
});
