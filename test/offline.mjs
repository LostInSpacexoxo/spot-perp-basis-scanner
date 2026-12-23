import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

// Inherit the guard in CLI and lock-test subprocesses. Also cover native fetch.
process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || '') + ' --import=' + import.meta.url;
net.Socket.prototype.connect = function () {
  throw new Error('Offline test attempted a socket connection');
};
globalThis.fetch = async () => {
  throw new Error('Offline test attempted fetch');
};
syncBuiltinESMExports();
