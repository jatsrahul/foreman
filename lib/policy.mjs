// What Foreman decides, with no reading or writing of files, so every rule can be tested.
export const RANK = { small: 1, medium: 2, large: 3 };

// Which model each size of job may use, per mode.
export const MODES = {
  saver: {
    claude: { small: 'haiku', medium: 'sonnet', large: 'sonnet' },
    codex: { small: 'gpt-6-luna', medium: 'gpt-6-luna', large: 'gpt-6.2-sol' },
    free: { browser: 0, lookup: 2, web: 1 }, maxHelpers: 6, blockForks: true,
  },
  balanced: {
    claude: { small: 'haiku', medium: 'sonnet', large: 'opus' },
    codex: { small: 'gpt-6-luna', medium: 'gpt-6.2-sol', large: 'gpt-6.3-astra' },
    free: { browser: 2, lookup: 5, web: 4 }, maxHelpers: 12, blockForks: false,
  },
  best: {
    claude: { small: 'sonnet', medium: 'opus', large: 'opus' },
    codex: { small: 'gpt-6.2-sol', medium: 'gpt-6.3-astra', large: 'gpt-6.3-astra' },
    free: null, maxHelpers: 24, blockForks: false,
  },
};

export function settingsFor(config = {}, sessionMode) {
  const mode = MODES[sessionMode] ? sessionMode : MODES[config.mode] ? config.mode : 'balanced';
  const base = MODES[mode];
  const own = (config.modes && config.modes[mode]) || {};
  return {
    mode,
    claude: { ...base.claude, ...own.claude },
    codex: { ...base.codex, ...own.codex },
    free: own.free === undefined ? base.free : own.free && { ...base.free, ...own.free },
    maxHelpers: own.maxHelpers || base.maxHelpers,
    blockForks: own.blockForks ?? base.blockForks,
    neverBlock: Array.isArray(config.neverBlock) ? config.neverBlock : [],
  };
}

// Bigger number = bigger model. Works for short names and full model ids.
export function modelRank(model) {
  const m = String(model || '').toLowerCase();
  if (/haiku|luna|mini|nano/.test(m)) return 1;
  if (/sonnet|terra|sol\b/.test(m)) return 2;
  if (/opus/.test(m)) return 3;
  if (/fable|mythos/.test(m)) return 4;
  if (/astra|^gpt-/.test(m)) return 3;
  return 0; // unknown
}

const LARGE = /\b(architect\w*|system design|design the (system|schema|api|data model)|root[- ]cause|race condition|deadlock|concurren\w+|threat model\w*|security (audit|review)|cryptograph\w*|migration (plan|strategy)|prove|hardest|trade-?offs?)\b/i;
const BUILD = /\b(implement\w*|build|building|writ(e|ing)|creat(e|ing)|fix\w*|refactor\w*|debug\w*|develop|draft\w*|analy[sz]\w*|review\w*|research\w*|compare|port|rewrite|design\w*|tests?)\b/i;
const SMALL = /\b(find|search\w*|locate|list\w*|look ?up|check\w*|status|read\w*|fetch\w*|get|grab|copy\w*|rename\w*|move|click\w*|open|navigate|scrape|extract\w*|count\w*|collect\w*|format\w*|convert|summari[sz]e|poll|monitor|watch|verify links|replies|reply check|screenshot|download\w*|explore)\b/i;

// The short description is the best signal; the prompt often mentions everything.
export function jobSize({ type = '', description = '', prompt = '' }) {
  const pinned = /foreman-(scout|builder|architect)$/.exec(type);
  if (pinned) return { scout: 'small', builder: 'medium', architect: 'large' }[pinned[1]];
  if (type === 'Explore') return 'small';
  if (type === 'Plan') return 'large';
  for (const text of [String(description).replace(/[_-]+/g, ' '), String(prompt).slice(0, 300)]) {
    if (LARGE.test(text)) return 'large';
    if (BUILD.test(text)) return 'medium';
    if (SMALL.test(text)) return 'small';
  }
  return 'medium';
}

// asked: model named in the call. Returns the model to use.
// A cheaper choice than the limit is always respected.
export function pickModel({ size, asked, table, userAllows }) {
  const limit = table[size];
  if (userAllows) return modelRank(userAllows) >= modelRank(limit) ? (asked && modelRank(asked) <= modelRank(userAllows) ? asked : userAllows) : userAllows;
  if (!asked) return limit;
  const rank = modelRank(asked);
  if (rank === 0) return limit;
  return rank > modelRank(limit) ? limit : asked;
}

