import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { advancePaperState, createPaperState } from '../src/saudi/paper-forward.js';

const project = new URL('../', import.meta.url);
const read = location => JSON.parse(readFileSync(location, 'utf8'));
const freeze = read(new URL('docs/strategy-freeze-ee58c92.json', project));
for (const file of ['server.js', 'src/saudi/opportunity-engine.js', 'src/saudi/provider-arbitration.js',
  'src/saudi/safety.js', 'src/saudi/argaam-market.js']) {
  const bytes = readFileSync(new URL(file, project));
  if (createHash('sha256').update(bytes).digest('hex') !== freeze.filesSha256[file]) {
    throw new Error(`Frozen recommendation code has changed: ${file}`);
  }
}
const directory = new URL('data/historical/', project);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const ledger = new URL('paper-forward.json', directory);
const [mode, input] = process.argv.slice(2);

if (!['init', 'record', 'status'].includes(mode) || (mode !== 'status' && !input)) {
  throw new Error('Usage: node scripts/paper_forward.mjs init CALENDAR.json | record SESSION.json | status');
}

function printStatus(state) {
  console.log(JSON.stringify({
    freezeId: state.freezeId,
    sessionsRecorded: state.events.length,
    nextSession: state.calendar[state.events.length] ?? null,
    cashSar: state.cash,
    pending: state.pending?.symbol ?? null,
    openPosition: state.position?.symbol ?? null,
    unresolved: state.locked.length,
    lockedOutlaySar: state.locked.reduce((sum, position) => sum + position.outlaySar, 0),
    zeroRecoveryReturnPct: state.locked.length && !state.position
      ? (state.cash / state.initialCash - 1) * 100 : null,
    realizedFinalReturnPct: state.events.length === state.calendar.length && !state.position && !state.locked.length
      ? (state.cash / state.initialCash - 1) * 100 : null,
    tradingEnabled: false
  }, null, 2));
}

if (mode === 'status') {
  printStatus(read(ledger));
} else {
  const lock = new URL('paper-forward.lock', directory);
  const fd = openSync(lock, 'wx', 0o600);
  let tmp;
  try {
    if (mode === 'init' && existsSync(ledger)) throw new Error('Existing paper ledger cannot be replaced.');
    const state = mode === 'init' ? null : read(ledger);
    const data = read(input);
    if (state && state.freezeId !== freeze.frozenAtCommit) throw new Error('Wrong frozen version for this ledger.');
    const next = mode === 'init' ? createPaperState(data, freeze.frozenAtCommit) : advancePaperState(state, data);
    if (next !== state) {
      tmp = mkdtempSync(fileURLToPath(new URL('.paper-', directory)));
      const filename = tmp + '/ledger.json';
      const out = openSync(filename, 'wx', 0o600);
      try {
        writeFileSync(out, JSON.stringify(next, null, 2) + '\n');
        fsyncSync(out);
      } finally {
        closeSync(out);
      }
      renameSync(filename, ledger);
    }
    printStatus(next);
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    closeSync(fd);
    unlinkSync(lock);
  }
}
