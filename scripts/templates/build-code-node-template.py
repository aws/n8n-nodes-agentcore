#!/usr/bin/env python3
"""Generates examples/templates/build-a-tested-code-node-from-plain-english.json.

Kept as a script so prompts and Code node bodies stay readable and diffable.
Run: python3 scripts/templates/build-code-node-template.py
"""
import json
import pathlib

OUT = pathlib.Path(__file__).resolve().parents[2] / 'examples/templates/build-a-tested-code-node-from-plain-english.json'
CRED = {'agentCoreApi': {'id': 'REPLACE_WITH_YOUR_CREDENTIAL_ID', 'name': 'Amazon Bedrock AgentCore API'}}

CODER_PROMPT = """You write JavaScript for an n8n Code node and prove that it runs.

How the n8n Code node works:
- Mode "Run Once for All Items": read every input item with $input.all(). Each item is an object with a json property, for example { json: { name: "Ada" } }. Return an array of items, each { json: { ... } }.
- Mode "Run Once for Each Item": read the current item with $input.item (its data is also in $json). Return one item: { json: { ... } }.

Rules for the code you write:
- Plain JavaScript only. Do not use require or import. Do not call the network, the file system, or other nodes.
- Handle missing fields, null values and wrong types without throwing, unless the request says to fail.

Before you answer, run your code in the code_interpreter tool with language javascript. Define $input (and $json for each-item mode) from the sample items, wrap your code in a function, call it, and print the result. Fix the code until it runs without errors and returns the right shape.

Reply with exactly one ```javascript code block that contains only the Code node body (no $input definition and no wrapper function), then one line that starts with SUMMARY: and says in one sentence what the code does."""

TESTER_PROMPT = """You test JavaScript that someone else wrote for an n8n Code node. Your job is to find inputs where it breaks or does not do what was asked.

Use the code_interpreter tool with language javascript for every check. Simulate the Code node: define $input with all() and item, define $json for each-item mode, wrap the code body in a function, and call it.

Write and run at least 7 test cases in code:
1. the sample items exactly as given
2. an item with every field missing (json is {})
3. an item where the fields are null
4. an item where the fields have the wrong type (numbers instead of text, text instead of numbers)
5. an item where text fields are empty or only spaces
6. one realistic extra item that is different from the samples
7. for "Run Once for All Items": an empty list of items. For "Run Once for Each Item": an item with extra unexpected fields.

For each case, first write down the output the request implies for that input, then run the code and compare. A case passes only when the code does not throw, the output has the right shape (an array of { json: object } for all-items mode, or one { json: object } for each-item mode), and the output matches what the request asks for. Never decide a result without running it.

Reply with only a JSON object and nothing else:
{"verdict":"pass" or "fail","testsRun":<number>,"cases":[{"name":"...","passed":true or false,"problem":"what was expected and what came back, empty if passed"}]}
The verdict is "pass" only if every case passed."""

FIX_PROMPT = """=An independent tester ran your code and these cases failed:
{{ JSON.stringify($json.failedCases, null, 2) }}

Fix the code so that every case passes and it still does what the request asks. Run the fixed code in the code_interpreter tool on the sample items and on inputs like the failing ones. Reply in the same format as before: one ```javascript block with only the Code node body, then one SUMMARY: line."""

CHECK_SAMPLE_JS = r"""// Validates the form input before any agent runs.
const form = $('When Code Request Is Submitted').first().json;
const settings = $('Set Agent Settings').first().json;
let items;
let problem = '';
try {
  const parsed = JSON.parse(form.sampleItems);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (list.length === 0) problem = 'Add at least one sample item.';
  else if (list.length > 20) problem = 'Use 20 sample items or fewer.';
  else if (!list.every((x) => x && typeof x === 'object' && !Array.isArray(x)))
    problem = 'Each sample item must be a JSON object, for example {"name": "Ada"}.';
  // Accept both plain objects and n8n items ({ json: {...} }).
  items = list.map((x) => (x.json && typeof x.json === 'object' ? { json: x.json } : { json: x }));
} catch (e) {
  problem = 'Sample items are not valid JSON: ' + e.message;
}
const request = String(form.request || '').trim();
if (!problem && request.length < 10) problem = 'Describe what the code should do in a sentence or more.';
return [{
  json: {
    valid: problem === '',
    problem,
    request,
    mode: form.mode,
    samples: problem ? [] : items,
    ...settings,
  },
}];"""

