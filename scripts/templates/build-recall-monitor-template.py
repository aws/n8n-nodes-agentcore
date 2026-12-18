#!/usr/bin/env python3
"""Generates examples/templates/monitor-your-product-catalog-for-new-us-safety-recalls.json.

Run: python3 scripts/templates/build-recall-monitor-template.py
"""
import json
import pathlib

OUT = pathlib.Path(__file__).resolve().parents[2] / 'examples/templates/monitor-your-product-catalog-for-new-us-safety-recalls.json'
NAME = 'Monitor your product catalog for new US safety recalls with Amazon Bedrock AgentCore'
PRODUCTS_TABLE = 'Recall monitor products'
ALERTS_TABLE = 'Recall monitor alerts sent'
AGENTCORE_CRED = {'agentCoreApi': {'id': 'REPLACE_WITH_YOUR_AGENTCORE_CREDENTIAL_ID', 'name': 'Amazon Bedrock AgentCore API'}}
AWS_CRED = {'aws': {'id': 'REPLACE_WITH_YOUR_AWS_CREDENTIAL_ID', 'name': 'AWS account'}}
GMAIL_CRED = {'gmailOAuth2': {'id': 'REPLACE_WITH_YOUR_GMAIL_CREDENTIAL_ID', 'name': 'Gmail account'}}

AGENT_PROMPT = """You confirm whether official US recall notices are about a specific product.

You get a product and a short list of candidate pages from official agency sites (cpsc.gov, fda.gov, nhtsa.gov, fsis.usda.gov). Open each candidate in the browser and read it. A page counts only if it is a recall notice for the same brand and product, and the same model when a model is given. Ignore pages about other products, general category pages and search pages.

Reply with only a JSON array and nothing else. Each element:
{"recallDate":"YYYY-MM-DD","agency":"CPSC|FDA|NHTSA|FSIS","title":"...","hazard":"...","remedy":"...","url":"https://..."}
Use the page's own URL. Return [] if no candidate is a recall notice for this product. Never guess a date, hazard or URL."""

BUILD_REQUESTS_JS = r"""// Checks the settings and builds one web search request per product.
const s = $('Set Monitor Settings').first().json;
const products = $('Load Products To Monitor').all()
  .map((i) => String(i.json.product || '').trim())
  .filter(Boolean);
const official = s.officialDomains.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
let problem = '';
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.alertEmail || '')) problem = 'Set alertEmail in Set Monitor Settings to the address that should get recall alerts.';
else if (products.length === 0) problem = `Add products to the "${s.productsTable}" data table (one product per row, column "product"), then run again.`;
else if (products.length > s.maxProducts) problem = `The products table has ${products.length} rows; the limit is ${s.maxProducts}. Raise maxProducts in Set Monitor Settings.`;
if (problem) return [{ json: { valid: false, problem } }];

const since = new Date();
since.setMonth(since.getMonth() - s.lookbackMonths);
return products.map((product) => ({
  json: {
    valid: true,
    product,
    searchUrl: `https://bedrock-agentcore.${s.awsRegion}.amazonaws.com/web-search/web-search.v1/invoke`,
    searchBody: {
      searchQuery: `${product} recall`.slice(0, 200),
      maxResults: 10,
      filters: {
        domainFilter: { include: official },
        publishedDateFilter: { publishedAfter: since.toISOString().slice(0, 19) + 'Z' },
      },
    },
  },
}));"""

