import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const FAKE_KEY = 'sk-ant-api03-FAKEKEYFORTESTSONLY-abcd1234';

export interface TestEnv {
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  cleanup(): void;
}

/** 隔离环境: 临时 HOME + 临时项目目录(取 realpath,与 SDK 的目录编码一致) */
export function makeEnv(extra: Record<string, string> = {}): TestEnv {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-test-')));
  const home = path.join(base, 'home');
  const cwd = path.join(base, 'proj');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    ANTHROPIC_API_KEY: FAKE_KEY,
    UCODE_CREDENTIALS_BACKEND: 'file',
    ...extra,
  };
  return { home, cwd, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

export interface RunResult { code: number | null; stdout: string; stderr: string }

export function runCli(t: TestEnv, args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/ucode.mjs'), ...args], {
      cwd: t.cwd,
      env: { ...t.env, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.input ?? '');
  });
}

export function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** 找到某 HOME 下指定会话的 JSONL */
export function findJsonl(home: string, sessionId: string): string | undefined {
  const root = path.join(home, '.claude', 'projects');
  if (!fs.existsSync(root)) return undefined;
  return walkFiles(root).find((f) => f.endsWith(`${sessionId}.jsonl`));
}
