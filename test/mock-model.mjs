// A tiny stand-in for the Anthropic and OpenAI model APIs, so the real Claude
// Code and Codex programs can be driven through Foreman without an account.
// The "model" plays a script: each main-chat turn runs the next step.
import http from 'node:http';
import fs from 'node:fs';

// Newer Codex models list their tools inside the input, some of them grouped.
function toolNames(j) {
  const all = [...(j.tools || []), ...(Array.isArray(j.input) ? j.input : []).filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools || [])];
  return all.flatMap((t) => (t.tools ? t.tools.map((x) => x.name) : [t.name || t.type]));
}

export function startMock({ steps, logFile }) {
  const log = [];
  let mainTurn = 0;
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    let j = {}; try { j = JSON.parse(body || '{}'); } catch { /* not json */ }
    const text = JSON.stringify(j.messages || j.input || '');
    const entry = { url: req.url, model: j.model, tools: toolNames(j), text, system: JSON.stringify(j.system || j.instructions || '') , raw: j};
    log.push(entry);
    if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
    const isHelper = text.includes('HELPER-JOB') && !text.includes('MAIN-TASK');
    const isMain = text.includes('MAIN-TASK') && entry.tools.length > 3;
    const step = isMain && !isHelper ? steps[mainTurn++] : null;
    if (req.url.includes('/v1/messages')) return anthropic(res, j, step, req.url);
    if (req.url.includes('/responses')) return openai(res, j, step);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[],"models":[]}');
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ port: server.address().port, log, close: () => server.close() })));
}

function anthropic(res, j, step, url) {
  if (url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"input_tokens":10}'); }
  const content = step ? step.map((s, i) => ({ type: 'tool_use', id: `toolu_${Date.now()}${i}`, name: s.name, input: s.input })) : [{ type: 'text', text: 'done' }];
  const msg = { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
  if (!j.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...msg, content, stop_reason: step ? 'tool_use' : 'end_turn' })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: msg });
  content.forEach((c, index) => {
    if (c.type === 'text') { ev('content_block_start', { index, content_block: { type: 'text', text: '' } }); ev('content_block_delta', { index, delta: { type: 'text_delta', text: c.text } }); }
    else { ev('content_block_start', { index, content_block: { ...c, input: {} } }); ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } }); }
    ev('content_block_stop', { index });
  });
  ev('message_delta', { delta: { stop_reason: step ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  ev('message_stop', {}); res.end();
}

function openai(res, j, step) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const id = 'resp_' + Date.now();
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('response.created', { response: { id } });
  const items = step
    ? step.map((s, i) => ({ type: 'function_call', id: `fc_${i}`, call_id: `call_${Date.now()}${i}`, name: s.name, ...(s.namespace ? { namespace: s.namespace } : {}), arguments: JSON.stringify(s.input) }))
    : [{ type: 'message', id: 'm1', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }];
  for (const item of items) ev('response.output_item.done', { item });
  ev('response.completed', { response: { id, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: null, output_tokens_details: null } } });
  res.end();
}