PICK_CANDIDATES_JS = r"""// Keeps the search results that look like recall notices on an official site.
const s = $('Set Monitor Settings').first().json;
const official = s.officialDomains.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
const requests = $('Build Search Requests').all();
// The Code node sandbox has no URL global, so read the host with a regex.
const host = (url) => ((/^https:\/\/([^/?#:]+)/i.exec(String(url || '')) || [])[1] || '').toLowerCase();
const isOfficial = (url) => official.some((d) => host(url) === d || host(url).endsWith('.' + d));
const looksLikeNotice = (r) => /recall|alert|warning|withdraw/i.test(`${r.title} ${r.url}`) && !/search/i.test(r.title || '');

return $input.all().map((item, idx) => {
  const product = requests[idx].json.product;
  if (item.json.error) {
    return { json: { product, candidates: [], problem: 'Web search failed: ' + (item.json.error.message || item.json.error) } };
  }
  const candidates = (item.json.results || [])
    .filter((r) => isOfficial(r.url) && looksLikeNotice(r))
    .slice(0, 5)
    .map((r) => ({ title: r.title, url: r.url, publishedAt: r.publishedAt || '', snippet: String(r.text || '').slice(0, 300) }));
  return { json: { product, candidates, problem: '' } };
});"""

READ_AGENT_JS = r"""// Reads each agent answer and keeps recalls backed by an official page.
const s = $('Set Monitor Settings').first().json;
const official = s.officialDomains.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
const asked = $('Found Possible Recalls?').all(0);
const cutoff = new Date();
cutoff.setMonth(cutoff.getMonth() - s.lookbackMonths);
const host = (url) => ((/^https:\/\/([^/?#:]+)/i.exec(String(url || '')) || [])[1] || '').toLowerCase();
const isOfficial = (url) => official.some((d) => host(url) === d || host(url).endsWith('.' + d));
const parse = (text) => {
  // Models sometimes wrap JSON in prose or code fences: take the last span from
  // a "[" to the final "]" that parses as a JSON array.
  const t = String(text || '');
  const end = t.lastIndexOf(']');
  for (let i = t.lastIndexOf('[', end); i >= 0; i = t.lastIndexOf('[', i - 1)) {
    try { const v = JSON.parse(t.slice(i, end + 1)); if (Array.isArray(v)) return v; } catch (e) { /* keep looking */ }
    if (i === 0) break;
  }
  return null;
};
return $input.all().map((item, idx) => {
  const { product, candidates } = asked[idx].json;
  const links = ' Candidate pages: ' + candidates.slice(0, 3).map((c) => (c.url.length > 120 ? c.url.slice(0, 117) + '...' : c.url)).join(' , ');
  if (item.json.error) return { json: { product, recalls: [], problem: 'The agent call failed: ' + (item.json.error.message || item.json.error) + '.' + links } };
  const list = parse(item.json.response);
  if (!Array.isArray(list)) return { json: { product, recalls: [], problem: 'The agent could not read the candidate pages (for example a PDF).' + links } };
  // The search date filter checks when a page was published, so an old recall on a
  // recently updated page can still come back: check the recall's own date too.
  const recalls = list.filter((r) => r && isOfficial(r.url) && !isNaN(new Date(r.recallDate)) && new Date(r.recallDate) >= cutoff && r.title && r.hazard);
  return { json: { product, recalls, problem: '' } };
});"""

