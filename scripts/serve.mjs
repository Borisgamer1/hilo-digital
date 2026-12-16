// Local static server for the built app (dist/). Not needed in production.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticServer, listen } from './serve-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

const server = createStaticServer(dist);
listen(server, port, host)
  .then(function () {
    console.log('HiLo läuft lokal:');
    console.log('  TV:     http://localhost:' + port + '/');
    console.log('  Handy:  http://localhost:' + port + '/join.html');
    console.log('Beenden mit Strg+C.');
  })
  .catch(function (err) {
    console.error('Server konnte nicht starten:', err.message);
    process.exit(1);
  });

process.on('SIGTERM', function () { server.close(function () { process.exit(0); }); });
process.on('SIGINT', function () { server.close(function () { process.exit(0); }); });