// Read-only or mechanical tools a big model should hand to a helper.
export function smallWorkKind(tool) {
  if (tool === 'WebSearch' || tool === 'WebFetch') return 'web';
  const m = /^mcp__(.+?)__(.+)$/.exec(tool || '');
  if (!m) return null;
  const [, server, name] = m;
  if (/memory|skill|guide|foreman/i.test(server + ' ' + name)) return null;
  if (/chrome|browser|playwright|puppeteer|computer/i.test(server) || /^(browser|computer)_/i.test(name)) return 'browser';
  if (/(^|[_-])(read|search|list|get|fetch|find|query|lookup)([_-]|$)/i.test(name) || /^(read|search|list|get|fetch|find|query)[A-Z]/.test(name)) return 'lookup';
  return null;
}

// What the person typed can lift a limit, for that message only.
export function readRequest(text) {
  const t = String(text || '');
  const out = {};
  const mode = /^\s*foreman[ :]+(saver|balanced|best)\s*[.!]?\s*$/im.exec(t);
  if (mode) out.mode = mode[1].toLowerCase();
  if (/\b(foreman off|without foreman|skip foreman|ignore foreman)\b/i.test(t)) out.off = true;
  const re = /(\S+\s+)?(\S+\s+)?\b(?:use|using|switch to|run (?:(?:it|this|that|them|everything|all) )?(?:on|with))\s+(?:only\s+|just\s+|the\s+|claude\s+)*(haiku|sonnet|opus|fable|gpt-[\w.]+|luna|sol|astra)\b/gi;
  for (const m of t.matchAll(re)) {
    if (/\b(don'?t|do not|not|never|avoid|stop|without)\b/i.test(`${m[1] || ''}${m[2] || ''}`)) continue;
    out.allow = m[3].toLowerCase(); // the last one named wins
  }
  return out;
}

const KIND_TEXT = { browser: 'browser steps', lookup: 'app lookups', web: 'web lookups' };

// The one decision. events: what already happened for this message.
// Returns {action: 'pass'} | {action: 'deny', reason, log} | {action: 'rewrite', input, log}
export function decide({ app, tool, input = {}, mainModel, inHelper, settings, events, agentModel }) {
  const user = events.filter((e) => e.e === 'user');
  if (user.some((e) => e.off)) return { action: 'pass' };
  const allow = user.map((e) => e.allow).filter(Boolean).pop();
  const table = settings[app];

  if (tool === 'Agent' || tool === 'Task' || /spawn_agent$/.test(tool)) {
    const started = events.filter((e) => e.e === 'agent').length;
    if (started >= settings.maxHelpers) {
      return { action: 'deny', reason: `Foreman: ${started} helpers have already been started for this message, which is the limit in ${settings.mode} mode. Finish with the results you have, or tell the user more helpers are needed.`, log: { e: 'limit' } };
    }
    const type = input.subagent_type || input.agent_type || '';
    const description = input.description || input.task_name || '';
    const size = jobSize({ type, description, prompt: app === 'codex' ? '' : input.prompt });
    if (type === 'fork') {
      if (!settings.blockForks || allow) return { action: 'pass', log: { e: 'agent', size, model: 'same as main', d: description } };
      return { action: 'deny', reason: `Foreman: a fork always runs on the main chat's model. In saver mode start a normal helper instead, with everything it needs in the prompt and model "${table[size]}".`, log: { e: 'block', kind: 'fork' } };
    }
    // A named agent that carries its own model was set up that way on purpose.
    if (!input.model && !allow && agentModel && !/foreman-(scout|builder|architect)$/.test(type)) {
      return { action: 'pass', log: { e: 'agent', size, model: agentModel, d: description } };
    }
    const userAllows = allow && ((app === 'claude') === /haiku|sonnet|opus|fable/.test(allow)) ? (app === 'codex' ? codexName(allow) : allow) : null;
    const model = pickModel({ size, asked: input.model, table, userAllows });
    const from = input.model || (type === 'Explore' ? '' : mainModel);
    const lowered = modelRank(from) > modelRank(model);
    const log = { e: 'agent', size, model, d: String(description).slice(0, 80), ...(lowered ? { from: shortName(from) } : {}) };
    if (input.model === model) return { action: 'pass', log };
    const next = { ...input, model };
    // An effort picked for a big model may not exist on a small one.
    if (app === 'codex' && lowered) delete next.reasoning_effort;
    return { action: 'rewrite', input: next, log };
  }

  // Small work done by the main chat itself. Helpers are never held back here.
  if (app !== 'claude' || inHelper || !settings.free || allow) return { action: 'pass' };
  if (modelRank(mainModel) < (settings.mode === 'saver' ? 2 : 3)) return { action: 'pass' };
  const kind = smallWorkKind(tool);
  if (!kind || settings.neverBlock.some((n) => tool.toLowerCase().includes(String(n).toLowerCase()))) return { action: 'pass' };
  const used = events.filter((e) => e.e === 'small' && e.kind === kind).length;
  if (used < settings.free[kind]) return { action: 'pass', log: { e: 'small', kind } };
  // Safety valve: where no helper can be started, three refusals in a row open the gate.
  const lastAgent = events.map((e) => e.e).lastIndexOf('agent');
  const refusals = events.slice(lastAgent + 1).filter((e) => e.e === 'block' && e.kind === kind).length;
  if (refusals >= 3) return { action: 'pass', log: { e: 'valve', kind } };
  return {
    action: 'deny',
    reason: `Foreman: this chat runs on ${shortName(mainModel)}, and ${KIND_TEXT[kind]} belong to a smaller model. Start a helper with the Agent tool, model "${table.small}", and give it the whole job in one go: what to open or look up, how, and exactly what to report back. It has the same tools. Do not repeat this call yourself.`,
    log: { e: 'block', kind },
  };
}

function codexName(n) { return { luna: 'gpt-6-luna', sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' }[n] || n; }
export function shortName(m) {
  const s = String(m || '');
  const f = /(haiku|sonnet|opus|fable|mythos)/i.exec(s);
  return f ? f[1][0].toUpperCase() + f[1].slice(1).toLowerCase() : s || 'the main model';
}

export function briefing(app, settings) {
  const t = settings[app];
  const start = app === 'codex' ? 'spawn_agent' : 'the Agent tool';
  return `Foreman is active (${settings.mode} mode). It checks every helper you start and sets its model by the size of the job:
- small (searching, reading, clicking, copying, collecting, status checks): ${t.small}
- medium (building, fixing, writing, research, analysis): ${t.medium}
- large (architecture, root causes, security, hard trade-offs): ${t.large}
How to work with it:
1. Before a task with several parts, split it. Give ${start} the parts that do not depend on each other, at the same time. Keep a small single-step task yourself: a helper that saves nothing only adds cost.
2. ${app === 'codex' ? 'Foreman reads the task_name, so make it say what the job is, such as find_config_files or build_login_form.' : 'Start each description with a plain verb that says the job, such as "Find config files" or "Build login form".'}
3. A helper sees none of this chat. Put the goal, the inputs, the limits and the exact result you want in its prompt.
4. When helpers built something, have a different one check it before you report it as done.${app === 'claude' && settings.free ? `
5. Browser steps, app lookups and web lookups beyond a few per message are refused here in the main chat when it runs on a large model. Hand them to a ${t.small} helper from the start.` : ''}
Only the user can lift a limit, by naming a model in their message (for example "use opus").`;
}

export function receipt(events) {
  const ran = events.filter((e) => e.e === 'ran');
  const started = events.filter((e) => e.e === 'agent');
  if (!started.length && !events.some((e) => e.e === 'block' && e.kind !== 'fork')) return ''; // already told
  const complete = ran.length === started.length;
  const list = complete ? ran : started;
  const lowered = started.filter((e) => e.from).length;
  const taken = events.filter((e) => e.e === 'block' && e.kind !== 'fork').length;
  if (!list.length && !taken) return '';
  const by = {};
  for (const e of list) { const n = shortName(e.model); by[n] = (by[n] || 0) + 1; }
  const parts = [];
  if (list.length) parts.push(`${list.length} ${list.length === 1 ? 'helper' : 'helpers'} ${complete ? 'ran' : 'started'} (${Object.entries(by).map(([n, c]) => `${c} ${n}`).join(', ')})`);
  if (lowered) parts.push(`${lowered} moved to a smaller model`);
  if (taken) parts.push(`${taken} small ${taken === 1 ? 'step' : 'steps'} kept off the main chat`);
  return `Foreman: ${parts.join(', ')}.`;
}