FIND_NEW_JS = r"""// Compares confirmed recalls with alerts already sent and builds one alert.
const s = $('Set Monitor Settings').first().json;
const sent = new Set($('Load Alerts Already Sent').all().map((i) => i.json.recallUrl).filter(Boolean));
const seenThisRun = new Set();
const newRecalls = [];
const problems = [];
let checked = 0;
for (const { json } of $input.all()) {
  checked++;
  if (json.problem) problems.push({ product: json.product, problem: json.problem });
  for (const r of json.recalls || []) {
    if (sent.has(r.url) || seenThisRun.has(r.url)) continue;
    seenThisRun.add(r.url);
    newRecalls.push({ ...r, product: json.product });
  }
}
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (newRecalls.length ? '<h2>New US safety recalls for your products</h2>' + newRecalls.map((r) =>
  `<p><b>${esc(r.product)}</b>: ${esc(r.title)}<br>${esc(r.recallDate)} (${esc(r.agency)})<br>Hazard: ${esc(r.hazard)}<br>Remedy: ${esc(r.remedy)}<br>Source: <a href="${esc(r.url)}">${esc(r.url)}</a></p>`).join('') : '') +
  (problems.length ? '<h3>Check these products manually</h3>' + problems.map((p) => `<p><b>${esc(p.product)}</b>: ${esc(p.problem)}</p>`).join('') : '') +
  `<p style="font-size:12px">${checked} product(s) checked against official agency sites with Amazon Bedrock AgentCore Web Search. Each recall was confirmed on its official notice page.</p>`;
const subject = newRecalls.length
  ? `${newRecalls.length} new US safety recall(s) for your products`
  : `Recall monitor: ${problems.length} product(s) could not be checked`;
// Plain-text version for Slack or other chat tools.
const text = [subject, ...newRecalls.map((r) => `- ${r.product}: ${r.title} (${r.recallDate}, ${r.agency}). Hazard: ${r.hazard} Remedy: ${r.remedy} Source: ${r.url}`),
  ...problems.map((p) => `- Check manually: ${p.product}: ${p.problem}`)].join('\n');
return [{ json: { shouldAlert: newRecalls.length + problems.length > 0, subject, html, text, newRecalls, problems, checked, alertEmail: s.alertEmail } }];"""

LIST_NEW_JS = r"""// One row per new recall, so each is alerted only once.
return $('Find New Recalls').first().json.newRecalls.map((r) => ({
  json: { recallUrl: r.url, product: r.product, recallDate: r.recallDate, title: r.title, agency: r.agency },
}));"""

def dt(id_, name, pos, params, **extra):
    n = {'id': id_, 'name': name, 'type': 'n8n-nodes-base.dataTable', 'typeVersion': 1.1, 'position': pos, 'parameters': params}
    n.update(extra)
    return n

def table(name):
    return {'__rl': True, 'mode': 'name', 'value': name}

def code(id_, name, pos, js):
    return {'id': id_, 'name': name, 'type': 'n8n-nodes-base.code', 'typeVersion': 2, 'position': pos, 'parameters': {'jsCode': js}}

def if_true(id_, name, pos, expr):
    return {'id': id_, 'name': name, 'type': 'n8n-nodes-base.if', 'typeVersion': 2.2, 'position': pos,
            'parameters': {'conditions': {'options': {'caseSensitive': True, 'leftValue': '', 'typeValidation': 'loose', 'version': 2},
                                          'conditions': [{'id': id_ + '-c', 'leftValue': expr, 'rightValue': '', 'operator': {'type': 'boolean', 'operation': 'true', 'singleValue': True}}],
                                          'combinator': 'and'}, 'options': {}}}

