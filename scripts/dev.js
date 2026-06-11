#!/usr/bin/env node
/**
 * Development runner: starts the API/WebSocket server (with watch reload) and
 * the Vite dev server together. The Vite config proxies /api and /ws to the
 * backend, so open http://localhost:5173 while developing.
 */
import { spawn } from 'node:child_process';

const procs = [
  spawn('node', ['--watch', 'server/src/index.js'], { stdio: 'inherit' }),
  spawn('npm', ['-w', 'client', 'run', 'dev'], { stdio: 'inherit' }),
];

function shutdown() {
  for (const p of procs) p.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
for (const p of procs) p.on('exit', shutdown);
