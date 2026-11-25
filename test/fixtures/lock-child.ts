// 子进程: 尝试抢锁。成功则持有 holdMs 毫秒后释放。输出 WON/LOCKED 供父进程统计。
import { acquireLock, SessionLockedError } from '../../src/lock.ts';

const [id, holdMs] = process.argv.slice(2);
// 等到统一的起跑时间点,让多个进程尽量同时抢锁
const startAt = Number(process.env.START_AT ?? 0);
while (Date.now() < startAt) { /* 自旋等待 */ }
try {
  const l = acquireLock(id);
  console.log('WON');
  setTimeout(() => { l.release(); }, Number(holdMs));
} catch (e) {
  console.log(e instanceof SessionLockedError ? 'LOCKED' : 'ERROR ' + (e as Error).message);
}
