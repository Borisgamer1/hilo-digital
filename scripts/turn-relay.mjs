// Minimal TURN relay (RFC 5766/8656) over TCP for the mDNS-enabled E2E test.
// Only a test helper: one UDP relay allocation per TCP connection, IPv4,
// long-term credentials, CreatePermission/ChannelBind, Send/Data indications.
import net from 'node:net';
import dgram from 'node:dgram';
import crypto from 'node:crypto';

const MAGIC = 0x2112a442;
const MAGIC_BUF = Buffer.from([0x21, 0x12, 0xa4, 0x42]);

const ATTR = {
  USERNAME: 0x0006,
  MESSAGE_INTEGRITY: 0x0008,
  ERROR_CODE: 0x0009,
  CHANNEL_NUMBER: 0x000c,
  LIFETIME: 0x000d,
  XOR_PEER_ADDRESS: 0x0012,
  DATA: 0x0013,
  REALM: 0x0014,
  NONCE: 0x0015,
  XOR_RELAYED_ADDRESS: 0x0016,
  REQUESTED_TRANSPORT: 0x0019,
  XOR_MAPPED_ADDRESS: 0x0020,
  SOFTWARE: 0x8022,
  FINGERPRINT: 0x8028,
};

const CLASS_REQUEST = 0x0000;
const CLASS_INDICATION = 0x0010;
const CLASS_SUCCESS = 0x0100;
const CLASS_ERROR = 0x0110;

const METHOD_ALLOCATE = 0x0003;
const METHOD_REFRESH = 0x0004;
const METHOD_CREATE_PERMISSION = 0x0008;
const METHOD_CHANNEL_BIND = 0x0009;
const METHOD_SEND = 0x0006;
const METHOD_DATA = 0x0007;

const TCP_PADDING = Buffer.alloc(4);

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pad4(n) {
  return (4 - (n % 4)) % 4;
}

function stunType(method, cls) {
  return (method & 0x000f) | ((method & 0x0070) << 1) | ((method & 0x0f80) << 2) | (cls & 0x0010) | (cls & 0x0100);
}

function parseStun(buf) {
  if (buf.length < 20) return null;
  const type = buf.readUInt16BE(0);
  if (type & 0xc000) return null;
  const length = buf.readUInt16BE(2);
  if (buf.length < 20 + length) return null;
  const clazz = type & 0x0110;
  const method = type & 0x000f;
  const msg = {
    raw: buf.subarray(0, 20 + length),
    type,
    method: method | ((type >> 1) & 0x0070) | ((type >> 2) & 0x0f80),
    clazz,
    txid: buf.subarray(8, 20),
    attrs: [],
  };
  let off = 20;
  const end = 20 + length;
  while (off + 4 <= end) {
    const t = buf.readUInt16BE(off);
    const len = buf.readUInt16BE(off + 2);
    const valStart = off + 4;
    const valEnd = valStart + len;
    if (valEnd > end) break;
    msg.attrs.push({ type: t, value: buf.subarray(valStart, valEnd), offset: off, valueOffset: valStart });
    off = valEnd + pad4(len);
  }
  return msg;
}

function getAttr(msg, type) {
  for (let i = 0; i < msg.attrs.length; i++) if (msg.attrs[i].type === type) return msg.attrs[i];
  return null;
}

function allAttrs(msg, type) {
  const out = [];
  for (let i = 0; i < msg.attrs.length; i++) if (msg.attrs[i].type === type) out.push(msg.attrs[i]);
  return out;
}

function attr(type, value) {
  const len = value.length;
  const buf = Buffer.alloc(4 + len + pad4(len));
  buf.writeUInt16BE(type, 0);
  buf.writeUInt16BE(len, 2);
  value.copy(buf, 4);
  return buf;
}

function attrError(code, reason) {
  const r = Buffer.from(String(reason), 'utf8');
  const val = Buffer.alloc(4 + r.length);
  val[2] = Math.floor(code / 100);
  val[3] = code % 100;
  r.copy(val, 4);
  return attr(ATTR.ERROR_CODE, val);
}

function attrXorAddress(type, ip, port) {
  const val = Buffer.alloc(8);
  val[1] = 0x01;
  val.writeUInt16BE((port ^ (MAGIC >>> 16)) & 0xffff, 2);
  const parts = ip.split('.').map(Number);
  const ipNum = (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0) ^ MAGIC;
  val.writeUInt32BE(ipNum >>> 0, 4);
  return attr(type, val);
}

function decodeXorValue(value) {
  if (!value || value.length < 8 || value[1] !== 0x01) return null;
  const port = value.readUInt16BE(2) ^ (MAGIC >>> 16);
  const ipNum = (value.readUInt32BE(4) ^ MAGIC) >>> 0;
  const ip = [ipNum >>> 24, (ipNum >>> 16) & 0xff, (ipNum >>> 8) & 0xff, ipNum & 0xff].join('.');
  return { ip, port, family: 4 };
}

