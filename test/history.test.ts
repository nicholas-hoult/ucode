import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendHistory, isSensitive, loadHistory, loadHistoryEntries, parseHistoryLine, shouldRecord } from '../src/history.ts';

let dir: string; let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-hist-')); file = path.join(dir, 'sub', 'history'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('敏感内容过滤', () => {
  it('识别 sk-ant- 开头的 key', () => {
    expect(isSensitive('我的 key 是 sk-ant-api03-abcdEFGH')).toBe(true);
    expect(isSensitive('sk-ant-')).toBe(true);
    expect(isSensitive('普通提示 sk-test')).toBe(false);
  });
  it('shouldRecord: 空白、敏感、与上一条重复都不记录', () => {
    expect(shouldRecord('  ', undefined)).toBe(false);
    expect(shouldRecord('sk-ant-xxxxxx', undefined)).toBe(false);
    expect(shouldRecord('hi', 'hi')).toBe(false);
    expect(shouldRecord('hi', 'ho')).toBe(true);
  });
});

describe('历史文件', () => {
  it('追加、读取(最新在前,供 readline 使用)、权限 600', () => {
    appendHistory(file, '第一条');
    appendHistory(file, '第二条\n含换行');
    expect(loadHistory(file)).toEqual(['第二条\n含换行', '第一条']);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
  it('敏感内容不会落盘', () => {
    appendHistory(file, '用 sk-ant-api03-SECRETSECRET 调用');
    appendHistory(file, '正常');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('sk-ant-');
    expect(loadHistory(file)).toEqual(['正常']);
  });
  it('旧的 JSON 字符串行仍能读,新写入带时间', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify('旧提示') + '\n');
    appendHistory(file, '新提示', 1000, 1_700_000_000_000);
    const entries = loadHistoryEntries(file);
    expect(entries.map((e) => e.text)).toEqual(['新提示', '旧提示']);
    expect(entries[0].at).toBe(1_700_000_000_000);
    expect(entries[1].at).toBeUndefined();
    expect(parseHistoryLine('{')).toBeNull();
  });
  it('连续重复只存一条;文件不存在返回空;损坏行被忽略', () => {
    expect(loadHistory(file)).toEqual([]);
    appendHistory(file, 'a'); appendHistory(file, 'a');
    fs.appendFileSync(file, 'not json\n');
    expect(loadHistory(file)).toEqual(['a']);
  });
  it('超过上限时裁剪旧记录,且权限仍为 600', () => {
    for (let i = 0; i < 12; i++) appendHistory(file, `p${i}`, 5);
    expect(loadHistory(file)).toEqual(['p11', 'p10', 'p9', 'p8', 'p7']);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
