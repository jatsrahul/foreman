#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { HOME, IS_WIN, nodePath, bold, dim, green, yellow, red, readJson, writeJson, writeFile, removeFromPath, removeHomeDir } from './lib/common.mjs';
import { MODES, settingsFor, shortName } from './lib/policy.mjs';

const VERSION = '1.0.0';
const APP = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HOME, '.foreman');
const CONFIG = path.join(DIR, 'config.json');
const HOOK = path.join(APP, 'hook.mjs');
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const CODEX = process.env.CODEX_HOME || path.join(HOME, '.codex');
const MATCHER = '^(Agent|Task|WebSearch|WebFetch|mcp__.*)$';
const AGENTS = ['foreman-scout', 'foreman-builder', 'foreman-architect'];
const TOML_START = '# foreman: start (added by Foreman, removed by "aiforeman uninstall")';
const TOML_END = '# foreman: end';

const HELP = `${bold('Foreman')} ${VERSION}: small jobs go to small models, every time.

  aiforeman status            what is switched on, and how it is set
  aiforeman mode <name>       saver, balanced or best
  aiforeman report [days]     what Foreman did (last 7 days unless you say)
  aiforeman doctor            run a real check of every part
  aiforeman off | on          pause Foreman everywhere, or bring it back
  aiforeman install [--mode <name>] [--only claude|codex]
  aiforeman uninstall         remove it and put everything back

In any chat you can also type "foreman saver", "foreman balanced", "foreman best",
"foreman off" (for that message), or simply "use opus".`;

const say = (s = '') => console.log(s);
class Stop extends Error {}
const exists = (p) => fs.existsSync(p);
const config = () => readJson(CONFIG, {}) || {};
const isOurs = (h) => /hook\.mjs|foreman-hook/.test(JSON.stringify(h)) && /[\\/]\.foreman[\\/]/.test([h.command, ...(h.args || [])].join(' '));

