import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function setup() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman ümit '));
  const app = path.join(h, '.foreman', 'app');
  fs.cpSync(ROOT, app, { recursive: true, filter: (s) => !/node_modules|\.git$/.test(s) });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX)/.test(k)));
  Object.assign(env, { HOME: h, USERPROFILE: h });
  const cli = (...a) => spawnSync(process.execPath, [path.join(app, 'cli.mjs'), ...a], { env, encoding: 'utf8' });
  const hook = (event, which = 'claude') => { const r = spawnSync(process.execPath, [path.join(app, 'hook.mjs'), which], { env, input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8' }); assert.equal(r.status, 0); return r.stdout ? JSON.parse(r.stdout) : null; };
  const file = (p, text) => { const f = path.join(h, p); if (text === undefined) return fs.readFileSync(f, 'utf8'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  return { h, cli, hook, file, has: (p) => fs.existsSync(path.join(h, p)) };
}
const theirs = { model: 'opus', permissions: { allow: ['Read'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine.sh' }] }] } };

test('install keeps your settings, twice changes nothing more, uninstall puts all back', () => {
  const t = setup();
  t.file('.claude/settings.json', JSON.stringify(theirs, null, 2) + '\n');
  t.file('.codex/config.toml', 'model = "x"\n');
  assert.equal(t.cli('install', '--mode', 'saver').status, 0);
  const once = t.file('.claude/settings.json'); const s = JSON.parse(once);
  assert.equal(s.hooks.PreToolUse.length, 2); assert.equal(s.hooks.PreToolUse[0].hooks[0].command, 'mine.sh'); assert.equal(s.model, 'opus');
  const toml = t.file('.codex/config.toml');
  assert.match(toml, /default_subagent_model = "gpt-6-luna"/);
  assert.equal(t.cli('install').status, 0);
  assert.deepEqual(JSON.parse(t.file('.claude/settings.json')), s); assert.equal(t.file('.codex/config.toml'), toml);
  assert.match(t.file('.foreman/config.json'), /saver/, 'the mode survives a reinstall');
  const d = t.cli('doctor'); assert.equal(d.status, 0, d.stdout);
  assert.equal(t.cli('uninstall').status, 0);
  assert.deepEqual(JSON.parse(t.file('.claude/settings.json')), theirs);
  assert.equal(t.file('.codex/config.toml'), 'model = "x"\n');
  assert.ok(!t.has('.codex/hooks.json')); assert.ok(!t.has('.claude/agents/foreman-scout.md'));
});

test('a broken settings file is left alone and nothing is half installed', () => {
  const t = setup(); t.file('.claude/settings.json', '{ "a": 1, }');
  const r = t.cli('install'); assert.equal(r.status, 1); assert.match(r.stderr, /not valid JSON/);
  assert.equal(t.file('.claude/settings.json'), '{ "a": 1, }'); assert.ok(!t.has('.foreman/config.json'));
});

test('your own Codex [agents] settings win', () => {
  const t = setup(); const own = '[agents]\nmax_threads = 3\n'; t.file('.codex/config.toml', own);
  t.cli('install', '--only', 'codex'); assert.equal(t.file('.codex/config.toml'), own);
});

test('mode, off and on, bad input', () => {
  const t = setup(); t.cli('install', '--only', 'claude');
  const ev = { session_id: 's', prompt_id: 'p', hook_event_name: 'PreToolUse', model: 'claude-opus-5-6', tool_name: 'Agent', tool_input: { description: 'Security audit', model: 'opus' } };
  assert.equal(t.hook(ev), null);
  t.cli('mode', 'saver'); assert.equal(t.hook(ev).hookSpecificOutput.updatedInput.model, 'sonnet');
  t.cli('off'); assert.equal(t.hook(ev), null); assert.equal(t.cli('doctor').status, 1); t.cli('on');
  assert.equal(t.cli('mode', 'turbo').status, 1); assert.equal(t.cli('dance').status, 1);
  assert.match(t.cli('report').stdout, /Helpers started +2/);
});

test('the hook never gets in the way when something is wrong', () => {
  const t = setup();
  assert.equal(t.hook('not json'), null); assert.equal(t.hook({}), null);
  t.file('.foreman/config.json', '{broken'); assert.ok(t.hook({ hook_event_name: 'SessionStart', session_id: '../../x' }));
  assert.ok(!t.has('x.jsonl'));
});

test('installed and added as a plugin: only one of them acts', () => {
  const t = setup(); const run = (extra = {}) => spawnSync(process.execPath, [path.join(ROOT, 'hook.mjs'), 'claude', 'plugin'], { env: { ...process.env, HOME: t.h, USERPROFILE: t.h, CLAUDE_CONFIG_DIR: '', ...extra }, input: JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart' }), encoding: 'utf8' }).stdout;
  assert.match(run(), /Foreman is active/);
  t.cli('install', '--only', 'claude'); assert.equal(run(), '');
  assert.match(run({ CLAUDE_CONFIG_DIR: path.join(t.h, 'cowork') }), /Foreman is active/);
});