EXTRACT_CODE_JS = r"""// Pulls the code out of the coder's reply and records whether it ran code.
const reply = $json.response || '';
const block = reply.match(/```(?:javascript|js)?\s*\n([\s\S]*?)```/);
const summary = (reply.match(/SUMMARY:\s*(.+)/) || [])[1] || '';
const ranCode = ($json.toolUses || []).some((t) => t.name === 'code_interpreter');
const input = $('Check Sample Input').first().json;
return [{
  json: {
    ...input,
    code: block ? block[1].trim() : '',
    summary: summary.trim(),
    coderRanCode: ranCode,
    coderError: $json.error ? String($json.error.message || $json.error) : '',
  },
}];"""

CHECK_REPORT_JS = r"""// Decides "ready" only from things n8n can check itself.
const coder = $('__EXTRACT__').first().json;
const tester = $json;
let report = null;
const raw = tester.response || '';
const jsonText = (raw.match(/\{[\s\S]*\}/) || [])[0];
try { report = jsonText ? JSON.parse(jsonText) : null; } catch (e) { report = null; }

const code = coder.code;
const issues = [];
// Surface agent failures (for example expired AWS credentials) first.
if (coder.coderError) issues.push('The coder agent failed: ' + coder.coderError);
if (tester.error) issues.push('The tester agent failed: ' + String(tester.error.message || tester.error));
if (!code) issues.push('The coder did not return a code block.');
if (!coder.coderRanCode) issues.push('The coder did not run its code in the sandbox.');
// The tester must have executed this code, not just reasoned about it: its
// sandbox calls must contain most of the code's distinctive identifiers.
// Ignore comments and string literals: a tester may strip comments when it runs the code.
const bare = code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, ' ');
const common = ['return', 'function', 'typeof', 'length', 'string', 'number', 'undefined', 'results', '$input', 'object'];
const words = [...new Set((bare.match(/[A-Za-z_$][A-Za-z0-9_$]{5,}/g) || []))].filter((w) => !common.includes(w)).slice(0, 8);
const testerInput = (tester.toolUses || []).filter((t) => t.name === 'code_interpreter').map((t) => JSON.stringify(t.input || {})).join(' ');
const testerRanThisCode = words.length > 0 && words.filter((w) => testerInput.includes(w)).length >= Math.ceil(words.length * 0.75);
if (!testerRanThisCode) issues.push('The tester did not run this code in the sandbox.');
// Cloud Code nodes cannot load modules or reach the network.
for (const [re, why] of [
  [/\brequire\s*\(/, 'uses require'],
  [/^\s*import\s/m, 'uses import'],
  [/\bfetch\s*\(/, 'calls fetch'],
  [/\bprocess\./, 'uses process'],
  [/\bDeno\./, 'uses Deno'],
]) if (re.test(code)) issues.push('The code ' + why + ', which an n8n Code node does not allow.');
if (!report) issues.push('The tester did not return a readable report.');
const cases = Array.isArray(report?.cases) ? report.cases : [];
if (report && cases.length < 7) issues.push('The tester ran fewer than 7 cases.');
const failed = cases.filter((c) => !c.passed);
const ready = issues.length === 0 && report?.verdict === 'pass' && failed.length === 0;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rows = cases.map((c) => `<tr><td>${c.passed ? '✅' : '❌'}</td><td>${esc(c.name)}</td><td>${esc(c.problem)}</td></tr>`).join('');
const html = `<h2>${ready ? '✅ Tested and ready to paste' : '⚠️ Not ready: review before use'}</h2>
<p>__ROUNDNOTE__</p>
<p><b>Request:</b> ${esc(coder.request)}<br><b>Mode:</b> ${esc(coder.mode)}<br><b>What it does:</b> ${esc(coder.summary)}</p>
${issues.length ? `<p><b>Checks that failed:</b><br>${issues.map(esc).join('<br>')}</p>` : ''}
<p>Paste this into a Code node set to <b>${esc(coder.mode)}</b>, language JavaScript:</p>
<pre style="white-space:pre-wrap;text-align:left;background:#f4f4f4;padding:12px">${esc(code)}</pre>
<h3>Tests run in the sandbox (${cases.length})</h3>
<table style="text-align:left">${rows}</table>`;
const canFix = !ready && failed.length > 0 && !coder.coderError && !tester.error && !!code;
return [{ json: { ready, canFix, issues, verdict: report?.verdict ?? 'none', testsRun: cases.length, failedCases: failed, code, html, ...input0() } }];
function input0() { const i = $('Check Sample Input').first().json; return { request: i.request, mode: i.mode, samples: i.samples, agentName: i.agentName, modelId: i.modelId }; }"""

