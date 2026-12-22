import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-archive-')));
process.env.FEAT_HOME = tmp;
const { Connection, closeConnection } = await import('../lib/connection.mjs');
const { archive, list, thread } = await import('../lib/threads.mjs');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const id = (n) => `01a00000-0000-7000-8000-00000000000${n}`;

test('archives through Codex, keeps the thread within reach, and restores it', async () => {
  fs.writeFileSync(path.join(tmp, 'threads.json'), JSON.stringify([{ name: 'done', id: id(1), cwd: tmp }, { name: 'busy', id: id(2), cwd: tmp }, { name: 'open', id: id(3), cwd: tmp }, { name: 'cc', agent: 'claude', id: id(4), cwd: tmp }, { name: 'ag', agent: 'agy', id: id(5), run: 'r', cwd: tmp }]));
  const archived = new Set(), writes = [], original = Connection.open;
  Connection.open = async () => ({ alive: true, close() {}, async request(method, { threadId }) {
    if (method === 'thread/read') return { thread: { id: threadId, name: 'Theirs', cwd: tmp, path: `/c/${archived.has(threadId) ? 'archived_sessions' : 'sessions'}/x.jsonl`, status: { type: 'idle' }, turns: [{ id: 't', status: threadId === id(2) ? 'inProgress' : 'completed', items: [{ type: 'agentMessage', text: 'result' }] }] } };
    if (threadId === id(3)) throw new Error('thread/archive: thread x already has an active writer');
    writes.push(method); archived[method === 'thread/archive' ? 'add' : 'delete'](threadId); return {};
  } });
  const names = async (opts) => (await list(opts)).filter((s) => s.agent === 'codex').map((s) => s.name).sort();
  try {
    assert.equal((await archive('done')).changed, true);
    assert.equal((await archive('done')).changed, false);
    assert.deepEqual([await names(), await names({ archived: true }), await names({ archived: 'all' })], [['busy', 'open'], ['done'], ['busy', 'done', 'open']]);
    assert.deepEqual([(await thread('done').status()).archived, (await thread('done').result()).text], [true, 'result']);
    assert.equal((await archive('done', { restore: true })).changed, true);
    assert.deepEqual(await names(), ['busy', 'done', 'open']);
    assert.equal((await archive(`codex:${id(6)}`)).title, 'Theirs');
    assert.deepEqual(writes, ['thread/archive', 'thread/unarchive', 'thread/archive']);
    await assert.rejects(archive('busy'), /still running/);
    await assert.rejects(archive('open'), /open in another app/);
    await assert.rejects(archive('cc'), /Claude Code has no archive.*Nothing was changed/);
    await assert.rejects(archive('ag'), /press F3.*Nothing was changed/);
  } finally { await closeConnection(); Connection.open = original; }
});
