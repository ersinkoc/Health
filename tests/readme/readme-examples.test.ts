/**
 * README example, verbatim. The Quick Start block is reproduced below between `README`
 * markers (imports omitted: they are hoisted to the top of this file and point at the
 * package source) and run. `db`, `redis` and `queue`, which the example takes for
 * granted, are stubs declared just before the block.
 *
 * The example asks for port 9000 on 0.0.0.0. The test binds an ephemeral port on
 * 127.0.0.1 instead: `net.Server.prototype.listen` is wrapped to check that it receives
 * the README's address and to listen on `{ port: 0, host: '127.0.0.1' }`. Every server
 * is closed after its test.
 *
 * This repo's `typecheck` covers src/ only, so the block is also type-checked from
 * README.md in memory under `strict`, against the package source.
 *
 * The drift guard at the bottom fails when the README changes without this file, and
 * checks that every name the block imports is exported by the package.
 */
import { readFileSync } from 'node:fs';
import { Server, type ListenOptions } from 'node:net';
import { resolve } from 'node:path';
import ts from 'typescript';
import { health } from '../../src/index';
import type { HealthServer, HealthStatus } from '../../src/types';

let servers: HealthServer[] = [];

beforeEach(() => {
  const listen = Server.prototype.listen;
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
    this: Server,
    options: ListenOptions
  ) {
    expect(options).toEqual({ port: 9000, host: '0.0.0.0' });
    return listen.call(this, { port: 0, host: '127.0.0.1' });
  } as typeof listen);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
});

async function get(server: HealthServer, path: string) {
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`);
  return { status: response.status, body: await response.json() };
}

/** The README's Quick Start, with stubs for its database, Redis and queue clients. */
async function quickStart(dependencies: { dbUp: boolean; lag: number }) {
  const db = {
    ping: async () => {
      if (!dependencies.dbUp) throw new Error('connect ECONNREFUSED postgres://app:s3cret@db:5432');
      return true;
    },
  };
  const redis = { ping: async () => 'PONG' };
  const queue = { lag: async () => dependencies.lag };
  const logs: unknown[][] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args);
  });

  // README:begin
  const server = await health.serve({
    port: 9000,
    checks: {
      // Resolving with any value (e.g. 'PONG') = healthy; throwing, rejecting or false = unhealthy
      database: () => db.ping(),
      redis: () => redis.ping(),
      // Return a CheckResult to report 'degraded' or attach metadata
      queue: async () => {
        const lag = await queue.lag();
        return { status: lag > 1000 ? 'degraded' : 'healthy', metadata: { lag } };
      },
    },
  });

  console.log(`Server running on http://0.0.0.0:${server.port}`);
  // README:end
  servers.push(server);
  return { server, logs };
}

describe('README examples', () => {
  it('Quick Start: every dependency up', async () => {
    const { server, logs } = await quickStart({ dbUp: true, lag: 10 });
    expect(server.port).toBeGreaterThan(0);
    expect(server.port).not.toBe(9000);
    expect(logs).toEqual([[`Server running on http://0.0.0.0:${server.port}`]]);

    const { status, body } = await get(server, '/health');
    expect(status).toBe(200);
    const report = body as HealthStatus;
    expect(report).toMatchObject({ status: 'healthy', score: 100 });
    expect(report.checks.database!.status).toBe('healthy');
    expect(report.checks.redis!.status).toBe('healthy');
    expect(report.checks.queue).toMatchObject({ status: 'healthy' });

    expect(await get(server, '/ready')).toEqual({ status: 200, body: { ready: true } });
    expect((await get(server, '/live')).status).toBe(200);
  });

  it('Quick Start: a lagging queue is degraded, a failing database is unhealthy', async () => {
    const { server } = await quickStart({ dbUp: false, lag: 1500 });
    const { status, body } = await get(server, '/health');
    // (0 + 100 + 50) / 3 = 50: degraded, which still answers 200
    expect(status).toBe(200);
    const report = body as HealthStatus;
    expect(report.status).toBe('degraded');
    expect(report.score).toBe(50);
    expect(report.checks.queue!.status).toBe('degraded');
    expect(report.checks.database!.status).toBe('unhealthy');
    // The password in the error message is redacted
    expect(JSON.stringify(report.checks.database)).toContain('ECONNREFUSED');
    expect(JSON.stringify(report)).not.toContain('s3cret');
  });
});

/**
 * Type-checks `code` as a module next to the tests under `strict`, with `@oxog/health`
 * resolved to the package source. Nothing is written to disk.
 */
function typeCheck(code: string): string[] {
  const fileName = resolve(__dirname, 'readme-block.ts');
  const options: ts.CompilerOptions = {
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts'],
    types: ['node'],
    paths: { '@oxog/health': [resolve(__dirname, '../../src/index.ts')] },
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...rest) =>
    name === fileName
      ? ts.createSourceFile(name, code, version)
      : getSourceFile(name, version, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => name === fileName || fileExists(name);
  const program = ts.createProgram([fileName], options, host);
  const source = program.getSourceFile(fileName);
  return [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ].map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('README drift guard', () => {
  const readme = readFileSync(resolve(__dirname, '../../README.md'), 'utf8');
  const blocks = [...readme.matchAll(/```(?:typescript|ts|tsx|js|javascript)\n([\s\S]*?)```/g)].map(
    (m) => m[1]!
  );
  const IMPORT = /^import\b[^;]*?\bfrom '([^']+)';$/gm;
  const normalize = (text: string) => text.replace(IMPORT, '').replace(/\s+/g, ' ').trim();

  it('every README example is reproduced verbatim in this file', () => {
    const source = readFileSync(resolve(__dirname, 'readme-examples.test.ts'), 'utf8');
    const reproduced = [...source.matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map(
      (m) => normalize(m[1]!)
    );
    // Quick Start
    expect(blocks).toHaveLength(1);
    expect(blocks.map(normalize)).toEqual(reproduced);
  });

  it('the README block type-checks (from README.md)', () => {
    const clients = [
      'declare const db: { ping(): Promise<boolean> };',
      "declare const redis: { ping(): Promise<'PONG'> };",
      'declare const queue: { lag(): Promise<number> };',
    ].join('\n');
    expect(typeCheck(`${clients}\n${blocks[0]!}`)).toEqual([]);
    // An unknown option is caught
    expect(typeCheck(`${clients}\n${blocks[0]!.replace('port: 9000', 'prot: 9000')}`)).not.toEqual([]);
  }, 30_000);

  it('every name the README block imports is exported by the package', async () => {
    const entry: Record<string, unknown> = await import('../../src/index');
    const imports = blocks.flatMap((block) => [...block.matchAll(IMPORT)]);
    expect(imports.map((m) => [m[0], m[1]])).toEqual([
      ["import { health } from '@oxog/health';", '@oxog/health'],
    ]);
    expect(typeof entry.health).toBe('object');
    expect(typeof (entry.health as { serve: unknown }).serve).toBe('function');
  });
});