def agent(id_, name, pos, prompt, system, session_expr):
    return {
        'id': id_, 'name': name, 'type': '@aws/n8n-nodes-agentcore.agentCoreHarness', 'typeVersion': 3, 'position': pos,
        'onError': 'continueRegularOutput',
        'parameters': {
            'agentName': '={{ $json.agentName }}',
            'modelId': '={{ $json.modelId }}',
            'systemPrompt': system,
            'prompt': prompt,
            'sessionId': session_expr,
            'addTools': True,
            'tools': {'tool': [{'type': 'agentcore_code_interpreter', 'name': 'code_interpreter'}]},
            'additionalOptions': {'allowedBuiltInTools': [], 'maxIterations': 30, 'timeoutSeconds': 600},
            'provisioningOptions': {'memoryMode': 'disabled'},
        },
        'credentials': CRED,
    }

def code_node(id_, name, pos, js):
    return {'id': id_, 'name': name, 'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': pos, 'parameters': {'jsCode': js}}

def if_node(id_, name, pos, expr):
    return {'id': id_, 'name': name, 'type': 'n8n-nodes-base.if', 'typeVersion': 2.2, 'position': pos,
            'parameters': {'conditions': {'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict', 'version': 2},
                                          'conditions': [{'id': id_ + '-c', 'leftValue': expr, 'rightValue': '', 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}}],
                                          'combinator': 'and'}, 'options': {}}}

def show(id_, name, pos, text):
    return {'id': id_, 'name': name, 'type': 'n8n-nodes-base.form', 'typeVersion': 2.5, 'position': pos,
            'parameters': {'operation': 'completion', 'respondWith': 'showText', 'responseText': text}}

TEST_PROMPT_EXPR = '=Code node mode: {{ $json.mode }}\n\nWhat the code is meant to do: {{ $json.request }}\n\nSample items:\n{{ JSON.stringify($json.samples, null, 2) }}\n\nCode to test:\n```javascript\n{{ $json.code }}\n```'
report1 = CHECK_REPORT_JS.replace('__EXTRACT__', 'Extract Code').replace('__ROUNDNOTE__', 'Checked in one round.')
report2 = CHECK_REPORT_JS.replace('__EXTRACT__', 'Extract Fixed Code').replace('__ROUNDNOTE__', 'The first version failed some tests. This is the fixed version, re-tested by a fresh tester.')
extract2 = EXTRACT_CODE_JS

