// One app process for the isolated load test's multi-process mode (SERVER_PROCS > 1). Started by environment.mjs via
// node:cluster with the same isolated environment variables; all processes share one port and the scratch database.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { createServer } = await import(path.join(root, 'backend/src/server.js'));
createServer().listen(Number(process.argv[2]), '127.0.0.1', () => process.send?.('listening'));