Y = 200
nodes = [
    {'id': 'trigger', 'name': 'Every Monday Morning', 'type': 'n8n-nodes-base.scheduleTrigger', 'typeVersion': 1.2, 'position': [720, Y],
     'parameters': {'rule': {'interval': [{'field': 'weeks', 'triggerAtDay': [1], 'triggerAtHour': 8}]}}},
    {'id': 'settings', 'name': 'Set Monitor Settings', 'type': 'n8n-nodes-base.set', 'typeVersion': 3.4, 'position': [940, Y],
     'parameters': {'assignments': {'assignments': [
         {'id': 's1', 'name': 'alertEmail', 'value': 'REPLACE_WITH_ALERT_EMAIL', 'type': 'string'},
         {'id': 's2', 'name': 'awsRegion', 'value': 'us-west-2', 'type': 'string'},
         {'id': 's3', 'name': 'officialDomains', 'value': 'cpsc.gov,fda.gov,nhtsa.gov,fsis.usda.gov', 'type': 'string'},
         {'id': 's4', 'name': 'lookbackMonths', 'value': 12, 'type': 'number'},
         {'id': 's5', 'name': 'maxProducts', 'value': 25, 'type': 'number'},
         {'id': 's6', 'name': 'agentName', 'value': 'recall_monitor', 'type': 'string'},
         {'id': 's7', 'name': 'modelId', 'value': 'global.anthropic.claude-sonnet-5', 'type': 'string'},
         {'id': 's8', 'name': 'productsTable', 'value': PRODUCTS_TABLE, 'type': 'string'},
     ]}, 'options': {}}},
    dt('mkproducts', 'Create Products Table If Missing', [1160, Y],
       {'resource': 'table', 'operation': 'create', 'tableName': PRODUCTS_TABLE,
        'columns': {'column': [{'name': 'product', 'type': 'string'}]}, 'options': {'createIfNotExists': True}}),
    dt('mkalerts', 'Create Alerts Table If Missing', [1380, Y],
       {'resource': 'table', 'operation': 'create', 'tableName': ALERTS_TABLE,
        'columns': {'column': [{'name': n, 'type': 'string'} for n in ['recallUrl', 'product', 'recallDate', 'title', 'agency']]},
        'options': {'createIfNotExists': True}}),
    dt('loadproducts', 'Load Products To Monitor', [1600, Y],
       {'resource': 'row', 'operation': 'get', 'dataTableId': table(PRODUCTS_TABLE), 'returnAll': True},
       executeOnce=True, alwaysOutputData=True),
    dt('loadsent', 'Load Alerts Already Sent', [1820, Y],
       {'resource': 'row', 'operation': 'get', 'dataTableId': table(ALERTS_TABLE), 'returnAll': True},
       executeOnce=True, alwaysOutputData=True),
    code('build', 'Build Search Requests', [2040, Y], BUILD_REQUESTS_JS),
    if_true('ifvalid', 'Is Setup Valid?', [2260, Y], '={{ $json.valid }}'),
    {'id': 'stop', 'name': 'Stop With Setup Problem', 'type': 'n8n-nodes-base.stopAndError', 'typeVersion': 1, 'position': [2500, Y + 260],
     'parameters': {'errorMessage': '={{ $json.problem }}'}},
    {'id': 'search', 'name': 'Search Official Recall Sites', 'type': 'n8n-nodes-base.httpRequest', 'typeVersion': 4.2, 'position': [2500, Y],
     'onError': 'continueRegularOutput', 'retryOnFail': True, 'maxTries': 3, 'waitBetweenTries': 2000,
     'parameters': {'method': 'POST', 'url': '={{ $json.searchUrl }}', 'authentication': 'predefinedCredentialType', 'nodeCredentialType': 'aws',
                    'sendHeaders': True, 'headerParameters': {'parameters': [{'name': 'Content-Type', 'value': 'application/json'}]},
                    'sendBody': True, 'specifyBody': 'json', 'jsonBody': '={{ JSON.stringify($json.searchBody) }}', 'options': {}},
     'credentials': AWS_CRED},
    code('pick', 'Pick Candidate Notices', [2720, Y], PICK_CANDIDATES_JS),
    if_true('ifcand', 'Found Possible Recalls?', [2940, Y], '={{ $json.candidates.length > 0 }}'),
    {'id': 'agent', 'name': 'Confirm Recalls In Browser', 'type': '@aws/n8n-nodes-agentcore.agentCoreHarness', 'typeVersion': 3, 'position': [3180, Y - 120],
     'onError': 'continueRegularOutput',
     'parameters': {
         'agentName': "={{ $('Set Monitor Settings').first().json.agentName }}",
         'modelId': "={{ $('Set Monitor Settings').first().json.modelId }}",
         'systemPrompt': AGENT_PROMPT,
         'prompt': '=Product: {{ $json.product }}\n\nCandidate pages:\n{{ $json.candidates.map((c, i) => (i + 1) + ". " + c.title + " " + c.url).join("\\n") }}',
         'sessionId': "={{ 'recall-' + $execution.id + '-' + $itemIndex }}",
         'addTools': True,
         'tools': {'tool': [{'type': 'agentcore_browser', 'name': 'browser'}]},
         'additionalOptions': {'allowedBuiltInTools': [], 'maxIterations': 25, 'timeoutSeconds': 600},
         'provisioningOptions': {'memoryMode': 'disabled'},
     },
     'credentials': AGENTCORE_CRED},
    code('read', 'Read Agent Answers', [3400, Y - 120], READ_AGENT_JS),
    {'id': 'merge', 'name': 'Combine All Products', 'type': 'n8n-nodes-base.merge', 'typeVersion': 3.2, 'position': [3620, Y], 'parameters': {}},
    code('findnew', 'Find New Recalls', [3840, Y], FIND_NEW_JS),
    if_true('ifreport', 'Anything To Report?', [4060, Y], '={{ $json.shouldAlert }}'),
    {'id': 'email', 'name': 'Email Recall Alert', 'type': 'n8n-nodes-base.gmail', 'typeVersion': 2.2, 'position': [4300, Y - 120],
     'webhookId': '9c1f3a52-4d7e-4b8a-a6f0-2e5d8b7c3a11',
     'parameters': {'sendTo': '={{ $json.alertEmail }}', 'subject': '={{ $json.subject }}', 'emailType': 'html', 'message': '={{ $json.html }}',
                    'options': {'appendAttribution': False}},
     'credentials': GMAIL_CRED},
    code('listnew', 'List New Recalls', [4520, Y - 120], LIST_NEW_JS),
    dt('remember', 'Remember Sent Alerts', [4740, Y - 120],
       {'resource': 'row', 'operation': 'insert', 'dataTableId': table(ALERTS_TABLE),
        'columns': {'mappingMode': 'autoMapInputData', 'value': {}, 'matchingColumns': [], 'schema': []}, 'options': {}}),
]

