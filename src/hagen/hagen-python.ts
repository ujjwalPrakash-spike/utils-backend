import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

const IMAGE = 'dockstation-hagen-python:1';
const DOCKER = '/usr/bin/docker';
const ENV = { PATH: '/usr/bin:/bin' };
const TIME_LIMIT_MS = 7_000;
const OUTPUT_LIMIT_BYTES = 16_384;

export const pythonInput = z
  .object({
    code: z.string().min(1).max(8_000),
    input: z.json().optional(),
  })
  .strict();

const pythonOutput = z.discriminatedUnion('ok', [
  z
    .object({ ok: z.literal(true), result: z.json(), stdout: z.string() })
    .strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);

export async function runPython(
  input: z.output<typeof pythonInput>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const payload = JSON.stringify(input);
  if (Buffer.byteLength(payload) > 24_576)
    throw new Error('The Python input exceeds the size limit.');
  const name = `dockstation-hagen-${randomUUID()}`;
  const started = performance.now();
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        DOCKER,
        [
          'run',
          '--rm',
          '--pull=never',
          '--interactive',
          '--name',
          name,
          '--network=none',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--user=65532:65532',
          '--pids-limit=16',
          '--memory=192m',
          '--memory-swap=192m',
          '--cpus=1',
          '--ulimit=cpu=4:4',
          '--ulimit=nofile=32:32',
          '--tmpfs=/work:rw,noexec,nosuid,nodev,size=16m,mode=1777',
          '--log-driver=none',
          IMAGE,
        ],
        { env: ENV, stdio: ['pipe', 'pipe', 'ignore'] },
      );
      const chunks: Buffer[] = [];
      let total = 0;
      let failure: string | undefined;
      const terminate = (message: string) => {
        failure ??= message;
        child.kill('SIGKILL');
      };
      const timeout = setTimeout(
        () => terminate('Python ran out of time.'),
        TIME_LIMIT_MS,
      );
      const abort = () => terminate('Python was cancelled.');
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      child.stdout.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > OUTPUT_LIMIT_BYTES)
          terminate('Python output exceeded the limit.');
        else chunks.push(chunk);
      });
      child.stdin.on('error', () => {
        // A worker that exits early closes its input pipe before its exit status.
      });
      child.once('error', () => {
        failure ??= 'The isolated Python worker could not start.';
      });
      child.once('close', (code) => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        if (failure || code !== 0)
          reject(
            new Error(
              failure ??
                'The isolated Python worker is unavailable or exceeded its limits.',
            ),
          );
        else resolve(Buffer.concat(chunks).toString('utf8'));
      });
      child.stdin.end(payload);
    });
    signal?.throwIfAborted();
    const parsed = pythonOutput.parse(JSON.parse(output));
    return { ...parsed, runtimeMs: Math.round(performance.now() - started) };
  } finally {
    await new Promise<void>((resolve) => {
      execFile(
        DOCKER,
        ['rm', '--force', name],
        { env: ENV, timeout: 2_000 },
        () => resolve(),
      );
    });
  }
}
