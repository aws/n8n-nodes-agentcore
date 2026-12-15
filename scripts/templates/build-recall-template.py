#!/usr/bin/env python3
"""Generates examples/templates/check-your-products-for-safety-recalls.json.

Run: python3 scripts/templates/build-recall-template.py
"""
import json
import pathlib

OUT = pathlib.Path(__file__).resolve().parents[2] / 'examples/templates/check-your-products-for-safety-recalls.json'
CRED = {'agentCoreApi': {'id': 'REPLACE_WITH_YOUR_CREDENTIAL_ID', 'name': 'Amazon Bedrock AgentCore API'}}
WORKFLOW_NAME = 'Check your products for US safety recalls with Amazon Bedrock AgentCore web search'

SYSTEM_PROMPT = """You check whether a product has been recalled in the United States.

1. Use the web search tool to look for recalls of the product on official US agency sites: cpsc.gov, fda.gov, nhtsa.gov and fsis.usda.gov. Try the product name, the brand, and the model number if one is given.
2. For every likely match, open the official recall notice in the browser and confirm it is about this product (same brand and product, and the same model when a model is given).
3. Ignore news articles, retailers and blogs. Only report recalls that you read on an official agency page.

Reply with only a JSON array and nothing else. Each element:
{"recallDate":"YYYY-MM-DD","agency":"CPSC|FDA|NHTSA|FSIS","title":"...","hazard":"...","remedy":"...","url":"https://..."}
Return [] if you find no confirmed recall. Never guess a date, hazard or URL."""

PREPARE_JS = r"""// Checks the settings and turns the product list into one item per product.
const form = $('When Product List Submitted').first().json;
const s = $('Set Recall Search Parameters').first().json;
const models = {
  'Claude Sonnet 5 (recommended)': 'global.anthropic.claude-sonnet-5',
  'Claude Haiku 5.5 (faster, lower cost)': 'global.anthropic.claude-haiku-5-5',
};
const products = String(form.products || '')
  .split('\n').map((p) => p.trim()).filter(Boolean);
let problem = '';
if (!/^arn:aws[a-z-]*:bedrock-agentcore:[a-z0-9-]+:\d{12}:gateway\/.+/.test(s.webSearchGatewayArn || ''))
  problem = 'Set webSearchGatewayArn in Set Recall Search Parameters to your web search gateway ARN (see the setup steps).';
else if (products.length === 0) problem = 'Enter at least one product, one per line.';
else if (products.length > s.maxProducts) problem = `Enter ${s.maxProducts} products or fewer per run.`;
const modelId = models[form.model] || models['Claude Sonnet 5 (recommended)'];
if (problem) return [{ json: { valid: false, problem } }];
return products.map((product) => ({ json: { valid: true, product, modelId, ...s } }));"""

REPORT_JS = r"""// Keeps only recalls an official agency page backs, and builds the report.
const settings = $('Set Recall Search Parameters').first().json;
const official = settings.officialDomains.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
const products = $('Prepare Product List for Check').all().map((i) => i.json.product);
const cutoff = new Date();
cutoff.setMonth(cutoff.getMonth() - settings.lookbackMonths);

// The Code node sandbox has no URL global, so read the host with a regex.
const isOfficial = (url) => {
  const m = /^https:\/\/([^/?#:]+)/i.exec(String(url || ''));
  if (!m) return false;
  const host = m[1].toLowerCase();
  return official.some((d) => host === d || host.endsWith('.' + d));
};
const parse = (text) => {
  // Models sometimes wrap JSON in reasoning, prose or code fences: take the last
  // span from a "[" to the final "]" that parses as a JSON array.
  const t = String(text || '');
  const end = t.lastIndexOf(']');
  for (let i = t.lastIndexOf('[', end); i >= 0; i = t.lastIndexOf('[', i - 1)) {
    try { const v = JSON.parse(t.slice(i, end + 1)); if (Array.isArray(v)) return v; } catch (e) { /* keep looking */ }
    if (i === 0) break;
  }
  return null;
};

const results = $input.all().map((item, idx) => {
  const product = products[idx];
  if (item.json.error) return { product, status: 'error', note: 'The agent call failed: ' + (item.json.error.message || item.json.error), recalls: [], dropped: 0 };
  const list = parse(item.json.response);
  if (!Array.isArray(list)) return { product, status: 'error', note: 'The agent did not return a JSON list.', recalls: [], dropped: 0 };
  const kept = [];
  let dropped = 0;
  for (const r of list) {
    const date = new Date(r?.recallDate);
    const ok = r && isOfficial(r.url) && !isNaN(date) && r.title && r.hazard;
    if (!ok) { dropped++; continue; }
    if (date < cutoff) continue;
    kept.push(r);
  }
  return { product, status: kept.length ? 'recalled' : 'clear', note: '', recalls: kept, dropped };
});

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const icon = { recalled: '⚠️ Recall found', clear: '✅ No recall found', error: '❓ Check manually' };
const sections = results.map((r) => `<h3>${esc(r.product)}: ${icon[r.status]}</h3>` +
  (r.note ? `<p>${esc(r.note)}</p>` : '') +
  r.recalls.map((x) => `<p><b>${esc(x.recallDate)} (${esc(x.agency)})</b> ${esc(x.title)}<br>Hazard: ${esc(x.hazard)}<br>Remedy: ${esc(x.remedy)}<br>Source: <a href="${esc(x.url)}">${esc(x.url)}</a></p>`).join('') +
  (r.dropped ? `<p><i>${r.dropped} result(s) dropped because they were not on an official agency site or lacked a date.</i></p>` : '')).join('');
const html = `<h2>Recall check (last ${settings.lookbackMonths} months)</h2>${sections}
<p style="font-size:12px">Sources are official agency pages found with AgentCore web search. "No recall found" means none was confirmed, not a guarantee.</p>`;
return [{ json: { results, html } }];"""