SECTIONS = [  # (node ids covered, title + text)
    (['trigger', 'settings', 'mkproducts', 'mkalerts', 'loadproducts', 'loadsent'],
     "## Prepare settings and tables\n\nRuns weekly, creates the two data tables on the first run, and loads your products and the recalls already reported."),
    (['build', 'ifvalid', 'search', 'pick', 'stop'],
     "## Search official agency sites\n\nAgentCore Web Search looks for each product on cpsc.gov, fda.gov, nhtsa.gov and fsis.usda.gov only. A missing email or empty product list stops the run with the reason."),
    (['ifcand', 'agent', 'read', 'merge'],
     "## Confirm in a real browser\n\nOnly products with candidate notices reach the agent, which opens each notice in AgentCore Browser and confirms the brand and model."),
    (['findnew', 'ifreport', 'email', 'listnew', 'remember'],
     "## Alert on new recalls only\n\nRecalls already reported are skipped. New ones, and products that could not be checked, go out in one email and are recorded."),
]

OVERVIEW = f"""## {NAME}

Every week, check the products you sell against official US recall notices and get one email that lists only recalls you have not been told about yet.

### How it works
Each product in a data table is searched with Amazon Bedrock AgentCore Web Search, restricted to cpsc.gov, fda.gov, nhtsa.gov and fsis.usda.gov and to the lookback window, so only official agency pages come back. Searches go to AWS's own web search service, signed with your AWS credentials, with no third-party search vendor or API key. Products with candidate notices go to an AgentCore agent that opens each notice in a real cloud browser and confirms the brand and model. n8n keeps recalls backed by an official page, skips any already reported, emails the new ones with their source links, and records them so you are not alerted twice.

### Setup steps
- Install the verified community node @aws/n8n-nodes-agentcore (0.5.1 or later) and create an Amazon Bedrock AgentCore API credential.
- Create an AWS credential whose IAM user or role can call bedrock-agentcore:InvokeWebSearch, and select it on Search Official Sites With AgentCore Web Search.
- Connect Gmail on Send Recall Alert Email and set alertEmail in Set Monitoring Parameters.
- Run the workflow once to create the data tables, add products to Recall monitor products (column product, for example DREO space heater DR-HSH015), then activate it.

### Customization
Change the schedule, lookbackMonths or officialDomains, or replace the Gmail node with Slack or Send Email.

AgentCore Web Search includes free monthly queries; see AgentCore pricing. Tested with n8n 2.35.5 and node 0.5.1."""

