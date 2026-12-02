// Runs the installed `health` bin (scripts/check-package.mjs).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { version } = require('@oxog/health/package.json');
const bin = join(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'health.cmd' : 'health'
);

assert.equal(
  execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim(),
  `@oxog/health v${version}`
);
assert.match(execFileSync(bin, ['--help'], { encoding: 'utf8' }), /USAGE:/);

// `serve` starts (ESM bin) and stops on SIGTERM.
const child = spawn(bin, ['serve', '--port', '0', '--host', '127.0.0.1'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
let output = '';
const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`serve did not start: ${output}`)), 10_000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
    const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
    if (match) {
      clearTimeout(timer);
      resolve(Number(match[1]));
    }
  });
  child.once('exit', (code) => reject(new Error(`serve exited early (${code}): ${output}`)));
});
try {
  const out = execFileSync(
    bin,
    ['check', `http://127.0.0.1:${port}/health`, '--format', 'minimal'],
    { encoding: 'utf8' }
  );
  assert.equal(out.trim(), 'healthy');
} finally {
  child.kill('SIGTERM');
}
const [code] = await once(child, 'exit');
assert.equal(code, 0);
console.log('bin ok');
