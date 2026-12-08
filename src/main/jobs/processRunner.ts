import { spawn } from 'node:child_process';

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const MAX_CAPTURE = 256_000;

function appendBounded(current: string, chunk: Buffer): string {
  const next = current + chunk.toString('utf8');
  return next.length <= MAX_CAPTURE ? next : next.slice(next.length - MAX_CAPTURE);
}

export function runProcess(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('Canceled'));
      return;
    }
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
    });

    const stop = () => {
      if (child.exitCode !== null) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.unref();
      } else {
        child.kill('SIGTERM');
        const force = setTimeout(() => child.kill('SIGKILL'), 2_000);
        force.unref();
      }
    };
    options.signal?.addEventListener('abort', stop, { once: true });

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', stop);
      reject(error);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', stop);
      if (options.signal?.aborted) {
        reject(new Error('Canceled'));
        return;
      }
      resolve({ stdout, stderr, exitCode: code ?? -1 });
    });
  });
}