nodes = [
    {'id': 'sticky-overview', 'name': 'Sticky Note', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [272, -176],
     'parameters': {'width': 480, 'height': 1328, 'content': ''}},
    {'id': 'form', 'name': 'When Product List Submitted', 'type': 'n8n-nodes-base.formTrigger', 'typeVersion': 2.6, 'position': [880, 60],
     'webhookId': '2b7d0e64-8f2a-4b0e-9c1d-3a5f7e9b1c22',
     'parameters': {
         'formTitle': 'Check products for US safety recalls',
         'formDescription': 'Enter the products you sell or use, one per line. An AgentCore agent searches official US agency sites and reads each recall notice.',
         'formFields': {'values': [
             {'fieldLabel': 'Products (one per line: brand, product, model)', 'fieldName': 'products', 'fieldType': 'textarea', 'requiredField': True,
              'placeholder': 'DREO space heater DR-HSH015\nGraco high chair'},
             {'fieldLabel': 'Model', 'fieldName': 'model', 'fieldType': 'dropdown', 'requiredField': True,
              'fieldOptions': {'values': [{'option': 'Claude Sonnet 5 (recommended)'}, {'option': 'Claude Haiku 5.5 (faster, lower cost)'}]}},
         ]},
         'responseMode': 'lastNode',
         'options': {'path': 'check-product-recalls'},
     }},
    {'id': 'settings', 'name': 'Set Recall Search Parameters', 'type': 'n8n-nodes-base.set', 'typeVersion': 3.4, 'position': [1100, 60],
     'parameters': {'assignments': {'assignments': [
         {'id': 'b1', 'name': 'webSearchGatewayArn', 'value': 'REPLACE_WITH_YOUR_WEB_SEARCH_GATEWAY_ARN', 'type': 'string'},
         {'id': 'b2', 'name': 'agentName', 'value': 'recall_checker', 'type': 'string'},
         {'id': 'b3', 'name': 'officialDomains', 'value': 'cpsc.gov,fda.gov,nhtsa.gov,fsis.usda.gov', 'type': 'string'},
         {'id': 'b4', 'name': 'lookbackMonths', 'value': 24, 'type': 'number'},
         {'id': 'b5', 'name': 'maxProducts', 'value': 5, 'type': 'number'},
     ]}, 'options': {}}},
    {'id': 'prepare', 'name': 'Prepare Product List for Check', 'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': [1320, 60],
     'parameters': {'jsCode': PREPARE_JS}},
    {'id': 'ifvalid', 'name': 'Check Setup Validity', 'type': 'n8n-nodes-base.if', 'typeVersion': 2.2, 'position': [1540, 60],
     'parameters': {'conditions': {'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'strict', 'version': 2},
                                   'conditions': [{'id': 'c1', 'leftValue': '={{ $json.valid }}', 'rightValue': '', 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}}],
                                   'combinator': 'and'}, 'options': {}}},
    {'id': 'agent', 'name': 'Execute Recall Notice Search', 'type': '@aws/n8n-nodes-agentcore.agentCoreHarness', 'typeVersion': 3, 'position': [1800, -40],
     'onError': 'continueRegularOutput',
     'parameters': {
         'agentName': '={{ $json.agentName }}',
         'modelId': '={{ $json.modelId }}',
         'systemPrompt': SYSTEM_PROMPT,
         'prompt': '=Product: {{ $json.product }}',
         'sessionId': "={{ 'recall-' + $execution.id + '-' + $itemIndex }}",
         'addTools': True,
         'tools': {'tool': [
             {'type': 'agentcore_gateway', 'name': 'web_search', 'gatewayArn': '={{ $json.webSearchGatewayArn }}', 'outboundAuth': 'awsIam'},
             {'type': 'agentcore_browser', 'name': 'browser'},
         ]},
         'additionalOptions': {'allowedBuiltInTools': [], 'maxIterations': 30, 'timeoutSeconds': 600},
         'provisioningOptions': {'memoryMode': 'disabled'},
     },
     'credentials': CRED},
    {'id': 'report', 'name': 'Filter and Build Recall Report', 'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': [2020, -40],
     'parameters': {'jsCode': REPORT_JS}},
    {'id': 'done', 'name': 'Display Recall Report', 'type': 'n8n-nodes-base.form', 'typeVersion': 2.5, 'position': [2240, -40],
     'parameters': {'operation': 'completion', 'respondWith': 'showText', 'responseText': '={{ $json.html }}'}},
    {'id': 'bad', 'name': 'Display Setup Issue', 'type': 'n8n-nodes-base.form', 'typeVersion': 2.5, 'position': [1808, 400],
     'parameters': {'operation': 'completion', 'respondWith': 'showText',
                    'responseText': '=<h2>Please fix the setup</h2><p>{{ $json.problem }}</p>'}},
    {'id': 'sticky-input', 'name': 'Sticky Note1', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [832, -80],
     'parameters': {'color': 7, 'width': 848, 'height': 304, 'content': ''}},
    {'id': 'sticky-agent', 'name': 'Sticky Note2', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [1760, -176],
     'parameters': {'color': 7, 'width': 640, 'height': 304, 'content': ''}},
    {'id': 'sticky-error', 'name': 'Sticky Note3', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1, 'position': [1760, 160],
     'parameters': {'color': 7, 'width': 240, 'height': 420, 'content': ''}},
]

