// 终端按键解析: 把 raw 模式下读到的字节流变成 Key 事件。纯逻辑,不碰 stdin。
// 支持: 普通字符(含中文 / emoji)、回车 / 换行 / Tab / 退格 / Esc、方向键与 Home / End / Delete、
// Ctrl / Alt 组合、括号粘贴(\e[200~ … \e[201~,可跨数据块)。

export interface Key {
  /** char(text 是字符) / paste(text 是整段) / enter / newline / tab / shifttab / backspace / delete / esc /
   *  up / down / left / right / home / end / ctrl+<字母> / alt+<字母> / alt+backspace */
  name: string;
  text?: string;
}

const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';
const CSI_RE = /^\u001b\[([0-9;]*)([@-~])/;
const SS3_RE = /^\u001bO([A-Za-z])/;
const CSI_ANY_RE = /^\u001b\[[0-?]*[ -/]*[@-~]/;

const ARROWS: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'shifttab' };
const TILDE: Record<string, string> = { '1': 'home', '7': 'home', '4': 'end', '8': 'end', '3': 'delete' };

const normalizeNewlines = (s: string) => s.replace(/\r\n?/g, '\n');

export class KeyParser {
  private inPaste = false;
  private pasteBuf = '';

  feed(s: string): Key[] {
    const out: Key[] = [];
    let i = 0;

    // 没有括号粘贴标记的终端: 一次到达、中间含换行的多字符数据块当作粘贴(否则第一个换行就会提交)
    if (!this.inPaste && s.length > 1 && !s.includes('\u001b') && /[\r\n]/.test(s.slice(0, -1))) {
      return [{ name: 'paste', text: normalizeNewlines(s).replace(/\n+$/, '') }];
    }

    while (i < s.length) {
      if (this.inPaste) {
        const end = s.indexOf(PASTE_END, i);
        if (end < 0) { this.pasteBuf += s.slice(i); return out; }
        this.pasteBuf += s.slice(i, end);
        out.push({ name: 'paste', text: normalizeNewlines(this.pasteBuf) });
        this.pasteBuf = '';
        this.inPaste = false;
        i = end + PASTE_END.length;
        continue;
      }
      const c = s[i];
      if (c === '\u001b') {
        if (s.startsWith(PASTE_START, i)) { this.inPaste = true; i += PASTE_START.length; continue; }
        const rest = s.slice(i);
        const csi = CSI_RE.exec(rest);
        if (csi) {
          i += csi[0].length;
          const name = csi[2] === '~' ? TILDE[csi[1].split(';')[0]] : ARROWS[csi[2]];
          if (name) out.push({ name });
          continue;
        }
        const ss3 = SS3_RE.exec(rest);
        if (ss3) {
          i += ss3[0].length;
          const name = ARROWS[ss3[1]];
          if (name) out.push({ name });
          continue;
        }
        const generic = CSI_ANY_RE.exec(rest);
        if (generic) { i += generic[0].length; continue; } // 未知序列: 整个丢弃
        const next = s[i + 1];
        if (next === undefined) { out.push({ name: 'esc' }); i += 1; continue; }
        i += 2;
        if (next === '\r' || next === '\n') out.push({ name: 'newline' });
        else if (next === '\u007f') out.push({ name: 'alt+backspace' });
        else if (next === 'b' || next === 'f') out.push({ name: `alt+${next}` });
        continue;
      }
      const cp = s.codePointAt(i)!;
      const ch = String.fromCodePoint(cp);
      i += ch.length;
      if (c === '\r') out.push({ name: 'enter' });
      else if (c === '\n') out.push({ name: 'newline' });
      else if (c === '\t') out.push({ name: 'tab' });
      else if (c === '\u007f' || c === '\b') out.push({ name: 'backspace' });
      else if (cp >= 1 && cp <= 26) out.push({ name: `ctrl+${String.fromCharCode(96 + cp)}` });
      else if (cp < 0x20) continue;
      else out.push({ name: 'char', text: ch });
    }
    return out;
  }
}
