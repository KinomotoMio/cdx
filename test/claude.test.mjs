import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// A stand-in for the claude command: it speaks the same stream-json protocol, stores a transcript,
// and acts on keywords in the prompt.
const FAKE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1]; };
const config = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, config, cwd: process.cwd(), nested: process.env.CLAUDECODE ?? null, proxy: process.env.HTTPS_PROXY ?? null }) + '\\n');
if (args[0] === 'auth') process.exit(fs.existsSync(path.join(config, 'signed-in')) ? 0 : 1);
if (args[0] === 'agents') { console.log(JSON.stringify([{ sessionId: process.env.FAKE_BUSY, status: 'busy' }])); process.exit(0); }
if (args[0] === '--version') { console.log('fake'); process.exit(0); }
const out = (e) => console.log(JSON.stringify(e));
const resume = opt('--resume'), id = opt('--session-id') || (args.includes('--fork-session') ? 'fork' : resume);
const saved = path.join(config, 'projects/p', id + '.jsonl');
const store = (r) => { if (args.includes('--no-session-persistence')) return; fs.mkdirSync(path.dirname(saved), { recursive: true }); fs.appendFileSync(saved, JSON.stringify({ cwd: process.cwd(), ...r }) + '\\n'); };
let timer, extra = '';
const done = (text, more = {}) => { out({ type: 'result', subtype: 'success', is_error: false, result: text + extra, duration_ms: 5, terminal_reason: 'completed', ...more }); };
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') return out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: [{ value: 'default', displayName: 'Default', description: 'd', supportedEffortLevels: ['low'] }] } } });
  if (m.type === 'control_request') { clearTimeout(timer); return out({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' }); }
  const text = m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (timer) { extra = ' + ' + text; out({ ...m, isReplay: true }); clearTimeout(timer); timer = setTimeout(() => done('slow'), 50); return; }
  out({ type: 'system', subtype: 'init' }); out({ ...m, isReplay: true }); store({ type: 'user', message: m.message });
  if (text.includes('CRASH')) { console.error('boom'); process.exit(3); }
  if (text.includes('LIMIT')) { out({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'usage limit reached' }] } }); return done('usage limit reached', { is_error: true }); }
  if (text.includes('SLOW')) { timer = setTimeout(() => done('slow'), 20000); return; }
  if (text.includes('WORK')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'false' } }, { type: 'tool_use', id: 'b', name: 'Write', input: { file_path: '/x' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'Exit code 7' }, { type: 'tool_result', tool_use_id: 'b', content: 'ok' }] } });
  }
  store({ type: 'assistant', message: { content: [{ type: 'text', text: 'reply' }] } });
  done(args.includes('--json-schema') ? '{"ok":true}' : 'reply', args.includes('--json-schema') ? { structured_output: { ok: true } } : {});
}).on('close', () => { clearTimeout(timer); });
`;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'feat-claude-')));
const bin = path.join(tmp, 'bin'), main = path.join(tmp, '.claude'), other = path.join(tmp, 'other'), work = path.join(tmp, 'work');
for (const d of [bin, main, other, work]) fs.mkdirSync(d);
fs.writeFileSync(path.join(bin, 'claude'), FAKE, { mode: 0o755 });
fs.writeFileSync(path.join(other, 'signed-in'), '');
Object.assign(process.env, { HOME: tmp, FEAT_HOME: path.join(tmp, '.feat'), PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: path.join(tmp, 'log'), CLAUDECODE: '1' });
delete process.env.CLAUDE_CONFIG_DIR;
fs.mkdirSync(process.env.FEAT_HOME);
fs.writeFileSync(path.join(process.env.FEAT_HOME, 'config.json'), JSON.stringify({ claude: { configDirs: ['~/other'] } }));
execFileSync('git', ['init', '-q', work]);
const { start, thread, ask, forget, list } = await import('../lib/threads.mjs');
const { listClaudeModels } = await import('../lib/claude.mjs');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const calls = () => fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.args[0] === '-p');
const after = (args, name) => args[args.indexOf(name) + 1];
let n = 0;
const launch = (prompt, opts = {}) => start({ name: `t${++n}`, agent: 'claude', cwd: work, prompt, ...opts });

test('a turn survives as its own process and reports steps in the shared shape', async () => {
  const t = await launch('WORK');
  const r = await thread(t.name).wait({ timeoutMs: 8000 });
  assert.equal(r.state, 'completed'); assert.equal(r.text, 'reply'); assert.equal(r.agent, 'claude');
  assert.deepEqual(r.commands, [{ command: 'false', exitCode: 7, status: 'failed' }]);
  assert.deepEqual(r.filesChanged, ['/x']);
  assert.deepEqual((await t.peek()).steps.map((s) => s.kind), ['input', 'command', 'files']);
  assert.equal(calls().at(-1).nested, null);
  const spec = fs.readFileSync(path.join(process.env.FEAT_HOME, 'claude', t.id, '1.json'), 'utf8');
  assert.doesNotMatch(spec, /WORK/);
});
test('steer reaches the running turn; send waits its turn and resumes the same session', async () => {
  const t = await launch('SLOW');
  assert.equal((await t.status()).state, 'running');
  await assert.rejects(t.send('x'), /still running/);
  await t.steer('and this');
  assert.equal((await t.wait({ timeoutMs: 8000 })).text, 'slow + and this');
  await assert.rejects(t.steer('late'), /not running/);
  await t.send('next');
  assert.equal((await t.wait({ timeoutMs: 8000 })).text, 'reply');
  assert.equal(after(calls().at(-1).args, '--resume'), t.id);
  assert.equal((await t.status()).turns, 2);
});
test('stop returns once the turn has ended, as interrupted', async () => {
  const t = await launch('SLOW');
  assert.equal(await t.interrupt(), true);
  assert.equal((await t.result()).state, 'interrupted');
  assert.equal(await t.interrupt(), false);
});
test('a crash and an error result both count as failed, with the reason', async () => {
  const crashed = await (await launch('CRASH')).wait({ timeoutMs: 8000 });
  assert.equal(crashed.state, 'failed'); assert.match(crashed.error, /boom/);
  const limited = await (await launch('LIMIT')).wait({ timeoutMs: 8000 });
  assert.equal(limited.state, 'failed'); assert.match(limited.error, /usage limit/);
});
test('limits come from the sandbox and tool list', async () => {
  await (await launch('go', { sandbox: 'read' })).wait({ timeoutMs: 8000 });
  const read = calls().at(-1).args, rs = JSON.parse(after(read, '--settings')).sandbox;
  assert.ok(read.includes('--restricted') && read.includes('--strict-mcp-config'));
  assert.equal(after(read, '--tools'), 'Bash,Read,Grep,Glob');
  assert.ok(rs.filesystem.denyWrite.includes(work));
  assert.deepEqual(rs.network, { allowedDomains: [], strictAllowlist: true });
  await (await launch('go', { sandbox: 'write', network: true, addDirs: ['/extra'] })).wait({ timeoutMs: 8000 });
  const write = calls().at(-1).args, ws = JSON.parse(after(write, '--settings')).sandbox;
  assert.equal(after(write, '--permission-mode'), 'acceptEdits'); assert.equal(after(write, '--add-dir'), '/extra');
  assert.deepEqual(ws.network, { allowedDomains: ['*'] });
  for (const s of [rs, ws]) assert.deepEqual([s.enabled, s.failIfUnavailable, s.allowUnsandboxedCommands], [true, true, false]);
  for (const a of [read, write]) { assert.equal(after(a, '--permission-prompts'), 'none'); assert.ok(!a.some((x) => /bypass|dangerously/.test(x))); }
  await assert.rejects(launch('go', { sandbox: 'full' }), /sandbox must be/);
});
test('a mode comes from the call, then the settings, then Claude Code, and never waits for a person', async () => {
  const mode = async (opts) => { const t = await launch('go', opts); await t.wait({ timeoutMs: 8000 }); const { args } = calls().at(-1); assert.equal((await t.status()).mode, after(args, '--permission-mode')); return [after(args, '--permission-mode'), args.includes('--settings')]; };
  const config = path.join(process.env.FEAT_HOME, 'config.json'), own = path.join(other, 'settings.json'), saved = fs.readFileSync(config, 'utf8');
  assert.deepEqual(await mode({}), ['auto', false]);
  for (const [defaultMode, expected] of [['manual', ['auto', false]], ['bypassPermissions', ['bypassPermissions', false]], ['acceptEdits', ['acceptEdits', true]]]) {
    fs.writeFileSync(own, JSON.stringify({ permissions: { defaultMode } })); assert.deepEqual(await mode({}), expected);
  }
  fs.writeFileSync(config, JSON.stringify({ claude: { configDirs: ['~/other'], mode: 'plan' } }));
  assert.deepEqual(await mode({}), ['plan', false]); assert.deepEqual(await mode({ mode: 'dontAsk' }), ['dontAsk', false]);
  const t = await launch('go', { sandbox: 'read' }); await t.wait({ timeoutMs: 8000 }); assert.equal((await t.status()).mode, 'read-only');
  await assert.rejects(launch('go', { mode: 'manual' }), /"manual" is not a mode claude can run unattended/);
  await assert.rejects(launch('go', { mode: 'auto', sandbox: 'read' }), /not both/);
  for (const [bad, message] of [[{ claude: { mode: 'full' } }, /claude\.mode: "full"/], [{ gemini: {} }, /"gemini" is not an agent/], [{ claude: { modes: 'auto' } }, /no setting "modes"; use mode, command, configDirs/], [{ claude: { command: 'wrapper cli' } }, /command must be an array/], [{ claude: { allowAccountSwitch: 'yes' } }, /must be true or false/]]) { fs.writeFileSync(config, JSON.stringify(bad)); await assert.rejects(launch('go'), message); }
  fs.writeFileSync(config, saved); fs.rmSync(own);
});
test('a read-only run keeps the proxy, sign-in and model of the account whose settings it ignores', async () => {
  const own = path.join(other, 'settings.json');
  fs.writeFileSync(own, JSON.stringify({ env: { HTTPS_PROXY: 'http://proxy.invalid' }, model: 'theirs', apiKeyHelper: 'helper', permissions: { allow: ['Bash(rm:*)'] }, sandbox: { excludedCommands: ['git'] } }));
  const t = await launch('go', { sandbox: 'read' }); await t.wait({ timeoutMs: 8000 });
  await ask(t.id, 'why?');
  for (const { args, proxy } of calls().slice(-2)) {
    const given = JSON.parse(after(args, '--settings'));
    assert.deepEqual([proxy, given.model, given.apiKeyHelper, given.permissions, given.sandbox.excludedCommands], ['http://proxy.invalid', 'theirs', 'helper', undefined, undefined]);
  }
  assert.doesNotMatch(JSON.stringify(calls().slice(-2).map((c) => c.args)), /proxy\.invalid/); // arguments are visible to every process
  fs.rmSync(own);
});
test('asks another account\'s session through a signed-in directory without saving anything', async () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001', dir = path.join(main, 'projects/p'), file = path.join(dir, `${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, [{ type: 'user', cwd: work, message: { content: 'hello' } }, { type: 'custom-title', customTitle: 'Theirs' }].map((r) => JSON.stringify(r) + '\n').join(''));
  const before = fs.readFileSync(file, 'utf8');
  for (const ref of [`claude:${id}`, `config-40300e:${id}`, id]) {
    const r = await ask(ref, 'why?', { schema: { type: 'object' } });
    assert.deepEqual(r.parsed, { ok: true }); assert.deepEqual([r.from.agent, r.from.title], ['claude', 'Theirs']);
  }
  const { args, config, cwd } = calls().at(-1);
  assert.equal(after(args, '--resume'), file); assert.equal(config, other); assert.equal(cwd, work);
  assert.ok(['--fork-session', '--no-session-persistence', '--restricted'].every((a) => args.includes(a)));
  assert.equal(JSON.parse(after(args, '--settings')).disableAllHooks, true);
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  process.env.FAKE_BUSY = id;
  const s = await thread(id).peek();
  assert.deepEqual([s.title, s.state, s.steps[0].text], ['Theirs', 'running', 'hello']);
  assert.equal(await thread(id).result(), null);
  await assert.rejects(thread(id).send('x'), /feat did not start/);

  const t = await start({ name: 'cont', prompt: 'go on', from: `claude:${id}` });
  await t.wait({ timeoutMs: 8000 });
  assert.deepEqual([t.entry.agent, t.cwd, t.entry.from], ['claude', work, id]); assert.notEqual(t.id, id);
  await assert.rejects(start({ name: 'mix', prompt: 'x', from: `claude:${id}`, agent: 'codex' }), /cannot be continued by codex/);
  await assert.rejects(ask('claude:aaaaaaaa-0000-4000-8000-00000000000f', 'q'), /deletes old sessions by itself.*cannot be asked or continued.*claude\.configDirs/s);
});
test('another account continues a thread only when the settings allow it', async () => {
  const config = path.join(process.env.FEAT_HOME, 'config.json'), saved = fs.readFileSync(config, 'utf8');
  const third = path.join(tmp, 'third'); fs.mkdirSync(third); fs.writeFileSync(path.join(third, 'signed-in'), '');
  const set = (allowAccountSwitch) => fs.writeFileSync(config, JSON.stringify({ claude: { configDirs: ['~/other', '~/third'], allowAccountSwitch } }));
  set(false);
  const t = await launch('LIMIT'); await t.wait({ timeoutMs: 8000 });
  await t.send('again'); await t.wait({ timeoutMs: 8000 });
  assert.deepEqual([calls().at(-1).config, after(calls().at(-1).args, '--resume')], [other, t.id]);
  await t.send('LIMIT'); await t.wait({ timeoutMs: 8000 });
  set(true);
  await t.send('again'); await t.wait({ timeoutMs: 8000 });
  const { args, config: used } = calls().at(-1);
  assert.equal(used, third); assert.ok(args.includes('--allow-account-switch'));
  assert.equal(after(args, '--resume'), path.join(other, 'projects/p', `${t.id}.jsonl`));
  assert.match(t.note, /third, which now receives the whole conversation/);
  assert.equal(thread(t.name).entry.configDir, third);
  fs.rmSync(path.join(other, 'projects/p', `${t.id}.jsonl`));
  await assert.rejects(t.send('gone'), /cannot be asked or continued/);
  fs.writeFileSync(config, saved);
});
test('runs the command named in the settings', async () => {
  const config = path.join(process.env.FEAT_HOME, 'config.json'), saved = fs.readFileSync(config, 'utf8');
  fs.writeFileSync(path.join(bin, 'wrapper'), `#!/bin/sh\necho "$1" >> "${tmp}/wrapped"\nshift\nexec claude "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(config, JSON.stringify({ claude: { configDirs: ['~/other'], command: ['wrapper', 'cli'] } }));
  assert.equal((await (await launch('go')).wait({ timeoutMs: 8000 })).state, 'completed');
  assert.match(fs.readFileSync(path.join(tmp, 'wrapped'), 'utf8'), /^(cli\n)+$/);
  fs.writeFileSync(config, saved);
});
test('lists models, lists threads, and forgets only its own records', async () => {
  assert.deepEqual(await listClaudeModels(), [{ id: 'default', displayName: 'Default', description: 'd', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }]);
  assert.ok((await list()).every((s) => s.agent === 'claude'));
  const t = await launch('SLOW');
  assert.throws(() => forget(t.name), /still running/);
  await t.interrupt(); forget(t.name);
  assert.equal(fs.existsSync(path.join(process.env.FEAT_HOME, 'claude', t.id)), false);
  assert.ok(fs.existsSync(path.join(other, 'projects/p', `${t.id}.jsonl`)));
});
