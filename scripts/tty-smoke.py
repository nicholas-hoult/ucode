#!/usr/bin/env python3
"""TTY 冒烟脚本(不属于 vitest): 在伪终端里驱动 ucode,验证方向键历史、Tab 补全、
单键权限应答、Esc 中断、Ctrl+C 语义、颜色与 NO_COLOR、历史文件权限与隐私。
全程使用假 key + 本地 mock 服务 + 临时 HOME,不访问外网。用法: python3 scripts/tty-smoke.py"""
import os, pty, re, select, shutil, signal, stat, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAKE = 'sk-ant-api03-FAKEKEYFORTESTSONLY-abcd1234'
fails = []
# 输入框的提示符 `>` 单独着色,字节流里 `>` 与空格之间夹着 SGR 序列
PROMPT = r'>(?:\x1b\[[0-9;]*m)* '


def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name + (('  -- ' + extra) if (extra and not ok) else ''))
    if not ok: fails.append(name)

mock = subprocess.Popen(['node', os.path.join(ROOT, 'test/mock-server.ts')], stdout=subprocess.PIPE, text=True)
url = mock.stdout.readline().strip()

def session(no_color=False):
    base = tempfile.mkdtemp(prefix='ucode-tty-')
    home, proj = os.path.join(base, 'home'), os.path.join(base, 'proj')
    os.makedirs(home); os.makedirs(proj)
    env = {'PATH': os.environ['PATH'], 'HOME': home, 'ANTHROPIC_API_KEY': FAKE, 'UCODE_CREDENTIALS_BACKEND': 'file',
           'ANTHROPIC_BASE_URL': url, 'TERM': 'xterm-256color', 'CLAUDE_CODE_MAX_RETRIES': '0'}
    if no_color: env['NO_COLOR'] = '1'
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(proj)
        os.execvpe('node', ['node', os.path.join(ROOT, 'bin/ucode.mjs')], env)
    return pid, fd, home, base

class Term:
    def __init__(self, pid, fd): self.pid, self.fd, self.buf = pid, fd, ''
    def pump(self, t=0.1):
        r, _, _ = select.select([self.fd], [], [], t)
        if r:
            try: self.buf += os.read(self.fd, 65536).decode('utf8', 'replace')
            except OSError: return False
        return True
    def wait(self, pat, timeout=40, since=0):
        end = time.time() + timeout
        while time.time() < end:
            if re.search(pat, self.buf[since:]): return True
            if not self.pump(): break
        return bool(re.search(pat, self.buf[since:]))
    def send(self, s): os.write(self.fd, s.encode())
    def mark(self): return len(self.buf)

