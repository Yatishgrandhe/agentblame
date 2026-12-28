// GIT_SEQUENCE_EDITOR for scripted `git rebase -i`: reorders the pick lines
// (oldest first) to the order in AB_ORDER, e.g. "2,0,1". Used by bench/repo.js.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const order = process.env.AB_ORDER.split(',').map(Number);
const lines = readFileSync(file, 'utf8').split('\n');
const picks = lines.filter((l) => l.startsWith('pick '));
const rest = lines.filter((l) => !l.startsWith('pick '));
writeFileSync(file, [...order.map((i) => picks[i]), ...rest].join('\n'));
