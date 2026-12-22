// Called by Claude Code, Cowork and Codex at each step. Reads one event, answers, exits.
// Rule number one: if anything goes wrong here, stay out of the way.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, settingsFor, readRequest, briefing, receipt } from './lib/policy.mjs';

const app = process.argv[2] === 'codex' ? 'codex' : 'claude';
const asPlugin = process.argv[3] === 'plugin';
const own = path.join(os.homedir(), '.foreman');
const base = asPlugin && process.env.CLAUDE_PLUGIN_DATA ? process.env.CLAUDE_PLUGIN_DATA : own;

function json(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } }

function sessionFile(id) { return path.join(base, 'state', `${String(id || 'none').replace(/[^\w-]/g, '').slice(0, 80) || 'none'}.jsonl`); }
function readEvents(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
}
// Appending one short line is safe when several helpers report at the same moment.
function note(file, prompt, event) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ t: Date.now(), p: prompt, ...event }) + '\n');
}

function agentModel(type, cwd) {
  if (!type || !/^[\w-]+$/.test(type)) return type.includes(':') ? 'set by its plugin' : null;
  for (const dir of [path.join(cwd || '.', '.claude'), process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')]) {
    let text; try { text = fs.readFileSync(path.join(dir, 'agents', `${type}.md`), 'utf8'); } catch { continue; }
    const m = /^---\r?\n[\s\S]*?^model:[ \t]*["']?([\w.-]+)[\s\S]*?^---/m.exec(text);
    return m && m[1] !== 'inherit' ? m[1] : null;
  }
  return null;
}

// The model a helper really used, from its own transcript.
function modelUsed(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"assistant"')) continue;
    try { const m = JSON.parse(line).message?.model; if (m && m !== '<synthetic>') return m; } catch { /* half-written line */ }
  }
  return null;
}

function tidy() {
  const dir = path.join(base, 'state');
  try { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (Date.now() - fs.statSync(p).mtimeMs > 30 * 864e5) fs.rmSync(p); } } catch { /* nothing yet */ }
}

function main(input) {
  const config = json(path.join(own, 'config.json')) || {};
  if (config.enabled === false) return null;
  // Installed on this machine and as a plugin: the installed one does the job.
  // Look at the settings this very session uses: Cowork can run with its own.
  if (asPlugin) {
    const s = json(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'));
    if (/[\\/]\.foreman[\\/]+app[\\/]+hook\.mjs/.test(JSON.stringify(s?.hooks || ''))) return null;
  }

  const file = sessionFile(input.session_id);
  const all = readEvents(file);
  const prompt = input.prompt_id || input.turn_id || '';
  const settings = settingsFor(config, all.filter((e) => e.mode).pop()?.mode);
  const event = input.hook_event_name;
  const context = (additionalContext) => ({ hookSpecificOutput: { hookEventName: event, additionalContext } });

  if (event === 'SessionStart') { tidy(); return context(briefing(app, settings)); }
  if (event === 'UserPromptSubmit') {
    const asked = readRequest(input.prompt);
    if (Object.keys(asked).length) note(file, prompt, { e: 'user', ...asked });
    return asked.mode ? context(briefing(app, settingsFor(config, asked.mode))) : null;
  }
  if (event === 'SubagentStop') {
    // Codex names the helper's model in the event; Claude's is in the transcript.
    const model = app === 'codex' ? input.model : input.agent_transcript_path && modelUsed(input.agent_transcript_path);
    if (model) note(file, prompt, { e: 'ran', model });
    return null;
  }
  if (event === 'Stop') {
    const text = receipt(all.slice(all.map((e) => e.e).lastIndexOf('receipt') + 1));
    if (!text) return null;
    note(file, prompt, { e: 'receipt', text });
    return { systemMessage: text };
  }
  if (event !== 'PreToolUse') return null;

  const type = input.tool_input?.subagent_type || '';
  const result = decide({
    app, settings, tool: input.tool_name, input: input.tool_input || {}, mainModel: input.model,
    inHelper: Boolean(input.agent_id), events: all.filter((e) => e.p === prompt),
    agentModel: app === 'claude' ? agentModel(type, input.cwd) : null,
  });
  if (result.log) note(file, prompt, result.log);
  if (result.action === 'deny') return { hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: result.reason } };
  if (result.action === 'rewrite') return { hookSpecificOutput: { hookEventName: event, permissionDecision: 'allow', updatedInput: result.input } };
  return null;
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const answer = main(JSON.parse(raw));
    if (answer) process.stdout.write(JSON.stringify(answer));
  } catch (e) {
    try { fs.mkdirSync(base, { recursive: true }); fs.appendFileSync(path.join(base, 'error.log'), `${new Date().toISOString()} ${e.stack}\n`); } catch { /* give up quietly */ }
  }
});
