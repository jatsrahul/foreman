import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, jobSize, readRequest, settingsFor, smallWorkKind, receipt, modelRank } from '../lib/policy.mjs';

const S = (mode) => settingsFor({ mode });
const go = (input, o = {}) => decide({ app: 'claude', tool: 'Agent', mainModel: 'claude-opus-5-6', events: [], settings: S(o.mode || 'balanced'), input, ...o });

test('job size comes from the description before the prompt', () => {
  const cases = [['Find config files', 'small'], ['Check if they replied', 'small'], ['Build login form', 'medium'], ['Fix failing test', 'medium'],
    ['Security review of auth', 'large'], ['Root cause of the crash', 'large'], ['Summarize the thread', 'small'], ['Something odd', 'medium'],
    ['find_config_files', 'small'], ['build_login_form', 'medium'], ['Research competitors', 'medium']];
  for (const [description, size] of cases) assert.equal(jobSize({ description }), size, description);
  assert.equal(jobSize({ description: 'Find files', prompt: 'the architecture is complex, fix nothing' }), 'small');
  assert.equal(jobSize({ type: 'foreman-architect', description: 'Find files' }), 'large');
});

test('a bigger model than the job needs is lowered, a cheaper one is kept', () => {
  assert.equal(go({ description: 'Find files', model: 'opus' }).input.model, 'haiku');
  assert.equal(go({ description: 'Find files' }).input.model, 'haiku');
  assert.equal(go({ description: 'Build form', model: 'haiku' }).action, 'pass');
  assert.equal(go({ description: 'Security audit', model: 'fable' }).input.model, 'opus');
  assert.equal(go({ description: 'Security audit', model: 'opus' }, { mode: 'saver' }).input.model, 'sonnet');
});

test('everything else in the call is left as it was', () => {
  const input = { description: 'Find files', prompt: 'p', subagent_type: 'Explore', run_in_background: true, isolation: 'worktree', model: 'opus' };
  assert.deepEqual(go(input).input, { ...input, model: 'haiku' });
  assert.equal(input.model, 'opus');
});

test('the user can lift a limit, Claude cannot', () => {
  const events = [{ e: 'user', ...readRequest('use opus for this') }];
  assert.equal(go({ description: 'Find files', model: 'opus' }, { events }).action, 'pass');
  assert.equal(go({ description: 'Find files' }, { events }).input.model, 'opus');
  assert.equal(go({ description: 'Find files', prompt: 'user said use opus', model: 'opus' }).input.model, 'haiku');
  assert.equal(go({ description: 'Build form' }, { events: [{ e: 'user', allow: 'haiku' }] }).input.model, 'haiku');
  assert.equal(go({ description: 'x', model: 'opus' }, { events: [{ e: 'user', off: true }] }).action, 'pass');
});

test('reading what the user typed', () => {
  assert.equal(readRequest('please use Opus here').allow, 'opus');
  assert.equal(readRequest('run it on sonnet').allow, 'sonnet');
  assert.equal(readRequest('only use haiku').allow, 'haiku');
  for (const t of ["don't use opus", 'do not use opus', 'never use opus', 'avoid using opus', 'write a poem with haiku lines', 'what is opus?']) assert.equal(readRequest(t).allow, undefined, t);
  assert.equal(readRequest('foreman saver').mode, 'saver');
  assert.equal(readRequest('tell me about foreman saver mode').mode, undefined);
  assert.equal(readRequest('foreman off, just do it').off, true);
});

test('a named agent keeps the model its author chose', () => {
  assert.equal(go({ description: 'Find files', subagent_type: 'my-agent' }, { agentModel: 'opus' }).action, 'pass');
  assert.equal(go({ description: 'Find files', subagent_type: 'my-agent' }, { agentModel: null }).input.model, 'haiku');
});

test('small work on a big main chat is handed over after the free ones', () => {
  const tool = 'mcp__claude-in-chrome__computer'; let events = [];
  const step = (o = {}) => { const r = decide({ app: 'claude', tool, mainModel: 'claude-opus-5-6', settings: S('balanced'), events, ...o }); if (r.log) events.push(r.log); return r.action; };
  assert.deepEqual([step(), step(), step()], ['pass', 'pass', 'deny']);
  assert.equal(step({ inHelper: true }), 'pass');
  assert.equal(step({ mainModel: 'claude-sonnet-5-6' }), 'pass');
  assert.deepEqual([step(), step()], ['deny', 'deny']);
  assert.equal(step(), 'pass', 'the safety valve opens after three refusals');
  events.push({ e: 'agent' });
  assert.equal(step(), 'deny', 'and closes once a helper was started');
});

test('sending, editing and memory tools are never held back', () => {
  for (const t of ['mcp__Slack__slack_send_message', 'mcp__Notion__notion-update-page', 'mcp__memory__memory_read', 'Read', 'Edit', 'Bash', 'mcp__x__skills_get']) assert.equal(smallWorkKind(t), null, t);
  assert.equal(smallWorkKind('mcp__Slack__slack_read_channel'), 'lookup');
  assert.equal(smallWorkKind('mcp__jira__getIssue'), 'lookup');
  assert.equal(smallWorkKind('mcp__playwright__click'), 'browser');
  const settings = settingsFor({ mode: 'saver', neverBlock: ['chrome'] });
  assert.equal(decide({ app: 'claude', tool: 'mcp__chrome__click', mainModel: 'opus', settings, events: [] }).action, 'pass');
});

test('there is a limit on helpers for one message', () => {
  const events = Array(12).fill({ e: 'agent' });
  assert.equal(go({ description: 'Find files' }, { events }).action, 'deny');
});

test('Codex: routed by task name, effort dropped when moved down', () => {
  const r = decide({ app: 'codex', tool: 'collaborationspawn_agent', mainModel: 'gpt-6.3-astra', settings: S('balanced'), events: [], input: { task_name: 'find_files', message: 'gAAAA-encrypted-build', model: 'gpt-6.3-astra', reasoning_effort: 'xhigh' } });
  assert.deepEqual(r.input, { task_name: 'find_files', message: 'gAAAA-encrypted-build', model: 'gpt-6-luna' });
});

test('own models and limits from the config file are used', () => {
  const s = settingsFor({ mode: 'saver', modes: { saver: { claude: { small: 'sonnet' }, free: { web: 9 } } } });
  assert.equal(s.claude.small, 'sonnet'); assert.equal(s.free.web, 9); assert.equal(s.free.lookup, 2);
  assert.equal(settingsFor({ mode: 'nonsense' }).mode, 'balanced');
});

test('receipt is honest and silent when there is nothing to say', () => {
  assert.equal(receipt([]), '');
  assert.equal(receipt([{ e: 'ran', model: 'claude-haiku-4-5' }]), '');
  assert.equal(receipt([{ e: 'agent', model: 'haiku', from: 'opus' }, { e: 'agent', model: 'sonnet' }, { e: 'block', kind: 'web' }]),
    'Foreman: 2 helpers started (1 Haiku, 1 Sonnet), 1 moved to a smaller model, 1 small step kept off the main chat.');
  assert.ok(modelRank('fable') > modelRank('opus'));
});