OVERVIEW = f"""## {WORKFLOW_NAME}

Enter the products you sell or use and get a recall report built only from official US agency notices, with a source link for every recall.

### How it works
For each product, an Amazon Bedrock AgentCore agent searches with AgentCore web search, opens the likely recall notices in a real cloud browser, and confirms the brand and model before reporting anything. Web search queries are served entirely inside AWS and are not sent to a third-party search engine. n8n then keeps only recalls whose source is an official agency site (CPSC, FDA, NHTSA or FSIS) and that have a date and hazard, and shows how many results it dropped.

### Setup steps
- Install the verified community node @aws/n8n-nodes-agentcore, version 0.5.1 or later, and create an Amazon Bedrock AgentCore API credential (AWS keys, Region, execution role ARN).
- Create a web search gateway: deploy agentcore-web-search-gateway.yaml from the node's GitHub repository (examples/templates) with CloudFormation, entering your execution role name. Copy the GatewayArn output.
- Paste it into webSearchGatewayArn in Set Recall Search Parameters.
- Open the form URL, enter up to five products and pick a model.

### Customization
Add agencies to officialDomains and to the agent's system prompt, change lookbackMonths, or send the report to Slack or email instead of the form page.

Each product takes about one minute. The first run also creates the agent, which adds a few minutes. AgentCore web search includes free monthly queries; see AgentCore pricing. Tested with n8n 2.35.5 and node 0.5.1."""

INPUT_NOTE = """## Collect and validate input

Receives the product list, applies search configuration, converts the list into per-product checks, and branches based on whether the setup is valid."""

AGENT_NOTE = """## Search and report recalls

Runs the official recall search through Amazon Bedrock AgentCore, filters results to agency-backed recalls, and displays the final recall report."""

ERROR_NOTE = """## Show setup error

Displays a setup problem message when required configuration is missing or invalid."""

for n in nodes:
    if n['id'] == 'sticky-overview': n['parameters']['content'] = OVERVIEW
    if n['id'] == 'sticky-input': n['parameters']['content'] = INPUT_NOTE
    if n['id'] == 'sticky-agent': n['parameters']['content'] = AGENT_NOTE
    if n['id'] == 'sticky-error': n['parameters']['content'] = ERROR_NOTE

connections = {
    'When Product List Submitted': {'main': [[{'node': 'Set Recall Search Parameters', 'type': 'main', 'index': 0}]]},
    'Set Recall Search Parameters': {'main': [[{'node': 'Prepare Product List for Check', 'type': 'main', 'index': 0}]]},
    'Prepare Product List for Check': {'main': [[{'node': 'Check Setup Validity', 'type': 'main', 'index': 0}]]},
    'Check Setup Validity': {'main': [[{'node': 'Execute Recall Notice Search', 'type': 'main', 'index': 0}],
                                 [{'node': 'Display Setup Issue', 'type': 'main', 'index': 0}]]},
    'Execute Recall Notice Search': {'main': [[{'node': 'Filter and Build Recall Report', 'type': 'main', 'index': 0}]]},
    'Filter and Build Recall Report': {'main': [[{'node': 'Display Recall Report', 'type': 'main', 'index': 0}]]},
}

wf = {
    'name': WORKFLOW_NAME, 'nodes': nodes, 'connections': connections, 'pinData': {},
    'settings': {'executionOrder': 'v1'},
    'meta': {'instanceId': '0000000000000000000000000000000000000000000000000000000000000000', 'templateCredsSetupCompleted': False},
    'tags': [],
}
OUT.write_text(json.dumps(wf, indent=2, ensure_ascii=False) + '\n')
print('wrote', OUT)