nodes = [
    {'id': 'sticky-overview', 'name': 'Sticky Note', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [-80, -360],
     'parameters': {'width': 760, 'height': 800, 'content': ''}},
    {'id': 'form', 'name': 'When Code Request Is Submitted', 'type': 'n8n-nodes-base.formTrigger', 'typeVersion': 2.6, 'position': [520, 60],
     'webhookId': '6d0f6c1e-3b3a-4c55-9a41-6f1c2c4e7b10',
     'parameters': {
         'formTitle': 'Build a tested Code node',
         'formDescription': 'Describe a data transformation and paste a few sample items. Two AgentCore agents write the JavaScript, run it in an isolated sandbox, and try to break it before you paste it into a Code node.',
         'formFields': {'values': [
             {'fieldLabel': 'What should the code do?', 'fieldName': 'request', 'fieldType': 'textarea', 'requiredField': True,
              'placeholder': 'Trim and uppercase the sku, turn price and qty into numbers, add total = price * qty rounded to 2 decimals, and mark items with a missing or invalid price as invalid.'},
             {'fieldLabel': 'Sample input items (JSON array)', 'fieldName': 'sampleItems', 'fieldType': 'textarea', 'requiredField': True,
              'placeholder': '[{"sku": " ab-12 ", "price": "19.90", "qty": "3"}, {"sku": "cd-7", "price": "", "qty": "1"}]'},
             {'fieldLabel': 'Code node mode', 'fieldName': 'mode', 'fieldType': 'dropdown', 'requiredField': True,
              'fieldOptions': {'values': [{'option': 'Run Once for All Items'}, {'option': 'Run Once for Each Item'}]}},
         ]},
         'responseMode': 'lastNode',
         'options': {'path': 'build-tested-code-node'},
     }},
    {'id': 'settings', 'name': 'Set Agent Settings', 'type': 'n8n-nodes-base.set', 'typeVersion': 3.4, 'position': [740, 60],
     'parameters': {'assignments': {'assignments': [
         {'id': 'a1', 'name': 'agentName', 'value': 'code_node_builder', 'type': 'string'},
         {'id': 'a2', 'name': 'modelId', 'value': 'global.anthropic.claude-sonnet-5', 'type': 'string'},
     ]}, 'options': {}}},
    code_node('check', 'Check Sample Input', [960, 60], CHECK_SAMPLE_JS),
    if_node('ifvalid', 'Is Input Valid?', [1180, 60], '={{ $json.valid }}'),
    show('bad', 'Show Input Problem', [1440, 240], '=<h2>Please fix the input</h2><p>{{ $json.problem }}</p><p>Go back and submit the form again.</p>'),
    agent('coder', 'Write And Run The Code', [1440, -40],
          '=Request: {{ $json.request }}\n\nCode node mode: {{ $json.mode }}\n\nSample items:\n{{ JSON.stringify($json.samples, null, 2) }}',
          CODER_PROMPT, "={{ 'coder-' + $execution.id }}"),
    code_node('extract', 'Extract Code', [1660, -40], EXTRACT_CODE_JS),
    agent('tester', 'Try To Break The Code', [1880, -40], TEST_PROMPT_EXPR, TESTER_PROMPT, "={{ 'tester-' + $execution.id }}"),
    code_node('report', 'Check Test Report', [2100, -40], report1),
    if_node('iffix', 'Needs A Fix?', [2320, -40], '={{ $json.canFix }}'),
    show('done', 'Show Tested Code', [2580, -140], '={{ $json.html }}'),
    agent('fixer', 'Fix The Failing Cases', [2580, 220], FIX_PROMPT, CODER_PROMPT, "={{ 'coder-' + $execution.id }}"),
    code_node('extract2', 'Extract Fixed Code', [2800, 220], extract2),
    agent('retester', 'Retest The Fixed Code', [3020, 220], TEST_PROMPT_EXPR, TESTER_PROMPT, "={{ 'retester-' + $execution.id }}"),
    code_node('report2', 'Check Final Report', [3240, 220], report2),
    show('done2', 'Show Fixed Code', [3460, 220], '={{ $json.html }}'),
    {'id': 'sticky-input', 'name': 'Sticky Note1', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [480, -200],
     'parameters': {'color': 7, 'width': 840, 'height': 600, 'content': ''}},
    {'id': 'sticky-agents', 'name': 'Sticky Note2', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [1380, -200],
     'parameters': {'color': 7, 'width': 1060, 'height': 360, 'content': ''}},
    {'id': 'sticky-fix', 'name': 'Sticky Note3', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [2520, 20],
     'parameters': {'color': 7, 'width': 1080, 'height': 360, 'content': ''}},
]