# ---------- 场景一: 彩色 TTY ----------
pid, fd, home, base = session()
t = Term(pid, fd)
check('启动横幅与提示符', t.wait(PROMPT) and '基于 Claude Agent SDK 构建' in t.buf)
m = t.mark(); t.send('你好\r')
check('流式回复 + 页脚(模型/会话/本轮/累计/上下文)', t.wait(r'── .*· 本轮 \$.* · 累计 \$.* · 上下文 \d+% ──', since=m), t.buf[m:][-300:])
check('页脚/样式使用了 ANSI 颜色', bool(re.search(r'\x1b\[(1|2|3\d)m', t.buf)))
m = t.mark(); t.send('/he\t'); time.sleep(0.5); t.pump(0.3)
check('Tab 补全 /he → /help', '/help' in t.buf[m:], t.buf[m:])
t.send('\x03'); time.sleep(0.3); t.pump(0.3)   # 空闲有输入: Ctrl+C 清空
m = t.mark(); t.send('\x1b[A'); time.sleep(0.5); t.pump(0.3)
check('↑ 回溯上一条历史', '你好' in t.buf[m:], t.buf[m:])
m = t.mark(); t.send('\r')
check('回溯的历史可再次提交', t.wait(r'── .*累计', since=m))
m = t.mark(); t.send('TOOL:Bash 干活\r')
check('权限菜单(圆角框 + 编号选项)', t.wait(r'Bash 命令', since=m) and t.wait(r'❯.*1\. 允许', since=m) and t.wait(r'3\. 拒绝', since=m))
m2 = t.mark(); t.send('\x1b[B')
check('↓ 移动选中项到 2', t.wait(r'❯.*2\. 允许,本会话内不再询问 Bash', since=m2), t.buf[m2:][-300:])
m2 = t.mark(); t.send('\x1b[A'); t.pump(0.3)
m2 = t.mark(); t.send('\r')
check('Enter 允许并执行(无需再按键)', t.wait(r'⎿', since=m2) and os.path.exists(os.path.join(base, 'proj', 'ucode-mock-touched.txt')))
t.wait(r'工具已执行完毕', since=m2); t.wait(r'── .*累计', since=m2)
m = t.mark(); t.send('SLOW 慢\r')
check('流式输出开始', t.wait(r'慢速开始', since=m))
m = t.mark(); t.send('\x1b')
check('Esc 中断当前轮', t.wait(r'已中断', since=m), t.buf[m:][-300:])
t.wait(PROMPT, since=m)
m = t.mark(); t.send(f'密钥 {FAKE} 不要保存\r'); t.wait(r'── .*累计', since=m)
time.sleep(0.5)
m = t.mark(); t.send('\x03')
check('空闲空行 Ctrl+C 第一次: 提示再按一次', t.wait(r'再按一次 Ctrl\+C', since=m))
t.send('\x03')
end = time.time() + 10; code = None
while time.time() < end:
    t.pump(0.2)
    p, st = os.waitpid(pid, os.WNOHANG)
    if p: code = st; break
check('空闲 Ctrl+C 第二次退出(退出码 0)', code is not None and os.WIFEXITED(code) and os.WEXITSTATUS(code) == 0, str(code))
hist = os.path.join(home, '.config/ucode/history')
check('历史文件存在且权限 600', os.path.exists(hist) and stat.S_IMODE(os.stat(hist).st_mode) == 0o600)
content = open(hist).read() if os.path.exists(hist) else ''
check('历史含用户提示、不含 sk-ant-', '你好' in content and 'sk-ant-' not in content, content)
check('锁已释放', os.listdir(os.path.join(home, '.config/ucode/locks')) == [])
shutil.rmtree(base, ignore_errors=True)

# ---------- 场景二: 轮运行中 Ctrl+C 中断,2 秒内再按退出 ----------
pid, fd, home, base = session()
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('SLOW 慢\r'); t.wait(r'慢速开始', since=m)
m = t.mark(); t.send('\x03')
check('轮中 Ctrl+C 第一次中断', t.wait(r'已中断', since=m), t.buf[m:][-200:])
t.wait(PROMPT, since=m)
m = t.mark(); t.send('SLOW 慢\r'); t.wait(r'慢速开始', since=m)
t.send('\x03'); time.sleep(0.3); t.send('\x03')
end = time.time() + 15; code = None
while time.time() < end:
    t.pump(0.2)
    p, st = os.waitpid(pid, os.WNOHANG)
    if p: code = st; break
check('轮中连按两次 Ctrl+C 退出(130)', code is not None and os.WIFEXITED(code) and os.WEXITSTATUS(code) == 130, str(code))
check('退出后锁已释放', os.listdir(os.path.join(home, '.config/ucode/locks')) == [])
shutil.rmtree(base, ignore_errors=True)

# ---------- 场景三: NO_COLOR ----------
pid, fd, home, base = session(no_color=True)
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('你好\r'); t.wait(r'── .*累计', since=m)
check('NO_COLOR: 无 SGR 颜色序列', not re.search(r'\x1b\[(1|2|3\d|22|39)m', t.buf), repr(t.buf[-200:]))
t.send('/exit\r'); time.sleep(1)
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)

