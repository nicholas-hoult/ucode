// BYOK 鉴权: 只使用 API key。存储在 macOS 钥匙串,其他平台退回 600 权限文件。
// 约束: key 绝不写入日志、配置、会话文件、错误信息;界面只显示末 4 位。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { credentialsFile } from './config.ts';
import { describeError, messageForStatus, redact } from './errors.ts';

const ACCOUNT = 'anthropic-api-key';

export const keychainService = () => process.env.UCODE_KEYCHAIN_SERVICE || 'ucode';
/** 默认 macOS 用钥匙串;UCODE_CREDENTIALS_BACKEND=file 可强制用文件(测试用) */
export function backend(): 'keychain' | 'file' {
  if (process.env.UCODE_CREDENTIALS_BACKEND === 'file') return 'file';
  return process.platform === 'darwin' ? 'keychain' : 'file';
}

export function maskKey(key: string): string {
  return `****${key.slice(-4)}`;
}

/** 基本格式检查: 可见 ASCII、无空白与引号(同时保证写入钥匙串命令安全) */
export function validKeyFormat(key: string): boolean {
  return /^[A-Za-z0-9_\-]{8,300}$/.test(key);
}

export function saveKey(key: string): void {
  if (!validKeyFormat(key)) throw new Error('key 格式不正确');
  if (backend() === 'keychain') {
    // 通过 stdin 交给 security -i,避免 key 出现在进程参数列表(ps)中
    const r = spawnSync('security', ['-i'], {
      input: `add-generic-password -U -s ${keychainService()} -a ${ACCOUNT} -w ${key}\n`,
      encoding: 'utf8',
    });
    if (r.status !== 0 || /error|failed/i.test(`${r.stderr}`)) {
      throw new Error('写入钥匙串失败');
    }
  } else {
    const f = credentialsFile();
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, key + '\n', { mode: 0o600 });
    fs.chmodSync(f, 0o600);
  }
}

export function loadStoredKey(): string | undefined {
  if (backend() === 'keychain') {
    try {
      const out = execFileSync('security', ['find-generic-password', '-s', keychainService(), '-a', ACCOUNT, '-w'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return out.trim() || undefined;
    } catch {
      return undefined;
    }
  }
  try {
    return fs.readFileSync(credentialsFile(), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

export function deleteKey(): boolean {
  if (backend() === 'keychain') {
    const r = spawnSync('security', ['delete-generic-password', '-s', keychainService(), '-a', ACCOUNT], { stdio: 'ignore' });
    return r.status === 0;
  }
  try { fs.unlinkSync(credentialsFile()); return true; } catch { return false; }
}

export interface ResolvedKey { key: string; source: 'env' | 'store' }

/** ANTHROPIC_API_KEY 优先于钥匙串 */
export function resolveKey(): ResolvedKey | undefined {
  const env = process.env.ANTHROPIC_API_KEY?.trim();
  if (env) return { key: env, source: 'env' };
  const stored = loadStoredKey();
  return stored ? { key: stored, source: 'store' } : undefined;
}

export function baseUrl(): string {
  return (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
}

/** 发一个 max_tokens=1 的最小请求验证 key。返回 undefined 表示通过,否则返回中文错误 */
export async function verifyKey(key: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${baseUrl()}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.UCODE_VERIFY_MODEL || 'claude-haiku-4-5', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return undefined;
    const known = messageForStatus(res.status);
    if (known) return known;
    const text = redact((await res.text().catch(() => '')).slice(0, 200));
    return `验证失败(HTTP ${res.status}): ${text}`;
  } catch (e) {
    return `无法连接到 API: ${describeError(e)}`;
  }
}

/** 隐藏输入读取一行。非 TTY 时直接读 stdin 的一行(便于脚本/测试) */
export function readHidden(prompt: string, input: NodeJS.ReadStream = process.stdin, out: NodeJS.WriteStream = process.stderr): Promise<string> {
  return new Promise((resolve) => {
    out.write(prompt);
    let buf = '';
    const isTTY = !!input.isTTY;
    if (isTTY) input.setRawMode(true);
    input.setEncoding('utf8');
    input.resume();
    const done = () => {
      input.off('data', onData);
      input.off('end', done);
      if (isTTY) input.setRawMode(false);
      input.pause();
      out.write('\n');
      resolve(buf.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') { buf = ''; return done(); } // Ctrl+C
        if (ch === '\u007f') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    input.on('data', onData);
    input.on('end', done);
  });
}

export async function login(): Promise<number> {
  const key = await readHidden('请粘贴 Anthropic API key(输入不会显示): ');
  if (!key) { console.error('未输入 key,已取消'); return 1; }
  if (!validKeyFormat(key)) { console.error('key 格式不正确'); return 1; }
  console.error('正在验证…');
  const err = await verifyKey(key);
  if (err) { console.error(`登录失败: ${err}`); return 1; }
  try { saveKey(key); } catch (e) { console.error(`登录失败: ${describeError(e)}`); return 1; }
  console.error(`登录成功,key ${maskKey(key)} 已保存到${backend() === 'keychain' ? 'macOS 钥匙串' : credentialsFile()}`);
  return 0;
}

export function whoami(): string {
  const r = resolveKey();
  if (!r) return '未登录(运行 ucode login,或设置 ANTHROPIC_API_KEY)';
  return `已登录: key ${maskKey(r.key)}(来源: ${r.source === 'env' ? '环境变量 ANTHROPIC_API_KEY' : backend() === 'keychain' ? '钥匙串' : '凭证文件'})`;
}