POS = {n['id']: n['position'] for n in nodes}
nodes.insert(0, {'id': 'sticky-overview', 'name': 'Sticky Note', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1,
                 'position': [140, -460], 'parameters': {'width': 480, 'height': 1240, 'content': OVERVIEW}})
for k, (ids, text) in enumerate(SECTIONS, start=1):
    xs = [POS[i][0] for i in ids]; ys = [POS[i][1] for i in ids]
    top = min(ys) - 200
    nodes.append({'id': f'sticky-s{k}', 'name': f'Sticky Note{k}', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1,
                  'position': [min(xs) - 60, top],
                  'parameters': {'color': 7, 'width': max(xs) - min(xs) + 220, 'height': max(ys) + 96 + 60 - top, 'content': text}})

def link(*targets):
    return {'main': [[{'node': t, 'type': 'main', 'index': 0}] if isinstance(t, str) else [{'node': t[0], 'type': 'main', 'index': t[1]}] for t in targets]}

connections = {
    'Every Monday Morning': link('Set Monitor Settings'),
    'Set Monitor Settings': link('Create Products Table If Missing'),
    'Create Products Table If Missing': link('Create Alerts Table If Missing'),
    'Create Alerts Table If Missing': link('Load Products To Monitor'),
    'Load Products To Monitor': link('Load Alerts Already Sent'),
    'Load Alerts Already Sent': link('Build Search Requests'),
    'Build Search Requests': link('Is Setup Valid?'),
    'Is Setup Valid?': link('Search Official Recall Sites', 'Stop With Setup Problem'),
    'Search Official Recall Sites': link('Pick Candidate Notices'),
    'Pick Candidate Notices': link('Found Possible Recalls?'),
    'Found Possible Recalls?': link('Confirm Recalls In Browser', ('Combine All Products', 1)),
    'Confirm Recalls In Browser': link('Read Agent Answers'),
    'Read Agent Answers': link('Combine All Products'),
    'Combine All Products': link('Find New Recalls'),
    'Find New Recalls': link('Anything To Report?'),
    'Anything To Report?': link('Email Recall Alert'),
    'Email Recall Alert': link('List New Recalls'),
    'List New Recalls': link('Remember Sent Alerts'),
}

# Names, positions and section notes from n8n's Creator hub suggestion (2026-12-18),
# with "Post to Recall API" renamed to say what it calls.
RENAME = {
    'Every Monday Morning': 'Every Monday at 8am',
    'Set Monitor Settings': 'Set Monitoring Parameters',
    'Create Products Table If Missing': 'Initialize Products Table',
    'Create Alerts Table If Missing': 'Initialize Alerts Table',
    'Load Products To Monitor': 'Load Products Data',
    'Load Alerts Already Sent': 'Load Sent Alerts',
    'Build Search Requests': 'Prepare Search Requests',
    'Is Setup Valid?': 'Verify Setup Validity',
    'Stop With Setup Problem': 'Handle Setup Error',
    'Search Official Recall Sites': 'Search Official Sites With AgentCore Web Search',
    'Pick Candidate Notices': 'Select Potential Recalls',
    'Found Possible Recalls?': 'Check for Possible Recalls',
    'Confirm Recalls In Browser': 'Recalls Verification Agent',
    'Read Agent Answers': 'Interpret Agent Responses',
    'Combine All Products': 'Merge Product Lists',
    'Find New Recalls': 'Detect New Recalls',
    'Anything To Report?': 'Check for Alerts to Send',
    'Email Recall Alert': 'Send Recall Alert Email',
    'List New Recalls': 'Enumerate New Recalls',
    'Remember Sent Alerts': 'Log Sent Alerts',
}
POSN = {'ifvalid': [2288, 208], 'stop': [2528, 464], 'search': [2752, 208], 'pick': [2976, 208], 'ifcand': [3200, 208],
        'agent': [3460, -160], 'read': [3680, -160], 'merge': [3900, 200], 'findnew': [4120, 200], 'ifreport': [4340, 200],
        'email': [4600, 80], 'listnew': [4820, 80], 'remember': [5040, 80]}
