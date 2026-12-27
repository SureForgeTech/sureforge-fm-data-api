#!/usr/bin/env node
/**
 * Compare the shipped-hash ledgers of the runtime template with the ones a base branch shipped.
 *
 * The ledgers in extension/src/services/fmWebRuntimeGenerator.ts record every copy of every
 * managed file that a release shipped, so a portal that holds one of them can be told apart from
 * a copy the user edited. The ledgers are append-only: a release may add a hash to a file, but it
 * may never drop a hash or move one to another file. A merge that resolves the ledger by hand can
 * break that silently, so this script compares the two sides entry by entry.
 *
 *   node scripts/check-shipped-marked-hashes.mjs [--base origin/main] [--write-baseline <file>]
 *
 * --base is the branch to compare against (default origin/main). --write-baseline writes that
 * branch's ledgers to a file, to be used as the offline baseline of the test that guards the
 * ledgers (extension/test/unit/fmWebRuntimeTemplate.test.ts).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const base = option('--base', 'origin/main');
const writeBaseline = option('--write-baseline', '');
const repo = process.cwd();
const GENERATOR = 'extension/src/services/fmWebRuntimeGenerator.ts';
const LEDGERS = ['SHIPPED_MARKED_HASHES', 'SHIPPED_SHARED_HASHES'];
// The width the repository formats with (.prettierrc); a written baseline has to match it.
const PRINT_WIDTH = 100;

const git = (...gitArgs) =>
  execFileSync('git', gitArgs, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/**
 * Read one ledger out of the generator source. The ledger is a plain object literal of strings, so
 * it is evaluated as data; nothing else in the module is run.
 */
function readLedger(source, name) {
  const start = source.indexOf('export const ' + name);
  if (start < 0) throw new Error('ledger not found: ' + name);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        // eslint-disable-next-line no-new-func
        return new Function('return ' + source.slice(open, index + 1))();
      }
    }
  }
  throw new Error('unbalanced ledger: ' + name);
}

function readLedgers(source) {
  const ledgers = {};
  for (const name of LEDGERS) ledgers[name] = readLedger(source, name);
  return ledgers;
}

/**
 * Write the baseline the way the repository formats JSON, so that a regenerated baseline passes
 * the format check: one hash per line, and a file with a single hash on one line.
 */
function formatBaseline(baseline, ledgers) {
  const lines = ['{'];
  lines.push('  ' + JSON.stringify('base') + ': ' + JSON.stringify(baseline.base) + ',');
  lines.push('  ' + JSON.stringify('note') + ': ' + JSON.stringify(baseline.note) + ',');
  const names = Object.keys(ledgers);
  names.forEach((name, nameIndex) => {
    lines.push('  ' + JSON.stringify(name) + ': {');
    const files = Object.keys(ledgers[name]);
    files.forEach((file, fileIndex) => {
      const hashes = ledgers[name][file];
      const head = '    ' + JSON.stringify(file) + ': ';
      const suffix = fileIndex < files.length - 1 ? ',' : '';
      const inline = '[' + hashes.map((hash) => JSON.stringify(hash)).join(', ') + ']';
      const value =
        head.length + inline.length + suffix.length <= PRINT_WIDTH
          ? inline
          : '[\n' + hashes.map((hash) => '      ' + JSON.stringify(hash)).join(',\n') + '\n    ]';
      lines.push(head + value + suffix);
    });
    lines.push('  }' + (nameIndex < names.length - 1 ? ',' : ''));
  });
  lines.push('}');
  return lines.join('\n') + '\n';
}

const baseSource = git('show', base + ':' + GENERATOR);
const headSource = readFileSync(repo + '/' + GENERATOR, 'utf8');
const baseLedgers = readLedgers(baseSource);
const headLedgers = readLedgers(headSource);

if (writeBaseline) {
  const baseline = {
    base: base + '@' + git('rev-parse', base).trim(),
    note:
      'The shipped-hash ledgers as the base branch shipped them. Every hash here must stay in the ' +
      'ledger under the same file: a release may add a hash to a file, never drop one or move one ' +
      'to another file. Regenerate with: node scripts/check-shipped-marked-hashes.mjs --base ' +
      base +
      ' --write-baseline ' +
      writeBaseline
  };
  writeFileSync(writeBaseline, formatBaseline(baseline, baseLedgers), 'utf8');
  console.log('wrote the baseline of ' + baseline.base + ' to ' + writeBaseline);
  process.exit(0);
}

let compared = 0;
let missing = 0;
let misfiled = 0;
const summary = [];

for (const name of LEDGERS) {
  const released = baseLedgers[name];
  const current = headLedgers[name];
  const currentFiles = Object.keys(current);
  const owners = new Map();
  for (const file of currentFiles) {
    for (const hash of current[file]) {
      if (!owners.has(hash)) owners.set(hash, []);
      owners.get(hash).push(file);
    }
  }
  let ledgerMissing = 0;
  let ledgerMisfiled = 0;
  let ledgerCompared = 0;
  let added = 0;
  for (const file of Object.keys(released)) {
    const held = new Set(current[file] ?? []);
    for (const hash of released[file]) {
      ledgerCompared += 1;
      if (held.has(hash)) continue;
      const elsewhere = (owners.get(hash) ?? []).filter((owner) => owner !== file);
      if (elsewhere.length > 0) {
        ledgerMisfiled += 1;
        console.log(
          'MISFILED  ' + name + '  ' + file + '  ' + hash + '  filed under ' + elsewhere.join(', ')
        );
      } else {
        ledgerMissing += 1;
        console.log('MISSING  ' + name + '  ' + file + '  ' + hash + '  not in the ledger at all');
      }
    }
  }
  for (const file of currentFiles) {
    const releasedHashes = new Set(released[file] ?? []);
    added += current[file].filter((hash) => !releasedHashes.has(hash)).length;
  }
  compared += ledgerCompared;
  missing += ledgerMissing;
  misfiled += ledgerMisfiled;
  summary.push({
    ledger: name,
    releasedFiles: Object.keys(released).length,
    currentFiles: currentFiles.length,
    releasedHashes: Object.keys(released).reduce((sum, file) => sum + released[file].length, 0),
    currentHashes: currentFiles.reduce((sum, file) => sum + current[file].length, 0),
    compared: ledgerCompared,
    missing: ledgerMissing,
    misfiled: ledgerMisfiled,
    added
  });
}

console.log('');
console.log('base: ' + base + '   head: ' + git('rev-parse', 'HEAD').trim());
console.table(summary);
console.log(
  'compared ' + compared + ' shipped hashes: missing ' + missing + ', misfiled ' + misfiled
);
console.log(
  missing === 0 && misfiled === 0
    ? 'RESULT: pass - nothing the base branch shipped is missing or filed under another file'
    : 'RESULT: fail - the ledgers dropped or moved a hash the base branch shipped'
);
process.exit(missing === 0 && misfiled === 0 ? 0 : 1);
