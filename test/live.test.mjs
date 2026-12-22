// Drives the real Claude Code and Codex programs, with a pretend model behind them.
// Skipped when a program is not on this machine. Set CODEX_BIN to point at Codex.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-model.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WIN = process.platform === 'win32';
const find = (n) => { const r = spawnSync(WIN ? 'where' : 'which', [n], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.split(/\r?\n/).filter((l) => !WIN || /\.(exe|cmd)$/i.test(l))[0] : null; };
const claude = process.env.CLAUDE_BIN || find('claude');
const codex = process.env.CODEX_BIN || find('codex');

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman live '));
  fs.mkdirSync(path.join(h, 'proj'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|MCP_|CODEX|OPENAI)/.test(k)));
  return { h, env: { ...env, HOME: h, USERPROFILE: h } };
}
const cli = (env, ...a) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...a], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
// The hook must sit in ~/.foreman/app, as the installer leaves it.
function put(h, env, only, mode = 'balanced') {
  const app = path.join(h, '.foreman', 'app');
  fs.cpSync(ROOT, app, { recursive: true, filter: (s) => !/node_modules|\.git$/.test(s) });
  const r = spawnSync(process.execPath, [path.join(app, 'cli.mjs'), 'install', '--only', only, '--mode', mode], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}
const drive = (bin, args, opts) => new Promise((ok) => {
  const p = spawn(WIN && /\.cmd$/i.test(bin) ? `"${bin}"` : bin, WIN && /\.cmd$/i.test(bin) ? args.map((a) => `"${a}"`) : args, { ...opts, shell: WIN && /\.cmd$/i.test(bin), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const t = setTimeout(() => p.kill(), 90000); p.on('close', () => { clearTimeout(t); ok(out); });
});
const helperModels = (log) => log.filter((l) => l.text.includes('HELPER-JOB') && !l.text.includes('MAIN-TASK')).map((l) => l.model);

async function claudeRun(steps, { prompt = 'MAIN-TASK go', mode, plugin, extra = [] } = {}) {
  const { h, env } = home();
  const mock = await startMock({ steps });
  if (!plugin) put(h, env, 'claude', mode);
  Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock.port}`, ANTHROPIC_API_KEY: 'test-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', IS_SANDBOX: '1', NO_PROXY: '127.0.0.1' });
  const out = await drive(claude, ['-p', prompt, '--model', 'opus', '--dangerously-skip-permissions', ...(plugin ? ['--plugin-dir', ROOT] : []), ...extra], { cwd: path.join(h, 'proj'), env });
  mock.close();
  return { out, log: mock.log, h };
}
const agent = (input) => ({ name: 'Agent', input: { subagent_type: 'general-purpose', run_in_background: false, prompt: 'HELPER-JOB', ...input } });
const main = (log) => log.filter((l) => l.text.includes('MAIN-TASK'));

test('Claude Code: a small job asked for on Opus really runs on Haiku', { skip: !claude }, async () => {
  const { log, out, h } = await claudeRun([[agent({ description: 'Find config files', model: 'opus' })]]);
  assert.match(helperModels(log)[0] || out, /haiku/);
  assert.match(main(log)[0].text, /Foreman is active \(balanced mode\)/);
  const f = path.join(h, '.foreman', 'state'); const events = fs.readFileSync(path.join(f, fs.readdirSync(f)[0]), 'utf8');
  assert.match(events, /"e":"ran","model":"[^"]*haiku/);
  assert.match(events, /1 helper ran \(1 Haiku\), 1 moved to a smaller model/);
});
test('Claude Code: several helpers at once each get their own model', { skip: !claude }, async () => {
  const { log } = await claudeRun([[agent({ description: 'Search the docs' }), agent({ description: 'Build the login form' }), agent({ description: 'Find the root cause' })]]);
  const m = helperModels(log).map((x) => /haiku|sonnet|opus/.exec(x)[0]).sort();
  assert.deepEqual(m, ['haiku', 'opus', 'sonnet']);
});
test('Claude Code: "use opus" from the user is respected', { skip: !claude }, async () => {
  const { log } = await claudeRun([[agent({ description: 'Find config files', model: 'opus' })]], { prompt: 'MAIN-TASK go, use opus for this' });
  assert.match(helperModels(log)[0], /opus/);
});
test('Claude Code: saver mode refuses web lookups on the main chat', { skip: !claude }, async () => {
  const web = { name: 'WebFetch', input: { url: 'http://127.0.0.1:9/', prompt: 'x' } };
  const { log } = await claudeRun([[web], [web]], { mode: 'saver', extra: ['--tools', 'default'] });
  assert.match(main(log).at(-1).text, /belong to a smaller model/);
});
test('Plugin form (used by Cowork): works with nothing installed', { skip: !claude }, async () => {
  const { log, out } = await claudeRun([[agent({ description: 'Find config files', model: 'opus' })]], { plugin: true });
  assert.match(helperModels(log)[0] || out, /haiku/);
});

test('Codex: a small job asked for on the largest model is moved down', { skip: !codex }, async () => {
  for (const fork_turns of ['none', undefined]) {
    const { h, env } = home();
    const mock = await startMock({ steps: [[{ name: 'spawn_agent', namespace: 'collaboration', input: { task_name: 'find_config_files', message: 'HELPER-JOB', model: 'gpt-6.3-astra', ...(fork_turns ? { fork_turns } : {}) } }]] });
    fs.mkdirSync(path.join(h, '.codex'));
    env.CODEX_HOME = path.join(h, '.codex'); // Codex on Windows does not look at USERPROFILE
    fs.writeFileSync(path.join(h, '.codex', 'config.toml'), `model = "gpt-6.3-astra"\nmodel_provider = "m"\n[model_providers.m]\nname = "m"\nbase_url = "http://127.0.0.1:${mock.port}/v1"\nwire_api = "responses"\nenv_key = "TEST_KEY"\n`);
    put(h, env, 'codex');
    const out = await drive(codex, ['exec', '--skip-git-repo-check', '--dangerously-bypass-hook-trust', 'MAIN-TASK go'], { cwd: path.join(h, 'proj'), env: { ...env, TEST_KEY: 'x', NO_PROXY: '127.0.0.1' } });
    mock.close();
    if (process.env.DEBUG) { console.log(out.slice(-1500)); for (const l of mock.log) console.log(l.url, l.model, l.text.slice(-300)); const f = path.join(h, '.foreman', 'state'); console.log(fs.existsSync(f) && fs.readFileSync(path.join(f, fs.readdirSync(f)[0]), 'utf8')); }
    assert.ok(mock.log.some((l) => l.model === 'gpt-6-luna'), `no request on the small model (fork_turns ${fork_turns}):\n${out.slice(-1500)}`);
  }
});