# ---------- 场景四: 输入框编辑(光标移动、括号粘贴) ----------
pid, fd, home, base = session()
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('ab\x1b[DX\r')
check('输入框: 左移后插入(aXb)', t.wait(r'「aXb」', since=m), t.buf[m:][-200:])
t.wait(r'── .*累计', since=m); t.wait(PROMPT, since=m)
m = t.mark(); t.send('\x1b[200~p\nq\x1b[201~'); time.sleep(0.5); t.pump(0.3)
check('输入框: 括号粘贴的换行不会提交', not re.search(r'mock回复', t.buf[m:]), t.buf[m:][-200:])
t.send('\r')
check('输入框: 粘贴的多行整条提交', t.wait(r'「p', since=m) and t.wait(r'q」', since=m), t.buf[m:][-300:])
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)

# ---------- 场景五: 权限菜单里 Esc / 数字键 ----------
pid, fd, home, base = session()
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('TOOL:Bash 干活\r'); t.wait(r'是否允许', since=m)
m2 = t.mark(); t.send('\x1b')
check('权限菜单 Esc = 拒绝', t.wait(r'已拒绝 Bash', since=m2), t.buf[m2:][-300:])
t.wait(r'── .*累计', since=m2)
check('拒绝后命令没有执行', not os.path.exists(os.path.join(base, 'proj', 'ucode-mock-touched.txt')))
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)
pid, fd, home, base = session()
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('TOOL:Bash 干活\r'); t.wait(r'是否允许', since=m)
m2 = t.mark(); t.send('3'); t.wait(r'说明> ', since=m2)
t.send('改用别的\r')
check('权限菜单 3 = 拒绝并说明,说明带进拒绝消息', t.wait(r'已拒绝 Bash: 用户拒绝了该操作,并说明: 改用别的', since=m2), t.buf[m2:][-300:])
t.wait(r'── .*累计', since=m2)
check('拒绝并说明后命令没有执行', not os.path.exists(os.path.join(base, 'proj', 'ucode-mock-touched.txt')))
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)
pid, fd, home, base = session()
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('TOOL:Bash 干活\r'); t.wait(r'是否允许', since=m)
m2 = t.mark(); t.send('2')
check('权限菜单数字键 2 = 本会话总是允许并执行', t.wait(r'⎿', since=m2) and os.path.exists(os.path.join(base, 'proj', 'ucode-mock-touched.txt')))
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)

# ---------- 场景六: @ 文件引用 ----------
pid, fd, home, base = session()
os.makedirs(os.path.join(base, 'proj', 'src')); open(os.path.join(base, 'proj', 'src', 'hello-widget.ts'), 'w').write('x')
open(os.path.join(base, 'proj', 'README.md'), 'w').write('x')
t = Term(pid, fd); t.wait(PROMPT)
m = t.mark(); t.send('看 @hello')
check('@ 候选: 出现匹配的文件', t.wait(r'❯.*src/hello-widget\.ts', since=m), t.buf[m:][-300:])
check('@ 候选: 不匹配的文件不出现', 'README.md' not in t.buf[m:])
m2 = t.mark(); t.send('\r'); time.sleep(0.6); t.pump(0.3)
check('@ 候选激活时 Enter 是采用而不是提交', not re.search(r'mock回复', t.buf[m2:]) and '@src/hello-widget.ts' in t.buf[m2:], t.buf[m2:][-300:])
m2 = t.mark(); t.send('\r')
check('采用后再 Enter 才提交,@路径原样留在提示里', t.wait(r'「看 @src/hello-widget\.ts」', since=m2), t.buf[m2:][-300:])
try: os.kill(pid, signal.SIGKILL)
except OSError: pass
shutil.rmtree(base, ignore_errors=True)

mock.kill()
print('\n失败 %d 项' % len(fails) if fails else '\n全部通过')
sys.exit(1 if fails else 0)