SECTIONS2 = [
    (['trigger', 'settings', 'mkproducts', 'mkalerts'], "## Schedule and initialize tables\n\nStarts the weekly run, sets monitoring configuration, and ensures the product and alert tracking tables exist before processing begins."),
    (['loadproducts', 'loadsent', 'build'], "## Load and build requests\n\nLoads products and previously sent alerts, then creates one search request per monitored product using the configured settings."),
    (['ifvalid', 'stop'], "## Validate setup inputs\n\nChecks whether the configuration and generated search requests are valid, stopping the workflow with an explicit setup error if required values are missing or invalid."),
    (['search', 'pick', 'ifcand'], "## Search recall sources\n\nQueries official recall sites with AgentCore Web Search, filters the results down to likely recall notices, and decides whether browser-based confirmation is needed."),
    (['agent', 'read'], "## Confirm candidate recalls\n\nUses Amazon Bedrock AgentCore to inspect candidate recall pages in a browser and parses the agent responses to keep only recalls backed by official pages."),
    (['merge', 'findnew', 'ifreport'], "## Deduplicate reportable recalls\n\nCombines products with and without candidates, compares confirmed recalls against alerts already sent, and determines whether there is anything new to report."),
    (['email', 'listnew', 'remember'], "## Email and record alerts\n\nSends an email alert for new recalls, expands the alert into one row per recall, and saves those rows so future runs do not resend them."),
]
blob = json.dumps(nodes)
for a, b in RENAME.items():
    blob = blob.replace('"name": "' + a + '"', '"name": "' + b + '"').replace("$('" + a + "')", "$('" + b + "')").replace(' in ' + a + ' ', ' in ' + b + ' ').replace(' in ' + a + '.', ' in ' + b + '.')
nodes = json.loads(blob)
nodes = [n for n in nodes if not (n['type'] == 'n8n-nodes-base.stickyNote' and n['id'] != 'sticky-overview')]
for n in nodes:
    if n['id'] in POSN: n['position'] = POSN[n['id']]
POS = {n['id']: n['position'] for n in nodes}
for k, (ids, text) in enumerate(SECTIONS2, start=1):
    xs = [POS[i][0] for i in ids]; ys = [POS[i][1] for i in ids]
    head = 240 if len(ids) <= 2 else 200
    top = min(ys) - head
    nodes.append({'id': f'sticky-s{k}', 'name': f'Sticky Note{k}', 'type': 'n8n-nodes-base.stickyNote', 'typeVersion': 1,
                  'position': [min(xs) - 60, top],
                  'parameters': {'color': 7, 'width': max(max(xs) - min(xs) + 220, 300), 'height': max(ys) + 96 + 60 - top, 'content': text}})
connections = {RENAME.get(src, src): {'main': [[{**t, 'node': RENAME.get(t['node'], t['node'])} for t in out] for out in c['main']]}
               for src, c in connections.items()}

wf = {'name': NAME, 'nodes': nodes, 'connections': connections, 'pinData': {}, 'settings': {'executionOrder': 'v1'},
      'meta': {'instanceId': '0' * 64, 'templateCredsSetupCompleted': False}, 'tags': []}
OUT.write_text(json.dumps(wf, indent=2, ensure_ascii=False) + '\n')
print('wrote', OUT)
