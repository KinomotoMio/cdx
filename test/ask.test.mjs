import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-ask-'));
process.env.FEAT_HOME = tmp;
const { Connection, closeConnection } = await import('../lib/connection.mjs');
const { ask } = await import('../lib/threads.mjs');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const ID = '01a00000-0000-7000-8000-00000000000a';

async function withCodex({ reply, forkError, onTurn }, fn) {
  const original = Connection.open, calls = [], listeners = new Set();
  const conn = { alive: true, close() {}, listen(f) { listeners.add(f); return () => listeners.delete(f); }, async request(method, params) {
    calls.push([method, params]);
    if (method === 'thread/fork') { if (forkError) throw new Error(forkError); return { thread: { id: 'fork' } }; }
    if (method === 'thread/read') return { thread: { name: 'Source', cwd: '/w', updatedAt: 1797901892 } };
    if (method === 'turn/start') {
      const emit = (m, p) => listeners.forEach((f) => f(m, p));
      onTurn?.(conn);
      if (reply) setImmediate(() => {
        emit('item/completed', { threadId: 'other', item: { type: 'agentMessage', text: 'not mine' } });
        emit('turn/completed', { threadId: 'other', turn: { status: 'failed' } });
        emit('item/completed', { threadId: 'fork', item: { type: 'agentMessage', text: reply } });
        emit('turn/completed', { threadId: 'fork', turn: { id: 't1', status: 'completed', items: [] } });
      });
      return { turn: { id: 't1' } };
    }
    return {};
  } };
  Connection.open = async () => conn;
  try { return await fn(calls, listeners); } finally { await closeConnection(); Connection.open = original; }
}
const params = (calls, method) => calls.find(([m]) => m === method)?.[1];

test('asks an ephemeral read-only fork and never writes to the source or the index', async () => {
  await withCodex({ reply: 'because' }, async (calls, listeners) => {
    const r = await ask(`codex://threads/${ID}`, 'why?');
    assert.equal(r.text, 'because'); assert.equal(r.state, 'completed');
    assert.deepEqual([r.from.id, r.from.title], [ID, 'Source']);
    const fork = params(calls, 'thread/fork');
    assert.equal(fork.ephemeral, true); assert.equal(fork.sandbox, 'read-only'); assert.equal(fork.approvalPolicy, 'never');
    assert.deepEqual(params(calls, 'turn/start').sandboxPolicy.type, 'readOnly');
    assert.match(params(calls, 'turn/start').input.at(-1).text, /why\?$/);
    const touching = calls.filter(([, p]) => p.threadId === ID).map(([m]) => m);
    assert.deepEqual(touching, ['thread/fork', 'thread/read']);
    assert.equal(listeners.size, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'threads.json')), false);
  });
});
test('accepts obelisk ids, links, bare ids and feat names; refuses other agents', async () => {
  fs.writeFileSync(path.join(tmp, 'threads.json'), JSON.stringify([{ name: 'job', id: ID, cwd: tmp }]));
  try {
    for (const ref of [`codex:${ID}`, `codex://threads/${ID}`, ID, 'job']) {
      await withCodex({ reply: 'ok' }, async (calls) => { await ask(ref, 'q'); assert.equal(params(calls, 'thread/fork').threadId, ID); });
    }
    await withCodex({ reply: 'ok' }, async (calls) => {
      await assert.rejects(ask(`kiro:${ID}`, 'q'), /Antigravity sessions, not kiro/);
      await assert.rejects(ask('nobody', 'q'), /no session nobody/);
      await assert.rejects(ask(ID, '  '), /question is required/);
      assert.equal(calls.length, 0);
    });
  } finally { fs.rmSync(path.join(tmp, 'threads.json')); }
});
test('returns schema replies parsed', async () => {
  await withCodex({ reply: '{"decided":true}' }, async (calls) => {
    assert.deepEqual((await ask(ID, 'q', { schema: { type: 'object' } })).parsed, { decided: true });
    assert.deepEqual(params(calls, 'turn/start').outputSchema, { type: 'object' });
  });
});
test('a timeout interrupts the fork; a lost connection does not hang', async () => {
  await withCodex({}, async (calls) => {
    await assert.rejects(ask(ID, 'q', { timeoutMs: 20 }), /no answer within.*unaffected/);
    assert.deepEqual(params(calls, 'turn/interrupt'), { threadId: 'fork', turnId: 't1' });
  });
  await withCodex({ onTurn: (conn) => { conn.alive = false; } }, async () => {
    await assert.rejects(ask(ID, 'q'), /connection to Codex closed/);
  });
});
test('explains an id that is not a Codex session, and passes on other fork errors', async () => {
  await withCodex({ forkError: 'thread/fork: no rollout found for thread id x' }, () => assert.rejects(ask(ID, 'q'), /not among the Claude Code or Antigravity/));
  await withCodex({ forkError: 'thread/fork: session x is archived. Run `codex unarchive x`' }, () => assert.rejects(ask(ID, 'q'), /is archived; feat encore codex:.* brings it back$/));
});

async function withThreads(turn, status, fn) {
  const original = Connection.open, calls = [];
  Connection.open = async () => ({ alive: true, close() {}, listen: () => () => {}, async request(method, p) {
    calls.push([method, p]);
    if (method === 'thread/read') return { thread: { name: 'Theirs', cwd: tmp, status, turns: [turn] } };
    if (method === 'thread/fork' || method === 'thread/start') return { thread: { id: 'new-id' }, model: 'm', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false } };
    return {};
  } });
  try { return await fn(calls); } finally { await closeConnection(); Connection.open = original; }
}
const { thread, start, forget } = await import('../lib/threads.mjs');

test('reads a session feat did not start, admits an uncertain state, and refuses to change it', async () => {
  await withThreads({ id: 't', status: 'interrupted', items: [{ type: 'agentMessage', text: 'last words' }] }, { type: 'notLoaded' }, async (calls) => {
    const s = await thread(`codex:${ID}`).peek();
    assert.equal(s.title, 'Theirs'); assert.equal(s.cwd, tmp); assert.equal(s.lastMessage, 'last words'); assert.equal(s.startedByFeat, false);
    assert.match(s.state, /still running in another app/);
    assert.match((await thread(ID).result()).state, /still running in another app/);
    for (const act of [(t) => t.wait(), (t) => t.steer('x'), (t) => t.interrupt(), (t) => t.send('x'), async (t) => t.diff()]) await assert.rejects(async () => act(thread(ID)), /feat did not start/);
    assert.deepEqual([...new Set(calls.map(([m]) => m))], ['thread/read']);
  });
});
test('start --from forks the session into a new feat thread in its directory', async () => {
  await withThreads({ id: 't', status: 'completed', items: [] }, { type: 'idle' }, async (calls) => {
    const t = await start({ name: 'cont', prompt: 'go on', from: `codex://threads/${ID}` });
    try {
      assert.deepEqual([t.id, t.cwd, t.entry.from], ['new-id', tmp, ID]);
      const fork = params(calls, 'thread/fork');
      assert.equal(fork.threadId, ID); assert.equal(fork.ephemeral, undefined);
      assert.equal(params(calls, 'thread/start'), undefined); assert.equal(params(calls, 'turn/start').threadId, 'new-id');
    } finally { forget('cont'); }
  });
});
