import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// A stand-in for the agy command: a small ACP server that keeps conversations as files and acts on
// keywords in the prompt.
const FAKE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), { randomUUID } = require('crypto');
const args = process.argv.slice(2), root = path.join(process.env.HOME, '.gemini/antigravity-cli');
const log = (e) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(e) + '\\n'); log({ args });
const db = (id) => path.join(root, 'conversations', id + '.db'), brain = (id) => path.join(root, 'brain', id);
if (args[0] === 'models') { console.log('Fetching available models...\\ngem-low\\tGem (Low)'); process.exit(0); }
if (args[0] === 'conversations') { fs.rmSync(db(args[3])); process.exit(0); }
if (args[0] !== 'acp') process.exit(0);
const out = (m) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }));
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
const say = (id, text) => { for (const t of text.match(/.{1,3}/gs)) update(id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } }); };
const config = { configOptions: [{ id: 'model', options: [{ value: 'gem' }, { value: 'gem-pro' }] }] };
let running = null, asked = null;
const make = (from) => { const id = randomUUID(); fs.mkdirSync(path.dirname(db(id)), { recursive: true }); fs.mkdirSync(brain(id), { recursive: true }); from ? fs.copyFileSync(db(from), db(id)) : fs.writeFileSync(db(id), ''); return id; };
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l), p = m.params ?? {}, ok = (result) => out({ id: m.id, result }); if (m.method) log({ method: m.method, params: p });
  if (!m.method) { log({ answer: m.result }); return asked?.(m.result.outcome.optionId); }
  if (m.method === 'initialize') return ok({ protocolVersion: 1 });
  if (m.method === 'session/new') return ok({ sessionId: make(), ...config });
  if (m.method === 'session/fork') return ok({ sessionId: make(p.sessionId), ...config });
  if (m.method === 'session/resume') return ok(config);
  if (m.method === 'session/list') return ok(p.cursor ? { sessions: fs.readdirSync(path.join(root, 'conversations')).map((f) => ({ sessionId: f.slice(0, -3), cwd: process.env.FAKE_WORK, title: 'Theirs', updatedAt: 'then' })) } : { sessions: [], nextCursor: 'more' });
  if (m.method === 'session/load') { update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } }); say(p.sessionId, 'hi there'); return ok({}); }
  if (m.method === 'session/cancel') { const r = running; running = null; clearTimeout(r?.timer); return r?.end('cancelled'); }
  if (m.method !== 'session/prompt') return ok({});
  const id = p.sessionId, text = p.prompt.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (running) { clearTimeout(running.timer); running.end('end_turn'); }
  const end = (stopReason) => ok({ stopReason });
  if (text.includes('SLOW')) { running = { end, timer: setTimeout(() => end('end_turn'), 20000) }; return; }
  running = null; fs.appendFileSync(db(id), text + '\\n');
  if (text.includes('CRASH')) { console.error('boom'); process.exit(3); }
  if (/DENY|READ|ESCAPE/.test(text)) {
    asked = (option) => { if (option === 'yes') say(id, 'ran it'); end('end_turn'); };
    return out({ id: 900, method: 'session/request_permission', params: { sessionId: id, toolCall: { kind: text.includes('DENY') ? 'edit' : 'execute', title: 'the action', rawInput: text.includes('ESCAPE') ? { BypassSandbox: true } : {} }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  }
  if (text.includes('WORK')) {
    update(id, { sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'false' } }); update(id, { sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'execute', status: 'completed', rawOutput: { exit_code: 7 } });
    update(id, { sessionUpdate: 'tool_call', toolCallId: 'b', kind: 'edit', status: 'in_progress', locations: [{ path: '/x' }] }); update(id, { sessionUpdate: 'tool_call_update', toolCallId: 'b', kind: 'edit', status: 'completed' });
    fs.writeFileSync(path.join(brain(id), 'pic_1.png'), 'x');
  }
  say(id, text.includes('JSON Schema') ? '\`\`\`json\\n{"ok":true}\\n\`\`\`' : text.includes('and this') ? 'slow + and this' : 'reply'); end('end_turn');
});
`;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-agy-')));
const bin = path.join(tmp, 'bin'), work = path.join(tmp, 'work'), root = path.join(tmp, '.gemini/antigravity-cli');
for (const d of [bin, work]) fs.mkdirSync(d);
fs.writeFileSync(path.join(bin, 'agy'), FAKE, { mode: 0o755 });
Object.assign(process.env, { HOME: tmp, FEAT_HOME: path.join(tmp, '.feat'), PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: path.join(tmp, 'log'), FAKE_WORK: work });
delete process.env.CLAUDE_CONFIG_DIR;
execFileSync('git', ['init', '-q', work]);
const { start, thread, ask, forget } = await import('../lib/threads.mjs');
const { listAgyModels } = await import('../lib/agy.mjs');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const log = () => fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const sent = (method) => log().filter((e) => e.method === method).map((e) => e.params);
const conversations = () => fs.readdirSync(path.join(root, 'conversations')).sort();
let n = 0;
const launch = (prompt, opts = {}) => start({ name: `a${++n}`, agent: 'agy', cwd: work, prompt, ...opts });
const finish = (t) => t.wait({ timeoutMs: 8000, pollMs: 50 });

test('a turn reports steps, changes and pictures in the shared shape', async () => {
  const t = await launch('WORK', { model: 'gem-pro-low' });
  const r = await finish(thread(t.name));
  assert.deepEqual([r.state, r.text, r.agent, r.id], ['completed', 'reply', 'agy', t.id]);
  assert.deepEqual(r.commands, [{ command: 'false', exitCode: 7, status: 'failed' }]);
  assert.deepEqual(r.filesChanged, ['/x']);
  assert.deepEqual(r.images, [{ path: path.join(root, 'brain', t.id, 'pic_1.png'), status: 'completed' }]);
  assert.deepEqual((await t.peek()).steps.map((s) => s.kind), ['input', 'command', 'files', 'message']);
  assert.deepEqual(sent('session/set_config_option').map((p) => p.value), ['gem-pro', 'low']);
  await t.send('again');
  assert.deepEqual((await finish(t)).images, []);
  assert.equal(sent('session/resume').at(-1).sessionId, t.id);
  await assert.rejects(launch('x', { model: 'nope' }), /no model nope/);
});
test('steer takes over the running turn; stop ends it as interrupted', async () => {
  const t = await launch('SLOW');
  await assert.rejects(t.send('x'), /still running/);
  await t.steer('and this');
  assert.equal((await finish(t)).text, 'slow + and this');
  await assert.rejects(t.steer('late'), /not running/);
  await t.send('SLOW');
  assert.equal(await t.interrupt(), true);
  assert.equal((await t.result()).state, 'interrupted');
});
test('threads stay in the sandbox and a refusal never passes for finished work', async () => {
  const denied = await finish(await launch('DENY'));
  assert.equal(denied.state, 'failed'); assert.match(denied.error, /needed approval.*the action/);
  assert.equal((await finish(await launch('READ'))).state, 'failed'); // auto mode asks only for what is risky
  assert.equal(sent('session/set_mode').at(-1).modeId, 'auto');
  assert.equal((await finish(await launch('READ', { sandbox: 'read' }))).text, 'ran it');
  assert.equal(sent('session/set_mode').at(-1).modeId, 'default');
  assert.equal((await finish(await launch('ESCAPE', { sandbox: 'read' }))).state, 'failed');
  for (const { args } of log().filter((e) => e.args?.[0] === 'acp')) assert.ok(args.includes('--sandbox') && !args.some((a) => /skip-permissions/.test(a)));
  await finish(await launch('go', { mode: 'plan' })); assert.equal(sent('session/set_mode').at(-1).modeId, 'plan');
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ agentMode: 'accept-edits' }));
  await finish(await launch('go')); assert.equal(sent('session/set_mode').at(-1).modeId, 'accept-edits');
  fs.rmSync(path.join(root, 'settings.json'));
  assert.equal((await finish(await launch('READ', { mode: 'accept-edits' }))).text, 'ran it');
  assert.equal((await finish(await launch('ESCAPE', { sandbox: 'write' }))).state, 'failed');
  assert.equal(sent('session/set_mode').at(-1).modeId, 'accept-edits');
  assert.equal((await finish(await launch('go', { network: true }))).state, 'completed');
  await assert.rejects(launch('x', { network: true, sandbox: 'read' }), /only in auto mode/);
  const crashed = await finish(await launch('CRASH'));
  assert.equal(crashed.state, 'failed'); assert.match(crashed.error, /boom/);
});
test('asks a fork, then deletes the fork and nothing else', async () => {
  const source = await launch('first'); await finish(source);
  const before = conversations(), file = path.join(root, 'conversations', `${source.id}.db`), content = fs.readFileSync(file, 'utf8');
  for (const ref of [`agy:${source.id}`, `antigravity:${source.id}`, source.id]) {
    const r = await ask(ref, 'why?', { schema: { type: 'object' } });
    assert.deepEqual([r.parsed, r.from.agent, r.from.title, r.state], [{ ok: true }, 'agy', 'Theirs', 'completed']);
  }
  assert.deepEqual(conversations(), before); assert.equal(fs.readFileSync(file, 'utf8'), content);
  assert.deepEqual(fs.readdirSync(path.join(root, 'brain')).sort(), before.map((f) => f.slice(0, -3)));
  await assert.rejects(ask(source.id, 'SLOW', { timeoutMs: 200 }), /no answer within/);
  assert.deepEqual(conversations(), before);

  forget(source.name);
  const s = await thread(source.id).peek();
  assert.deepEqual([s.title, s.cwd, s.turns, s.lastMessage], ['Theirs', work, 1, 'hi there']);
  await assert.rejects(thread(source.id).send('x'), /--from agy:/);
  const next = await start({ name: 'cont', prompt: 'go on', from: `agy:${source.id}` });
  assert.equal((await finish(next)).state, 'completed'); assert.notEqual(next.id, source.id); assert.equal(next.cwd, work);
  await assert.rejects(ask('agy:aaaaaaaa-0000-4000-8000-00000000000f', 'q'), /no Antigravity session/);
});
test('lists models without the progress line', () => {
  assert.deepEqual(listAgyModels(), [{ id: 'gem-low', displayName: 'Gem (Low)' }]);
});
