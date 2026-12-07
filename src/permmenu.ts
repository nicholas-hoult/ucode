// 权限菜单(交互 TTY): 圆角框内展示将要执行的操作(Bash 命令 / Edit 的 diff / Write 预览),
// 下面是编号选项,↑↓ 选择、Enter 确认、数字键直选、Esc 拒绝。纯函数,不碰终端。
import { displayWidth, wrapAnsi } from './markdown.ts';
import { diffPreview, truncateWidth } from './richview.ts';
import { briefInput } from './render.ts';
import type { Style } from './render.ts';
import type { Key } from './keys.ts';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const lineArr = (s: string) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));

/** 「直接拒绝」: Esc / n 的返回值,不是菜单里的某一项,不追问说明 */
export const QUICK_DENY = 3;

/** 选项文案;下标即返回值: 0 允许 / 1 本会话总是 / 2 拒绝并追问说明(另有 QUICK_DENY = 直接拒绝) */
export function permissionOptions(toolName: string): string[] {
  return ['允许', `允许,本会话内不再询问 ${toolName}`, '拒绝,并告诉 Claude 怎么改'];
}

export interface MenuInput {
  toolName: string;
  input: Record<string, unknown>;
  selected: number;
  /** 整个框的宽度(列) */
  width: number;
  /** 框内操作内容最多多少行(超出折叠),用来保证整个菜单放得进屏幕 */
  maxContent: number;
  style: Style;
}

interface Section { title: string; lines: string[] }

function describeSection(toolName: string, input: Record<string, unknown>, style: Style, inner: number, max: number): Section {
  const file = str(input.file_path) || str(input.path);
  if (toolName === 'Bash') {
    const lines = lineArr(str(input.command)).flatMap((l) => wrapAnsi(l, inner - 2, '  ', '  '));
    if (str(input.description)) lines.push(style.dim(`  说明: ${str(input.description)}`));
    return { title: 'Bash 命令', lines };
  }
  if (toolName === 'Edit' || toolName === 'MultiEdit') {
    const pairs = Array.isArray(input.edits)
      ? (input.edits as Array<Record<string, unknown>>).map((e) => ({ o: str(e.old_string), n: str(e.new_string) }))
      : [{ o: str(input.old_string), n: str(input.new_string) }];
    const add = pairs.reduce((n, p) => n + lineArr(p.n).length, 0);
    const del = pairs.reduce((n, p) => n + lineArr(p.o).length, 0);
    return {
      title: '修改文件',
      lines: [`${style.bold(file)} ${style.dim(`(+${add} −${del})`)}`, ...pairs.flatMap((p) => diffPreview(p.o, p.n, style, max))],
    };
  }
  if (toolName === 'Write') {
    const body = lineArr(str(input.content));
    return {
      title: '写入文件',
      lines: [`${style.bold(file)} ${style.dim(`(新内容 ${body.length} 行)`)}`, ...body.slice(0, max).map((l) => style.green(`    + ${l}`))],
    };
  }
  return { title: toolName, lines: wrapAnsi(briefInput(input, 400), inner - 2, '  ', '  ') };
}

/** 整个菜单的屏幕行: 框 + 框外一行操作提示 */
export function renderPermissionMenu(i: MenuInput): string[] {
  const { style } = i;
  const inner = Math.max(10, i.width - 4);
  const sec = describeSection(i.toolName, i.input, style, inner, i.maxContent);
  let content = sec.lines;
  if (content.length > i.maxContent) {
    const keep = Math.max(1, i.maxContent - 1);
    content = [...content.slice(0, keep), style.dim(`    … 还有 ${content.length - keep} 行`)];
  }
  const opts = permissionOptions(i.toolName).map((label, idx) => {
    const text = `${idx === i.selected ? '❯' : ' '} ${idx + 1}. ${label}`;
    return idx === i.selected ? style.bold(style.cyan(text)) : text;
  });
  const body = [style.bold(style.yellow(sec.title)), '', ...content, '', style.bold('是否允许?'), ...opts];
  const bar = '─'.repeat(inner + 2);
  const frame = style.yellow;
  const rows = body.map((l) => {
    const t = truncateWidth(l, inner);
    return `${frame('│')} ${t}${' '.repeat(Math.max(0, inner - displayWidth(t)))} ${frame('│')}`;
  });
  return [frame(`╭${bar}╮`), ...rows, frame(`╰${bar}╯`), `  ${style.dim('↑↓ 选择 · Enter 确认 · 数字键直选 · Esc 直接拒绝')}`];
}

export interface MenuStep { sel: number; pick?: number }

/** 按键归约: 返回新的选中项,以及(若已确认)最终选择的下标。Esc / n 一律是 QUICK_DENY(直接拒绝,绝不是允许) */
export function menuKey(sel: number, count: number, key: Pick<Key, 'name' | 'text'>): MenuStep {
  switch (key.name) {
    case 'up': return { sel: (sel + count - 1) % count };
    case 'down': return { sel: (sel + 1) % count };
    case 'enter': return { sel, pick: sel };
    case 'esc': return { sel: count - 1, pick: QUICK_DENY };
    case 'char': {
      const t = (key.text ?? '').toLowerCase();
      if (t === 'n') return { sel: count - 1, pick: QUICK_DENY };
      const n = /^[1-9]$/.test(t) ? Number(t) - 1 : t === 'y' ? 0 : t === 'a' ? 1 : -1;
      return n >= 0 && n < count ? { sel: n, pick: n } : { sel };
    }
    default: return { sel };
  }
}
