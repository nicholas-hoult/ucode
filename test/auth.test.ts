import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  backend, deleteKey, loadStoredKey, maskKey, resolveKey, saveKey, validKeyFormat, verifyKey, whoami,
} from '../src/auth.ts';
import { describeError, MSG_401, MSG_402, MSG_RETRY, redact } from '../src/errors.ts';
import { FAKE_KEY } from './helpers.ts';
import { startMockServer, type MockServer } from './mock-server.ts';

const saved: Record<string, string | undefined> = {};
let tmp: string;
const KEYS = ['HOME', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'UCODE_CREDENTIALS_BACKEND', 'UCODE_KEYCHAIN_SERVICE'];
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-auth-'));
  process.env.HOME = tmp;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.UCODE_CREDENTIALS_BACKEND = 'file';
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('凭证存取(文件后端)', () => {
  it('保存/读取/删除,权限 600', () => {
    saveKey(FAKE_KEY);
    const f = path.join(tmp, '.config', 'ucode', 'credentials');
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(loadStoredKey()).toBe(FAKE_KEY);
    expect(deleteKey()).toBe(true);
    expect(loadStoredKey()).toBeUndefined();
    expect(deleteKey()).toBe(false);
  });
  it('拒绝格式不合法的 key(含空白/引号/换行)', () => {
    for (const bad of ['', 'short', 'sk-ant xxxxxxxx', 'sk-ant-"x"xxxxxxxx', 'sk-ant-aaaa\nadd-x']) {
      expect(validKeyFormat(bad)).toBe(false);
      expect(() => saveKey(bad)).toThrow();
    }
  });
  it('ANTHROPIC_API_KEY 优先于存储', () => {
    saveKey(FAKE_KEY);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-from-env-9999';
    expect(resolveKey()).toEqual({ key: 'sk-ant-from-env-9999', source: 'env' });
    delete process.env.ANTHROPIC_API_KEY;
    expect(resolveKey()).toEqual({ key: FAKE_KEY, source: 'store' });
  });
  it('只显示末 4 位,whoami 不泄漏完整 key', () => {
    expect(maskKey(FAKE_KEY)).toBe('****1234');
    saveKey(FAKE_KEY);
    const w = whoami();
    expect(w).toContain('****1234');
    expect(w).not.toContain(FAKE_KEY);
    deleteKey();
    expect(whoami()).toContain('未登录');
  });
});

describe.runIf(process.platform === 'darwin')('macOS 钥匙串(独立 service: ucode-test)', () => {
  beforeEach(() => {
    process.env.HOME = saved.HOME!; // security 需要真实 HOME 才能找到登录钥匙串;仅使用独立 service 名 ucode-test
    process.env.UCODE_CREDENTIALS_BACKEND = 'keychain';
    process.env.UCODE_KEYCHAIN_SERVICE = 'ucode-test';
    deleteKey();
  });
  afterAll(() => {
    process.env.UCODE_KEYCHAIN_SERVICE = 'ucode-test';
    process.env.UCODE_CREDENTIALS_BACKEND = 'keychain';
    deleteKey();
  });
  it('保存/读取/覆盖/删除', () => {
    expect(backend()).toBe('keychain');
    saveKey(FAKE_KEY);
    expect(loadStoredKey()).toBe(FAKE_KEY);
    saveKey('sk-ant-second-key-5678');
    expect(loadStoredKey()).toBe('sk-ant-second-key-5678');
    expect(deleteKey()).toBe(true);
    expect(loadStoredKey()).toBeUndefined();
    // 清理确认: 钥匙串里已无 ucode-test 条目
    expect(() => execFileSync('security', ['find-generic-password', '-s', 'ucode-test', '-a', 'anthropic-api-key'], { stdio: 'ignore' })).toThrow();
  });
});

describe('verifyKey + 错误归类(本地 mock)', () => {
  let mock: MockServer;
  beforeAll(async () => { mock = await startMockServer(); });
  afterAll(async () => { await mock.close(); });
  beforeEach(() => { process.env.ANTHROPIC_BASE_URL = mock.url; mock.forceStatus = null; mock.requests.length = 0; });

  it('200 → 通过;请求为 1 token 的最小请求且带 x-api-key', async () => {
    expect(await verifyKey(FAKE_KEY)).toBeUndefined();
    const r = mock.requests.at(-1)!;
    expect(r.body.max_tokens).toBe(1);
    expect(r.headers['x-api-key']).toBe(FAKE_KEY);
  });
  it('401 / 402 / 429 / 529 → 中文提示', async () => {
    const cases: Array<[number, string]> = [[401, MSG_401], [402, MSG_402], [429, MSG_RETRY], [529, MSG_RETRY]];
    for (const [st, msg] of cases) {
      mock.forceStatus = st;
      expect(await verifyKey(FAKE_KEY)).toBe(msg);
    }
  });
  it('错误信息中不含 key', async () => {
    mock.forceStatus = 500;
    const e = await verifyKey(FAKE_KEY);
    expect(e).toBeDefined();
    expect(e).not.toContain(FAKE_KEY);
  });
  it('连接失败给出可读错误', async () => {
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1';
    expect(await verifyKey(FAKE_KEY)).toContain('无法连接');
  });
});

describe('errors', () => {
  it('redact 抹掉 key', () => {
    expect(redact(`bad ${FAKE_KEY} here`)).not.toContain('FAKEKEY');
  });
  it('describeError 按 status 与文本归类并脱敏', () => {
    expect(describeError({ status: 402 })).toBe(MSG_402);
    expect(describeError(new Error('credit balance is too low'))).toBe(MSG_402);
    expect(describeError(new Error(`oops ${FAKE_KEY}`))).not.toContain('FAKEKEY');
  });
});
