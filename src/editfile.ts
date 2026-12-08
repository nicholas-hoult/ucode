// Ctrl+G: 把当前输入交给 $VISUAL / $EDITOR,保存后读回来。没设置编辑器就什么都不做。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function editInEditor(text: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const editor = env.VISUAL || env.EDITOR;
  if (!editor) return null;
  const file = path.join(os.tmpdir(), `ucode-edit-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(file, text, 'utf8');
  try {
    const r = spawnSync(editor, [file], { stdio: 'inherit' });
    if (r.status !== 0) return null;
    return fs.readFileSync(file, 'utf8');
  } finally {
    fs.rmSync(file, { force: true });
  }
}