function readXorAddress(msg, type) {
  const a = getAttr(msg, type);
  return a ? decodeXorValue(a.value) : null;
}

function buildMessage(method, cls, txid, attrs, key) {
  const type = stunType(method, cls);
  let body = attrs.length ? Buffer.concat(attrs) : Buffer.alloc(0);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  header.writeUInt32BE(MAGIC, 4);
  Buffer.from(txid).copy(header, 8);

  if (key) {
    const pre = Buffer.concat([header, body]);
    pre.writeUInt16BE(body.length + 24, 2);
    const hmac = crypto.createHmac('sha1', key).update(pre).digest();
    body = Buffer.concat([body, attr(ATTR.MESSAGE_INTEGRITY, hmac)]);
  }
  // FINGERPRINT after MESSAGE-INTEGRITY (header length includes fingerprint).
  const fingerprintOffset = 20 + body.length;
  const withFpHeader = Buffer.concat([header, body]);
  withFpHeader.writeUInt16BE(fingerprintOffset + 8 - 20, 2);
  const fp = (crc32(withFpHeader) ^ 0x5354554e) >>> 0;
  const fpVal = Buffer.alloc(4);
  fpVal.writeUInt32BE(fp, 0);
  body = Buffer.concat([body, attr(ATTR.FINGERPRINT, fpVal)]);
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function verifyIntegrity(msg, key) {
  const mi = getAttr(msg, ATTR.MESSAGE_INTEGRITY);
  if (!mi || mi.value.length !== 20) return false;
  const input = Buffer.from(msg.raw.subarray(0, mi.offset));
  input.writeUInt16BE(mi.offset + 24 - 20, 2);
  const expected = crypto.createHmac('sha1', key).update(input).digest();
  return crypto.timingSafeEqual(expected, mi.value);
}

function encodeChannelData(channel, data) {
  const padded = data.length + pad4(data.length);
  const buf = Buffer.alloc(4 + padded);
  buf.writeUInt16BE(channel, 0);
  buf.writeUInt16BE(data.length, 2);
  data.copy(buf, 4);
  return buf;
}

function encodeDataIndication(txid, peer, data) {
  const body = Buffer.concat([attrXorAddress(ATTR.XOR_PEER_ADDRESS, peer.ip, peer.port), attr(ATTR.DATA, data)]);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(stunType(METHOD_DATA, CLASS_INDICATION), 0);
  header.writeUInt32BE(MAGIC, 4);
  txid.copy(header, 8);
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

export function startTurnRelay(options = {}) {
  const username = options.username || 'hilo';
  const credential = options.credential || 'hilo-e2e';
  const realm = options.realm || 'hilo.test';
  const host = options.host || '127.0.0.1';
  const lifetime = options.lifetime || 600;
  const nonce = crypto.randomBytes(16).toString('hex');
  const stats = { allocations: 0, permissions: 0, channelBinds: 0, sends: 0, received: 0 };

  function authKey(user) {
    return crypto.createHash('md5').update(user + ':' + realm + ':' + credential).digest();
  }

  function makeAllocation(tcp, clientAddr) {
    const alloc = {
      tcp,
      relayPort: 0,
      username: null,
      key: null,
      perms: new Set(),
      channels: new Map(),
      channelPeers: new Map(),
      udp: null,
      closed: false,
    };
    alloc.udp = dgram.createSocket('udp4');
    alloc.udp.on('message', function (data, rinfo) {
      if (alloc.closed) return;
      stats.received += 1;
      const peer = { ip: rinfo.address, port: rinfo.port };
      if (!alloc.perms.has(peer.ip)) return;
      const peerKey = peer.ip + ':' + peer.port;
      const ch = alloc.channelPeers.get(peerKey);
      let frame;
      if (ch !== undefined) frame = encodeChannelData(ch, data);
      else frame = encodeDataIndication(Buffer.alloc(12), peer, data);
      writeFrame(tcp, frame);
    });
    alloc.udp.on('error', function () { /* socket closed or transient */ });
    alloc.udp.bind(0, host);
    return alloc;
  }

  function writeFrame(tcp, frame) {
    if (!tcp.destroyed) tcp.write(frame);
  }

  function sendError(tcp, msg, code, reason, extra) {
    const attrs = [attrError(code, reason)].concat(extra || []);
    writeFrame(tcp, buildMessage(msg.method, CLASS_ERROR, msg.txid, attrs));
  }

  function handleRequest(conn, msg) {
    const alloc = conn.alloc;
    const userAttr = getAttr(msg, ATTR.USERNAME);
    const realmAttr = getAttr(msg, ATTR.REALM);
    const nonceAttr = getAttr(msg, ATTR.NONCE);
    const mi = getAttr(msg, ATTR.MESSAGE_INTEGRITY);
    const authChallenge = [attr(ATTR.REALM, Buffer.from(realm, 'utf8')), attr(ATTR.NONCE, Buffer.from(nonce, 'utf8'))];

    const providedUser = userAttr ? userAttr.value.toString('utf8') : '';
    const providedRealm = realmAttr ? realmAttr.value.toString('utf8') : '';
    const providedNonce = nonceAttr ? nonceAttr.value.toString('utf8') : '';
    const key = providedUser ? authKey(providedUser) : null;
    const authed =
      !!mi &&
      key &&
      providedRealm === realm &&
      providedNonce === nonce &&
      verifyIntegrity(msg, key);

    if (!authed) {
      if (msg.clazz !== CLASS_REQUEST) return;
      // Binding requests are handled without auth (some stacks probe first).
      if (msg.method !== METHOD_ALLOCATE && msg.method !== METHOD_REFRESH && msg.method !== METHOD_CREATE_PERMISSION && msg.method !== METHOD_CHANNEL_BIND) {
        sendError(conn.tcp, msg, 400, 'Bad Request');
        return;
      }
      sendError(conn.tcp, msg, 401, 'Unauthorized', authChallenge);
      return;
    }

    if (msg.method === METHOD_ALLOCATE) {
      if (alloc) {
        sendError(conn.tcp, msg, 437, 'Allocation Mismatch', authChallenge);
        return;
      }
      const rt = getAttr(msg, ATTR.REQUESTED_TRANSPORT);
      const proto = rt && rt.value.length >= 1 ? rt.value[0] : 0;
      if (proto !== 17) {
        sendError(conn.tcp, msg, 442, 'Unsupported Transport Protocol');
        return;
      }
      const created = makeAllocation(conn.tcp, conn.clientAddr);
      conn.alloc = created;
      created.pendingAllocate = msg;
      created.username = providedUser;
      created.key = key;
      // Wait until the relay socket is bound to know its port.
      created.udp.once('listening', function () {
        if (created.closed) return;
        const addr = created.udp.address();
        created.relayPort = addr.port;
        stats.allocations += 1;
        const attrs = [
          attrXorAddress(ATTR.XOR_RELAYED_ADDRESS, addr.address, addr.port),
          attrXorAddress(ATTR.XOR_MAPPED_ADDRESS, conn.remoteIp, conn.remotePort),
          attr(ATTR.LIFETIME, uint32(lifetime)),
        ];
        writeFrame(conn.tcp, buildMessage(METHOD_ALLOCATE, CLASS_SUCCESS, msg.txid, attrs, key));
      });
      return;
    }

    if (!alloc) {
      sendError(conn.tcp, msg, 437, 'Allocation Mismatch', authChallenge);
      return;
    }
    alloc.key = key;
    alloc.username = providedUser;

    if (msg.method === METHOD_REFRESH) {
      const lt = getAttr(msg, ATTR.LIFETIME);
      const requested = lt && lt.value.length === 4 ? lt.value.readUInt32BE(0) : lifetime;
      const result = requested === 0 ? 0 : Math.min(requested, lifetime);
      writeFrame(conn.tcp, buildMessage(METHOD_REFRESH, CLASS_SUCCESS, msg.txid, [attr(ATTR.LIFETIME, uint32(result))], key));
      return;
    }

    if (msg.method === METHOD_CREATE_PERMISSION) {
      const peers = allAttrs(msg, ATTR.XOR_PEER_ADDRESS);
      if (peers.length === 0) {
        sendError(conn.tcp, msg, 400, 'Bad Request');
        return;
      }
      for (let i = 0; i < peers.length; i++) {
        const p = decodeXorValue(peers[i].value);
        if (p) alloc.perms.add(p.ip);
      }
      stats.permissions += 1;
      writeFrame(conn.tcp, buildMessage(METHOD_CREATE_PERMISSION, CLASS_SUCCESS, msg.txid, [], key));
      return;
    }

    if (msg.method === METHOD_CHANNEL_BIND) {
      const chAttr = getAttr(msg, ATTR.CHANNEL_NUMBER);
      const peer = readXorAddress(msg, ATTR.XOR_PEER_ADDRESS);
      if (!chAttr || chAttr.value.length < 2 || !peer) {
        sendError(conn.tcp, msg, 400, 'Bad Request');
        return;
      }
      const ch = chAttr.value.readUInt16BE(0);
      if (ch < 0x4000 || ch > 0x7fff) {
        sendError(conn.tcp, msg, 400, 'Bad Request');
        return;
      }
      alloc.perms.add(peer.ip);
      alloc.channels.set(peer.ip + ':' + peer.port, ch);
      alloc.channelPeers.set(peer.ip + ':' + peer.port, ch);
      stats.channelBinds += 1;
      writeFrame(conn.tcp, buildMessage(METHOD_CHANNEL_BIND, CLASS_SUCCESS, msg.txid, [], key));
      return;
    }

    sendError(conn.tcp, msg, 400, 'Bad Request');
  }

  function handleSendIndication(conn, msg) {
    const alloc = conn.alloc;
    if (!alloc || alloc.closed) return;
    const peer = readXorAddress(msg, ATTR.XOR_PEER_ADDRESS);
    const dataAttr = getAttr(msg, ATTR.DATA);
    if (!peer || !dataAttr) return;
    if (!alloc.perms.has(peer.ip)) return;
    stats.sends += 1;
    alloc.udp.send(dataAttr.value, peer.port, peer.ip, function () { /* ignore */ });
  }

  function handleChannelData(conn, channel, data) {
    const alloc = conn.alloc;
    if (!alloc || alloc.closed) return;
    let peerKey = null;
    alloc.channels.forEach(function (ch, key) {
      if (ch === channel) peerKey = key;
    });
    if (!peerKey) return;
    const parts = peerKey.split(':');
    const ip = parts[0];
    const port = Number(parts[1]);
    if (!alloc.perms.has(ip)) return;
    stats.sends += 1;
    alloc.udp.send(data, port, ip, function () { /* ignore */ });
  }

  function closeAllocation(conn) {
    const alloc = conn.alloc;
    if (!alloc) return;
    conn.alloc = null;
    alloc.closed = true;
    try {
      alloc.udp.close();
    } catch (e) { /* ignore */ }
  }

  const sockets = new Set();
  const server = net.createServer(function (tcp) {
    sockets.add(tcp);
    const conn = {
      tcp,
      alloc: null,
      buffer: Buffer.alloc(0),
      remoteIp: tcp.remoteAddress ? tcp.remoteAddress.replace(/^::ffff:/, '') : host,
      remotePort: tcp.remotePort || 0,
      clientAddr: '',
    };
    tcp.setNoDelay(true);
    tcp.on('data', function (chunk) {
      conn.buffer = Buffer.concat([conn.buffer, chunk]);
      while (conn.buffer.length >= 4) {
        const first = conn.buffer[0];
        const isChannel = (first & 0xc0) === 0x40;
        if (isChannel) {
          const len = conn.buffer.readUInt16BE(2);
          const total = 4 + len + pad4(len);
          if (conn.buffer.length < total) return;
          const channel = conn.buffer.readUInt16BE(0);
          const data = conn.buffer.subarray(4, 4 + len);
          conn.buffer = conn.buffer.subarray(total);
          handleChannelData(conn, channel, data);
        } else {
          if (conn.buffer.length < 20) return;
          const len = conn.buffer.readUInt16BE(2);
          const total = 20 + len;
          if (conn.buffer.length < total) return;
          const raw = conn.buffer.subarray(0, total);
          conn.buffer = conn.buffer.subarray(total);
          const msg = parseStun(raw);
          if (!msg) continue;
          if (msg.clazz === CLASS_REQUEST) handleRequest(conn, msg);
          else if (msg.clazz === CLASS_INDICATION && msg.method === METHOD_SEND) handleSendIndication(conn, msg);
        }
      }
    });
    const cleanup = function () {
      sockets.delete(tcp);
      closeAllocation(conn);
    };
    tcp.on('close', cleanup);
    tcp.on('error', cleanup);
  });

  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(options.port || 0, host, function () {
      server.removeListener('error', reject);
      const addr = server.address();
      resolve({
        url: 'turn:' + host + ':' + addr.port + '?transport=tcp',
        username,
        credential,
        stats,
        close: function () {
          return new Promise(function (done) {
            sockets.forEach(function (sock) {
              try { sock.destroy(); } catch (e) { /* ignore */ }
            });
            server.close(function () { done(); });
          });
        },
      });
    });
  });
}

function uint32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

// Allow running directly for a manual probe: node scripts/turn-relay.mjs
if (import.meta.url === 'file://' + process.argv[1]) {
  startTurnRelay({}).then(function (relay) {
    console.log('TURN relay: ' + relay.url + ' ' + relay.username + '/' + relay.credential);
    const timer = setInterval(function () {
      console.log('stats ' + JSON.stringify(relay.stats));
    }, 5000);
    timer.unref();
  }).catch(function (err) {
    console.error(err);
    process.exit(1);
  });
}
