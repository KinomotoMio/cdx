import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('a lone dash reads the text from standard input', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-stdin-')), bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  // Reports need no agent, only something that answers to codex --version.
  for (const name of ['codex', 'claude', 'agy']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\necho 1.0\n', { mode: 0o755 });
  const saved = (...args) => {
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    const r = spawnSync(process.execPath, [new URL('../bin/feat.mjs', import.meta.url).pathname, 'report', ...args], { env: { ...process.env, FEAT_HOME: home, PATH: `${bin}:${process.env.PATH}` }, input: 'from the pipe', encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const dir = path.join(home, 'reports'); return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  };
  try {
    assert.match(saved('-'), /from the pipe/);
    assert.match(saved('-f', '-'), /from the pipe/);
    assert.match(saved('a', '-', 'b'), /a - b/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
