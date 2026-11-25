#!/usr/bin/env node
// Node >= 22.18 可直接运行 TypeScript(仅类型擦除)。
import { main } from '../src/cli.ts';
process.exitCode = await main(process.argv.slice(2));