OVERVIEW = """## Build a tested n8n Code node from plain English with Amazon Bedrock AgentCore

Describe the transformation you need and paste a few sample items. You get JavaScript that has already run, plus the results of tests written by a second agent, ready to paste into a Code node.

### How it works
The form collects your request, sample items and the Code node mode, and invalid JSON is sent back before any agent runs. One agent writes the code and executes it in an isolated Amazon Bedrock AgentCore Code Interpreter sandbox. A second agent, which did not write it, runs at least seven cases (empty, null, blank, missing and wrong-typed fields) in its own sandbox session and checks each output against your request. If a case fails, the first agent fixes the code once and a fresh tester checks it again. n8n then marks the code ready only if every case passed, both agents really executed it, and it avoids things a Code node blocks such as require, import and fetch.

### Setup steps
- Install the verified community node @aws/n8n-nodes-agentcore, version 0.5.1 or later.
- Create an Amazon Bedrock AgentCore API credential with AWS keys, a Region and an execution role ARN (see the node README for the IAM policy), and select it on both agent nodes.
- Open the form URL and submit a request.

### Customization
Change the model in Configure Agent Settings, or add your own checks to the tester's system prompt.

The sandbox runs JavaScript on Deno, which is close to but not identical to the Node.js runtime n8n uses. The first run takes a few minutes while AgentCore creates the agent; later runs take one to three minutes. Tested with n8n 2.35.5 and node 0.5.1."""

INPUT_NOTE = """## Collect and check the request
The form takes the request, sample items as a JSON array, and the Code node mode. Invalid input goes straight back to the person with the reason, so no agent time is spent on it."""

AGENT_NOTE = """## Write, test and verify code
Both agents share one AgentCore harness but use separate sessions and only the Code Interpreter tool (no shell or file tools). n8n itself checks the report: the tester must have executed this exact code."""

for n in nodes:
    if n['id'] != 'sticky-overview':
        n['position'] = [n['position'][0] + 360, n['position'][1]]
    if n['id'] == 'sticky-overview': n['parameters']['content'] = OVERVIEW
    if n['id'] == 'sticky-input': n['parameters']['content'] = INPUT_NOTE
    if n['id'] == 'sticky-agents': n['parameters']['content'] = AGENT_NOTE

FIX_NOTE = """## Fix once and retest
If any case failed, the coder gets the failures in its own session and fixes the code once. A fresh tester session then checks the fixed version."""

for n in nodes:
    if n['id'] == 'sticky-fix': n['parameters']['content'] = FIX_NOTE

def link(*names):
    return {'main': [[{'node': x, 'type': 'main', 'index': 0}] for x in names]}

connections = {
    'When Code Request Is Submitted': link('Set Agent Settings'),
    'Set Agent Settings': link('Check Sample Input'),
    'Check Sample Input': link('Is Input Valid?'),
    'Is Input Valid?': link('Write And Run The Code', 'Show Input Problem'),
    'Write And Run The Code': link('Extract Code'),
    'Extract Code': link('Try To Break The Code'),
    'Try To Break The Code': link('Check Test Report'),
    'Check Test Report': link('Needs A Fix?'),
    'Needs A Fix?': link('Fix The Failing Cases', 'Show Tested Code'),
    'Fix The Failing Cases': link('Extract Fixed Code'),
    'Extract Fixed Code': link('Retest The Fixed Code'),
    'Retest The Fixed Code': link('Check Final Report'),
    'Check Final Report': link('Show Fixed Code'),
}

