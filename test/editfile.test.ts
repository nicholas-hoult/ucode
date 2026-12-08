// 为什么单独测: Ctrl+G 把输入交给外部编辑器。错了的样子: 没设 EDITOR 也去启动一个程序、
// 编辑器失败把原文弄丢、或者临时文件留在磁盘上。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { editInEditor } from '../src/editfile.ts';

describe('editInEditor', () => {
  it('没有 VISUAL / EDITOR 时返回 null', () => {
    expect(editInEditor('hi', {})).toBeNull();
  });
  it('编辑器改写文件后读回新内容', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-ed-'));
    const script = path.join(dir, 'ed.sh');
    fs.writeFileSync(script, '#!/bin/sh\nprintf replaced > "$1"\n', { mode: 0o755 });
    expect(editInEditor('old', { EDITOR: script })).toBe('replaced');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});