function backup(file) {
  if (!exists(file)) return;
  const to = path.join(DIR, 'backups', `${new Date().toISOString().replace(/[:.]/g, '-')}-${path.basename(file)}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(file, to);
}

// Take our entries out of a hooks object; everything else stays as it was.
export function withoutOurs(hooks = {}) {
  const out = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) { out[event] = groups; continue; }
    const kept = groups.map((g) => (g && Array.isArray(g.hooks) && g.hooks.some(isOurs) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g)).filter((g) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
    if (kept.length || groups.length === 0) out[event] = kept;
  }
  return out;
}

function addHooks(file, handler, matcher) {
  const data = readJson(file, {}) || {};
  const hooks = withoutOurs(data.hooks);
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStop', 'Stop']) {
    hooks[event] = [...(hooks[event] || []), { ...(event === 'PreToolUse' ? { matcher } : {}), hooks: [handler] }];
  }
  backup(file);
  writeJson(file, { ...data, hooks });
}

function removeHooks(file) {
  if (!exists(file)) return;
  const data = readJson(file, {}) || {};
  if (!data.hooks) return;
  const hooks = withoutOurs(data.hooks);
  const next = { ...data, hooks };
  if (!Object.keys(hooks).length) delete next.hooks;
  if (JSON.stringify(next) === JSON.stringify(data)) return;
  if (!Object.keys(next).length) fs.rmSync(file);
  else writeJson(file, next);
}

function agentToml(name) {
  const text = fs.readFileSync(path.join(APP, 'agents', `${name}.md`), 'utf8').replace(/\r\n/g, '\n');
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  const size = { scout: 'small', builder: 'medium', architect: 'large' }[name.split('-')[1]];
  return `name = "${name.replace('-', '_')}"\n${/^description: .*$/m.exec(head)[0].replace(': ', ' = ')}\nmodel = "${settingsFor(config()).codex[size]}"\ndeveloper_instructions = """\n${body.trim()}\n"""\n`;
}

function installClaude() {
  const settings = path.join(CLAUDE, 'settings.json');
  addHooks(settings, { type: 'command', command: nodePath(), args: [HOOK, 'claude'], timeout: 15 }, MATCHER);
  for (const n of AGENTS) writeFile(path.join(CLAUDE, 'agents', `${n}.md`), fs.readFileSync(path.join(APP, 'agents', `${n}.md`), 'utf8'));
}

function codexCommand() {
  if (!IS_WIN) return { command: `'${nodePath().replace(/'/g, "'\\''")}' '${HOOK.replace(/'/g, "'\\''")}' codex` };
  // Codex uses PowerShell here, where a quoted path alone is only text. This form
  // starts the small file from PowerShell and from the classic command prompt.
  const shim = path.join(DIR, 'bin', 'foreman-hook.cmd');
  writeFile(shim, `@echo off\r\n"${nodePath()}" "${HOOK}" codex\r\n`);
  const command = `cmd /c "${shim}"`;
  return { command, commandWindows: command };
}

function installCodex() {
  addHooks(path.join(CODEX, 'hooks.json'), { type: 'command', ...codexCommand(), timeout: 15 }, '^(Agent|.*spawn_agent)$');
  for (const n of AGENTS) writeFile(path.join(CODEX, 'agents', `${n}.toml`), agentToml(n));
  // A default for helpers, so even a helper the hook never sees is not on the biggest model.
  const file = path.join(CODEX, 'config.toml');
  const text = stripToml(exists(file) ? fs.readFileSync(file, 'utf8') : '');
  if (/^\s*\[agents[\].]|^\s*agents\s*[.=]/m.test(text)) return 'kept your own [agents] settings in config.toml';
  backup(file);
  writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${TOML_START}\n[agents]\ndefault_subagent_model = "${settingsFor(config()).codex.medium}"\n${TOML_END}\n`);
  return '';
}

function stripToml(text) {
  const a = text.indexOf(TOML_START); if (a < 0) return text;
  const b = text.indexOf(TOML_END, a);
  return b < 0 ? text : text.slice(0, a) + text.slice(b + TOML_END.length).replace(/^\r?\n/, '');
}

function uninstallCodex() {
  removeHooks(path.join(CODEX, 'hooks.json'));
  for (const n of AGENTS) fs.rmSync(path.join(CODEX, 'agents', `${n}.toml`), { force: true });
  const file = path.join(CODEX, 'config.toml');
  if (!exists(file)) return;
  const text = fs.readFileSync(file, 'utf8'); const clean = stripToml(text);
  if (clean !== text) { if (clean.trim()) writeFile(file, clean); else fs.rmSync(file); }
}

function uninstallClaude() {
  removeHooks(path.join(CLAUDE, 'settings.json'));
  for (const n of AGENTS) fs.rmSync(path.join(CLAUDE, 'agents', `${n}.md`), { force: true });
}

const flag = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] ?? ''; };
function wantMode(m) {
  if (!MODES[m]) throw new Stop(`"${m}" is not a mode. Choose saver, balanced or best.`);
  return m;
}
const hasClaude = () => exists(CLAUDE) || exists(path.join(HOME, '.claude.json')) || onPath('claude');
const hasCodex = () => exists(CODEX) || onPath('codex');
function onPath(name) {
  return (process.env.PATH || process.env.Path || '').split(path.delimiter).some((d) => d && (IS_WIN ? ['.exe', '.cmd'] : ['']).some((x) => exists(path.join(d, name + x))));
}

function install(args) {
  const mode = flag(args, '--mode'); const only = flag(args, '--only');
  if (mode !== undefined) wantMode(mode);
  if (only !== undefined && !['claude', 'codex'].includes(only)) throw new Stop('--only takes claude or codex.');
  const c = config();
  const next = { ...c, mode: mode || c.mode || 'balanced', enabled: true };
  const targets = only ? [only] : [hasClaude() && 'claude', hasCodex() && 'codex'].filter(Boolean);
  if (!targets.length) targets.push('claude');
  // Check every file parses before changing any of them.
  readJson(path.join(CLAUDE, 'settings.json')); readJson(path.join(CODEX, 'hooks.json'));
  writeJson(CONFIG, { ...next, installedFor: [...new Set([...(c.installedFor || []), ...targets])] });
  say(`\n${bold('Foreman is on')} in ${next.mode} mode.\n`);
  if (targets.includes('claude')) {
    installClaude();
    say(`  ${green('Claude Code')}  terminal, editor and the Code tab. Open a new session to start.`);
  }
  if (targets.includes('codex')) {
    const noteText = installCodex();
    say(`  ${green('Codex')}        open it, type /hooks and approve Foreman once. Codex asks this for every new hook.`);
    if (noteText) say(dim(`               ${noteText}`));
  }
  say(`  ${yellow('Cowork')}       add it in the app: Customize > Plugins > Add marketplace >\n               jatsrahul/foreman, then install Foreman.`);
  say(`\nCheck it any time with ${bold('aiforeman status')}${process.platform === 'win32' ? '' : ' (in a new terminal window)'}. Remove it with ${bold('aiforeman uninstall')}.\n`);
}

function installed() {
  const s = readJson(path.join(CLAUDE, 'settings.json'), {}) || {};
  const h = readJson(path.join(CODEX, 'hooks.json'), {}) || {};
  const has = (hooks) => ['PreToolUse', 'UserPromptSubmit', 'SessionStart', 'SubagentStop', 'Stop'].every((e) => (hooks?.[e] || []).some((g) => (g.hooks || []).some(isOurs)));
  return { claude: has(s.hooks), codex: has(h.hooks), disabled: Boolean(s.disableAllHooks), forced: (s.env || {}).CLAUDE_CODE_SUBAGENT_MODEL_FORCE || process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE };
}

function status() {
  const c = config(); const s = settingsFor(c); const i = installed();
  const row = (name, on) => say(`  ${name.padEnd(12)} ${on ? green('on') : dim('not set up')}`);
  say(`\n${bold('Foreman')} ${c.enabled === false ? red('is paused') : green('is on')}, ${s.mode} mode\n`);
  row('Claude Code', i.claude); row('Codex', i.codex);
  say(dim('  Cowork       shows in the app under Customize > Plugins'));
  say(`\n  ${'Job'.padEnd(10)}${'Claude'.padEnd(12)}Codex`);
  for (const k of ['small', 'medium', 'large']) say(`  ${k.padEnd(10)}${shortName(s.claude[k]).padEnd(12)}${s.codex[k]}`);
  if (i.disabled) say(yellow('\n  Claude Code has all hooks switched off (disableAllHooks), so Foreman cannot work there.'));
  if (i.forced) say(yellow('\n  CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set. Claude Code then ignores the model Foreman picks.'));
  say();
}

function report(days) {
  const n = days === undefined ? 7 : Number(days);
  if (!(n > 0)) throw new Stop('Give the number of days, for example: aiforeman report 30');
  const dir = path.join(DIR, 'state'); const events = []; let sessions = 0;
  for (const f of exists(dir) ? fs.readdirSync(dir) : []) {
    const mine = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }).filter((e) => Date.now() - e.t < n * 864e5);
    if (mine.length) sessions++; events.push(...mine);
  }
  say(`\n${bold('Foreman')}, last ${n} ${n === 1 ? 'day' : 'days'}\n`);
  const agents = events.filter((e) => e.e === 'agent');
  if (!agents.length && !events.some((e) => e.e === 'block')) return say('  Nothing yet. Start a new session and give it a task with several parts.\n');
  const by = {}; for (const e of agents) by[shortName(e.model)] = (by[shortName(e.model)] || 0) + 1;
  say(`  Sessions            ${sessions}`);
  say(`  Helpers started     ${agents.length}  (${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'})`);
  say(`  Moved to smaller    ${agents.filter((e) => e.from).length}`);
  say(`  Kept off main chat  ${events.filter((e) => e.e === 'block' && e.kind !== 'fork').length} small steps`);
  const valve = events.filter((e) => e.e === 'valve').length;
  if (valve) say(yellow(`  Let through         ${valve}, after three refusals with no helper started`));
  say(dim('\n  Latest')); for (const e of agents.slice(-8)) say(`  ${shortName(e.model).padEnd(14)} ${e.d || '(no description)'}${e.from ? dim(`  was ${e.from}`) : ''}`);
  say();
}

function doctor() {
  const i = installed(); let bad = 0;
  const check = (ok, text, fix) => { say(`  ${ok ? green('ok ') : red('no ')} ${text}`); if (!ok) { bad++; if (fix) say(`      ${fix}`); } };
  say(`\n${bold('Checking Foreman')}\n`);
  const c = config();
  check(c.enabled !== false, 'Foreman is switched on', 'Run: aiforeman on');
  for (const app of c.installedFor || []) {
    check(i[app], `${app === 'claude' ? 'Claude Code' : 'Codex'} calls Foreman`, 'Run: aiforeman install');
    if (c.enabled === false) continue;
    // Run the hook the way the app does, with an oversized model on a small job.
    const big = app === 'claude' ? 'opus' : 'gpt-6.3-astra';
    const event = { session_id: `doctor-${process.pid}`, hook_event_name: 'PreToolUse', model: big, tool_name: app === 'claude' ? 'Agent' : 'spawn_agent', tool_input: app === 'claude' ? { description: 'Find files', prompt: 'x', model: big } : { task_name: 'find_files', message: 'x', model: big } };
    const r = spawnSync(nodePath(), [HOOK, app], { input: JSON.stringify(event), encoding: 'utf8', windowsHide: true });
    let got; try { got = JSON.parse(r.stdout).hookSpecificOutput.updatedInput.model; } catch { /* reported below */ }
    const want = settingsFor(c)[app].small;
    check(got === want, `A small job sent to ${shortName(big)} is moved to ${shortName(want)}`, r.stderr || 'The check gave no answer. See ~/.foreman/error.log');
    fs.rmSync(path.join(DIR, 'state', `doctor-${process.pid}.jsonl`), { force: true });
  }
  check(!i.disabled, 'Hooks are allowed in Claude Code', 'Remove disableAllHooks from ~/.claude/settings.json');
  check(!i.forced, 'Nothing overrides the model Foreman picks', 'Remove CLAUDE_CODE_SUBAGENT_MODEL_FORCE');
  say(bad ? red(`\n  ${bad} thing${bad > 1 ? 's' : ''} to fix.\n`) : green('\n  All good.\n'));
  if (i.codex) say(dim('  Codex also needs your one-time approval under /hooks, which only Codex can show.\n'));
  return bad ? 1 : 0;
}

function setMode(m) {
  if (!m) return say(`Mode: ${settingsFor(config()).mode}. Change it with: aiforeman mode saver | balanced | best`);
  writeJson(CONFIG, { ...config(), mode: wantMode(m) });
  if ((config().installedFor || []).includes('codex')) installCodex();
  say(`Foreman is in ${bold(m)} mode. It applies from your next message.`);
}

function uninstall() {
  uninstallClaude(); uninstallCodex(); removeFromPath('foreman'); removeHomeDir('foreman');
  say('Foreman is removed and your settings are as they were.');
  say('If you added it in Cowork, remove it there too: Customize > Plugins.');
}

function main([cmd, ...args]) {
  switch (cmd) {
    case undefined: case 'help': case '--help': case '-h': return say(HELP);
    case '--version': case '-v': case 'version': return say(VERSION);
    case 'install': return install(args);
    case 'status': return status();
    case 'mode': return setMode(args[0]);
    case 'report': return report(args[0]);
    case 'doctor': return doctor();
    case 'on': case 'off':
      writeJson(CONFIG, { ...config(), enabled: cmd === 'on' });
      return say(cmd === 'on' ? 'Foreman is back on.' : 'Foreman is paused. Bring it back with: aiforeman on');
    case 'uninstall': return uninstall();
    default: say(`Foreman has no command called "${cmd}".\n\n${HELP}`); return 1;
  }
}

try { process.exitCode = main(process.argv.slice(2)) || 0; } catch (e) {
  console.error(process.env.DEBUG ? e.stack : `Foreman stopped: ${e.message}`);
  process.exitCode = 1;
}