# Layout and names from n8n's Creator hub review suggestion (2026-12-16).
RENAME = {
    'When Code Request Is Submitted': 'On Code Request Submission',
    'Set Agent Settings': 'Configure Agent Settings',
    'Check Sample Input': 'Validate Form Input',
    'Is Input Valid?': 'Confirm Input Validity',
    'Show Input Problem': 'Display Input Error',
    'Write And Run The Code': 'Write And Run Code With AgentCore',
    'Extract Code': 'Extract Executed Code',
    'Try To Break The Code': 'Test Code for Failures',
    'Check Test Report': 'Evaluate Test Report',
    'Needs A Fix?': 'Assess if Fix Needed',
    'Show Tested Code': 'Display Validated Code',
    'Fix The Failing Cases': 'Resolve Code Failures',
    'Extract Fixed Code': 'Extract Resolved Code',
    'Retest The Fixed Code': 'Validate Fixed Code',
    'Check Final Report': 'Review Final Code Test',
    'Show Fixed Code': 'Show Finalized Code',
}
POS = {'form': [880, 60], 'settings': [1100, 60], 'check': [1320, 60], 'ifvalid': [1540, 60], 'bad': [1800, 300],
       'coder': [1808, -112], 'extract': [2016, -112], 'tester': [2272, -32], 'report': [2496, -32], 'iffix': [2720, -32],
       'done': [2940, -140], 'fixer': [2940, 220], 'extract2': [3160, 220], 'retester': [3408, 224], 'report2': [3632, 224], 'done2': [3856, 224]}
SECTIONS = [  # (node ids covered, width, text)
    (['form', 'settings'], 416, "## Receive code request\n\nCaptures the user's plain-English Code node request from a form and adds the Amazon Bedrock AgentCore settings needed by downstream nodes."),
    (['check', 'ifvalid'], 416, "## Validate submitted input\n\nChecks the submitted sample input and routes the workflow based on whether the request is usable before any agent work begins."),
    (['bad'], 240, "## Show input problem\n\nDisplays a response when the submitted request or sample input fails validation."),
    (['coder', 'extract'], 416, "## Generate initial code\n\nUses the coder agent to write and run the first version of the Code node, then extracts the code from the agent response."),
    (['tester', 'report', 'iffix'], 640, "## Test generated code\n\nRuns the generated code through a tester agent, evaluates the test report with deterministic n8n checks, and decides whether a fix is required."),
    (['done'], 240, "## Show tested code\n\nDisplays the successfully tested code when the first generated version is considered ready."),
    (['fixer', 'extract2'], 416, "## Fix failing cases\n\nSends failing cases to a fixer agent and extracts the corrected code from its response."),
    (['retester', 'report2', 'done2'], 640, "## Retest fixed code\n\nRetests the corrected code, checks the final report, and shows the fixed result to the user."),
]
blob = json.dumps(nodes)
for a, b in RENAME.items():
    blob = blob.replace(json.dumps(a)[1:-1], json.dumps(b)[1:-1]) if False else blob.replace("'" + a + "'", "'" + b + "'").replace('"name": "' + a + '"', '"name": "' + b + '"')
nodes = json.loads(blob)
nodes = [n for n in nodes if not (n['type'] == 'n8n-nodes-base.stickyNote' and n['id'] != 'sticky-overview')]
for n in nodes:
    if n['id'] in POS: n['position'] = POS[n['id']]
    if n['id'] == 'sticky-overview':
        n['position'] = [272, -400]; n['parameters']['width'] = 480; n['parameters']['height'] = 1408
for k, (ids, w, text) in enumerate(SECTIONS, start=1):
    ys = [POS[i][1] for i in ids]; xs = [POS[i][0] for i in ids]
    head = 240 if w <= 240 else 180   # narrow stickies wrap to more lines
    top = min(ys) - head
    nodes.append({'id': f'sticky-s{k}', 'name': f'Sticky Note{k}', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1,
                  'position': [min(xs) - 48, top],
                  'parameters': {'color': 7, 'width': w, 'height': max(ys) + 96 + 48 - top, 'content': text}})
connections = {RENAME.get(src, src): {'main': [[{**t, 'node': RENAME.get(t['node'], t['node'])} for t in out] for out in c['main']]}
               for src, c in connections.items()}

wf = {
    'name': 'Build a tested n8n Code node from plain English with Amazon Bedrock AgentCore',
    'nodes': nodes, 'connections': connections, 'pinData': {},
    'settings': {'executionOrder': 'v1'},
    'meta': {'instanceId': '0000000000000000000000000000000000000000000000000000000000000000', 'templateCredsSetupCompleted': False},
    'tags': [],
}
OUT.write_text(json.dumps(wf, indent=2, ensure_ascii=False) + '\n')
print('wrote', OUT)
