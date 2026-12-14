# Specification — @aws/n8n-nodes-agentcore

|                         |                                            |
|-------------------------|--------------------------------------------|
|**Status**               |v0.4.1 — released on npm; verified by n8n   |
|**Owner**                |Amazon Bedrock AgentCore team               |
|**Distribution**         |npm community node + AWS public GitHub org  |
|**License**              |MIT                                         |
|**Audience for this doc**|Engineers, PMs, partners, security reviewers|

-----

## 1. Overview

`@aws/n8n-nodes-agentcore` is an n8n community node that integrates Amazon Bedrock AgentCore harness into n8n workflows. It lets workflow developers run production-grade AI agents — with cross-session memory, real cloud browser, real microVM code execution, multi-provider model choice, skills, and long-running sessions — without writing infrastructure code or agent code.

The node auto-provisions a harness on first execution, reuses it on subsequent runs, sends model, system prompt, tools, skills and limits as per-invocation overrides, and updates the harness only when a deploy-time setting (memory, environment, container, truncation, lifecycle hooks) changes. AWS credentials are read from n8n’s encrypted credential vault per execution, never persisted. All risky execution (model inference, browser, code interpreter) happens inside AWS-managed isolated microVMs, not inside the n8n process.

## 2. Goals and non-goals

### In scope (v0.5 — current)

- One n8n node (`AgentCoreHarness`) with a single operation; the Harness ARN field selects between auto-provision and bring-your-own-ARN behavior
- One credential type (`AgentCoreApi`) reusing n8n’s standard AWS credential pattern, extended with optional VPC network config
- Inline tool configuration for AgentCore-native tools: Browser, Code Interpreter, Gateway (with optional OAuth outbound auth), remote MCP, and **inline functions**
- **Multi-provider models** — Amazon Bedrock (native + Mantle), OpenAI, Google Gemini, LiteLLM — switchable per invocation
- **Managed memory auto-provisioning** (strategies + event expiry), with BYO-Memory-ARN and Disabled modes
- **Skills** from the AWS curated catalog, Git, S3, and filesystem paths
- **VPC networking, custom container images, and filesystem mounts** (session storage / EFS / S3 Files)
- **OAuth Bearer-token invoke** via n8n's HTTP request helper (InvokeHarness accepts a Bearer token from an inbound OAuth authorizer)
- **Harness versioning and named endpoints** (list versions, create/pin endpoints, invoke by qualifier)
- Streaming response handling with structured output (text, tool-use trace incl. parsed inline-function input, usage, latency) plus a provisioning summary (memory ARN, model, version)
- Auto-provisioned harness lifecycle with workflow-static-data caching, AWS-as-source-of-truth on cache miss
- BYO-ARN escape hatch for harnesses created outside n8n
- Importable example workflows covering the major features
- **0.5.0:** managed defaults for new placements (node version 3), allowed built-in tools (per invocation, configured tools always kept), lifecycle hooks (Lambda / SNS / EventBridge), truncation, tags kept in sync, remote MCP IAM auth, prompt-cache usage, hook events in the output, endpoint build waits, Force Recreate with named endpoints, GovCloud (US-West)

### Delivered in v0.1

- Single operation (auto-provision or BYO-ARN), MCP/Browser/Code Interpreter/Gateway tools, streaming, sessions, BYO Memory ARN

### Out of scope, deferred to later versions

- Shell `ExecuteCommand` / `InvokeAgentRuntimeCommand` (root shell in the microVM, not scoped by `allowedTools`) — deliberately not exposed for security
- One-click CloudFormation execution-role provisioning
- Custom Browser / Code Interpreter resource ARNs (built-in only today)
- Export to Code (Strands), Step Functions integration, Trigger node, Evaluations integration
- AgentCore connections (preview; no documented API field yet), harness environment variables, inbound JWT authorizer configuration, BYO memory retrieval tuning

### Explicit non-goals

- This package does **not** wrap AgentCore Runtime (the container-hosting primitive). It targets AgentCore harness, the declarative-spec primitive.
- This package does **not** ship a separate harness consumer SDK. Harness consumer logic lives inside this node and may later land in `bedrock-agentcore` SDK as a subpath export.
- This package does **not** abstract away AWS account setup. n8n users need an AWS account, IAM credentials, and an execution role — same prerequisite as any AWS node in n8n.

## 3. Target users

Three audiences, in priority order:

1. **No-code automators** — marketing ops, support, founders. They configure the node by filling in fields. Never see AWS unless they want to.
1. **Developer-leaning n8n users** — small engineering teams self-hosting n8n. Use the BYO-ARN mode for harnesses they manage outside n8n. Want Git-friendly workflows.
1. **Enterprise teams** (anchor pattern: Swisscom on EKS) — n8n in their own AWS account, harness in their VPC. Real data-residency story.

## 4. Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  n8n Server (Node.js)                                           │
│                                                                 │
│   ┌─────────────────────────┐    ┌────────────────────────┐     │
│   │ AgentCoreHarness node   │◀───│ n8n credential vault   │     │
│   │                         │    │ (encrypted SQLite)     │     │
│   │  - resolves harness     │    └────────────────────────┘     │
│   │  - inline SigV4 signing │                                   │
│   │  - streams response     │                                   │
│   └────────────┬────────────┘                                   │
│                │                                                │
└────────────────┼────────────────────────────────────────────────┘
                 │ HTTPS + SigV4
                 ▼
┌─────────────────────────────────────────────────────────────────┐
│  AWS                                                            │
│  ┌──────────────────────┐    ┌──────────────────────────────┐   │
│  │ AgentCore Control    │    │ AgentCore Data plane         │   │
│  │ - CreateHarness      │    │ - InvokeHarness (streaming)  │   │
│  │ - UpdateHarness      │    └──────────────┬───────────────┘   │
│  │ - GetHarness         │                   │                   │
│  │ - ListHarnesses      │                   ▼                   │
│  │ - DeleteHarness      │     ┌─────────────────────────────┐   │
│  └──────────┬───────────┘     │  Harness microVM            │   │
│             │                 │  (isolated per session)     │   │
│             │ assumes         │                             │   │
│             ▼                 │  - Bedrock model inference  │   │
│  ┌──────────────────────┐     │  - Browser tool             │   │
│  │ Harness Execution    │     │  - Code Interpreter         │   │
│  │ Role (customer's)    │────▶│  - Gateway / MCP            │   │
│  └──────────────────────┘     └─────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

### Trust boundaries

1. n8n process ↔ credential vault — same process, OS-level isolation
1. n8n process ↔ AWS API — HTTPS + SigV4 signing
1. AWS IAM authorizes calls before AgentCore receives them
1. AgentCore assumes the execution role to act on customer’s behalf
1. Harness microVM is isolated from both n8n and AWS control plane

## 5. Components

### Node — `AgentCoreHarness`

A single operation. The **Harness ARN** field is the mode discriminator: blank → auto-provision and reuse (primary path); populated → invoke an externally-created harness directly.

|Field               |Type      |Required      |Visibility|Description                                                                                                    |
|--------------------|----------|--------------|----------|---------------------------------------------------------------------------------------------------------------|
|Harness ARN         |string    |no            |always    |Blank = Run Agent (auto-provision). Populated = invoke this harness directly.                                  |
|Agent Name          |string    |yes (run mode)|ARN blank |Logical name. Letters, numbers, underscores, max 40 chars. Cache key — one name = one harness.                 |
|Model Provider      |options   |no            |always    |Bedrock / OpenAI / Gemini / LiteLLM. Selects the model union member. Switchable per invocation.                |
|Model ID            |string    |no            |always    |Provider-specific model ID. Run mode, node version 3: blank uses the AgentCore recommended model (managed default). Node version 2: blank defaults to Claude Sonnet 4.6. Invoke mode: override.|
|Model Options       |collection|no            |always    |API Key ARN, API Base URL, API Format, temperature, topP/K, model max tokens, additionalParams (JSON).         |
|System Prompt       |string    |no            |always    |Agent instructions. Run mode, node version 3: blank uses the AgentCore managed system prompt. Node version 2: blank uses a one-line generic prompt. Invoke mode: override if set.|
|Prompt              |string    |no            |always    |User message (n8n expressions supported). Optional only when sending Tool Results back.                        |
|Add Tools           |boolean   |no            |always    |Toggle that reveals the Tools section (hidden until enabled).                                                  |
|Tools               |collection|no            |Add Tools |Browser, Code Interpreter, Gateway (+OAuth), remote MCP, inline functions. Revealed by the Add Tools toggle. Invoke mode: override.|
|Add Skills          |boolean   |no            |always    |Toggle that reveals the Skills section (hidden until enabled).                                                 |
|Skills              |collection|no            |Add Skills|AWS catalog (globs) / Git / S3 / filesystem path. Revealed by the Add Skills toggle. Run mode: baked in. Invoke mode: appended (invoke wins).|
|Session ID          |string    |no            |always    |For multi-turn continuity. Auto-generated (random UUID) when blank; stable value continues a conversation.     |
|Authentication      |options   |no            |always    |AWS SigV4 (default) or OAuth Bearer Token. OAuth reads the Bearer token from the credential and invokes via n8n's HTTP request helper.|
|Additional Options  |collection|no            |always    |Actor ID, Additional Tool Selectors, Allowed Built-in Tools, Endpoint (Qualifier), Max Iterations, Max Tokens (budget for the whole invocation), Timeout, Runtime User ID. Allowed tools are sent on every invocation in both modes and never written to the harness; configured tools are added as `@<name>`. Invoke mode: overrides.|
|Tool Results        |collection|no            |always    |Inline-function round-trip: Tool Use ID, name, input, result content, status — replays assistant+user turn.    |
|Provisioning Options|collection|no            |ARN blank |Memory Mode/Strategies/Expiry, Memory ARN (BYO), Container URI, Delete Managed Memory, Filesystem Mounts, Lifecycle Hooks, List Versions, Endpoint Name/Target Version/Description, Tags (JSON), Truncation, Force Recreate — lifecycle-only, hidden in invoke mode.|

**Mode resolution:** at execution the node reads Harness ARN. If non-empty (after trim) it validates the ARN and calls `InvokeHarness` directly, applying any filled config field as a per-invocation override. If empty it runs the auto-provision lifecycle below.

**Run Agent lifecycle (ARN blank):**

1. Compute the config hash. By default it covers only the deploy-time settings (memory, environment, container, truncation, lifecycle hooks); model, system prompt, tools, skills and limits are sent on every InvokeHarness instead (a cleared field sends nothing, so the stored value applies; UpdateHarness cannot clear model, system prompt or limits), per AgentCore's "reusable configuration on the harness, overrides at invocation time" model. With a node-managed endpoint (Endpoint Name set) the full hash over every field is used, so each change reaches a published version. A record holding the full hash (0.4.x, or endpoint mode) is adopted without an update when it matches
2. Look up existing harness in workflow static data
3. If absent, query AWS via `ListHarnesses` to find one matching the agent name (handles workflow imports, n8n restarts, lost local state)
4. If found in AWS, read the node's state tags (`ListTagsForResource`: `n8n-nodes-agentcore:config-hash`, `:manages-hooks`, `:tag-keys`) to recover what static data would have held. n8n does not persist static data for manual (editor) executions, so without this every editor run forced an update. Missing or unreadable tags fall back to one `UpdateHarness`
5. Reuse if config hash matches; `UpdateHarness` if hash differs (each update mints a new immutable harness version, about 4 minutes)
6. If not found: `CreateHarness`, poll `GetHarness` until READY (a few minutes; measured about 4 minutes in us-west-2, November 2026)
7. Apply tag changes with `TagResource` / `UntagResource` (only tags the node applied are ever removed), then write the state tags after any create, update or tag change. The tag-key list is base64url-encoded because tag values cannot contain commas
8. Optionally manage versions/endpoints (list versions, create/pin a named endpoint). An endpoint that already matches is left alone; after a create or update the node polls `GetHarnessEndpoint` until `READY`, since each endpoint build takes about 4 minutes
9. `GetHarness` to summarize what was provisioned (memory ARN, model, version, truncation) for the output
10. `InvokeHarness` (SigV4 path) or Bearer path, both via `this.helpers.httpRequest`, streaming, accumulate response, with `allowedTools` when a restriction is set

**Force Recreate:** if the harness has managed memory and the workflow still uses managed memory, stop before deleting anything unless **Delete Managed Memory** is on (managed memory is named after the harness and cannot be re-attached as managed, so a kept store blocks the rebuild). Then delete the node-managed endpoint (after any build finishes), refuse if other named endpoints exist, delete the harness (and its managed memory when opted in), poll until both are gone, and create it again. With BYO or disabled memory the store is kept.

**Lifecycle hooks:** sent on Create/UpdateHarness only (not an InvokeHarness override). The configured list replaces the stored hooks; clearing the field sends `hooks: []` only when the node set hooks earlier, so hooks configured outside n8n are kept.

### Credential — `AgentCoreApi`

|Field                 |Required|Notes                                                       |
|----------------------|--------|------------------------------------------------------------|
|Access Key ID         |yes     |IAM caller principal with the harness caller actions attached|
|Secret Access Key     |yes     |Stored encrypted in n8n credential vault                    |
|Session Token         |no      |For STS temporary credentials                               |
|Region                |yes     |A Region where AgentCore harness is available, including AWS GovCloud (US-West) (`aws-us-gov` partition)|
|Execution Role ARN    |yes     |The role AgentCore assumes at runtime — non-secret          |
|Network Mode          |no      |Public (default) or VPC — applies to auto-provisioned harnesses|
|VPC Subnet IDs        |no (VPC)|Comma-separated; VPC mode only                              |
|VPC Security Group IDs|no (VPC)|Comma-separated; VPC mode only                              |
|OAuth Bearer Token    |no      |Optional JWT for the OAuth invoke path; used when Authentication = OAuth Bearer Token. Stored in the credential vault.|

## 6. Output shape

```json
{
  "operation": "run",
  "agentName": "research_agent",
  "harnessId": "research_agent-a1b2c3d4e5",
  "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:...",
  "sessionId": "550e8400-e29b-41d4-a716-446655440000",
  "sessionSource": "generated",
  "actorId": "user-123",
  "harness": {
    "status": "READY",
    "version": "2",
    "memory": { "mode": "managed", "arn": "arn:aws:...:memory/harness_...", "strategies": ["SEMANTIC","SUMMARIZATION"], "eventExpiryDuration": 30 },
    "model": { "provider": "bedrock", "modelId": "global.anthropic.claude-sonnet-4-6", "apiFormat": "converse_stream" },
    "networkMode": "PUBLIC",
    "configuredToolCount": 1,
    "toolCount": 1,
    "builtInToolsAvailable": true,
    "skillCount": 0,
    "truncation": { "strategy": "sliding_window", "config": { "slidingWindow": { "messagesCount": 20 } } }
  },
  "response": "Final accumulated text from the agent",
  "stopReason": "end_turn",
  "toolUses": [{ "name": "browser", "toolUseId": "...", "input": {} }],
  "usage": { "inputTokens": 4, "outputTokens": 567, "cacheReadInputTokens": 4630, "cacheWriteInputTokens": 120 },
  "latencyMs": 4123,
  "allowedTools": ["read", "@browser"],
  "hookEvents": [{ "hookEventId": "...", "name": "tool_policy", "type": "before_tool_call", "decision": "allow" }],
  "tags": { "team": "support" }
}
```

`sessionSource` is `generated` (Session ID left blank → new conversation) or
`provided` (stable Session ID → continues). `harness` is a best-effort summary
read back via `GetHarness`; `versions` / `endpoint` / `endpoints` also appear when
those provisioning actions are enabled. In `invokeExisting` mode the output omits
the run-only fields (agentName, harnessId, tags) but still includes `harness`.

`usage` is summed across every model call in the run; the cache fields appear when
the model reports prompt caching, and `inputTokens` then counts only the uncached
part. `allowedTools` appears only when a restriction was sent; `hookEvents` only
when a lifecycle hook fired (decision and reason are present for Lambda hooks);
`tags` only in Run Agent mode when tags are set. `stopReason` passes through every
service value, including `hook_stopped` and `guardrail_intervened`.

## 7. Session ID handling

The session ID is the conversation-continuity key: reuse the same value across
executions to continue a conversation; a new value starts a fresh one.

- Empty input → random UUID (`sessionSource: "generated"`) — a NEW conversation each run
- Non-empty, valid chars, ≥ 33 chars → used as-is, capped at 128
- Non-empty, valid chars, < 33 chars → extended deterministically by appending an SHA-256 of the **original input** (same logical input → same session ID across executions)
- Non-empty with invalid chars → sanitized prefix + SHA-256 of the **original input** (hashing the original, not the sanitized value, prevents two different inputs that sanitize identically from colliding into one shared session — v0.1 security Finding #4)
- Sanitization replaces characters outside `[A-Za-z0-9_-]` with `_`

Memory recall is scoped by `sessionId` (short-term/continuity) and additionally by
`actorId` when provided (per-actor isolation for long-term memory). Memory Mode
governs whether anything is persisted at all.

## 8. IAM model

Two AWS principals, two policies. The most common confusion point for reviewers — keep them mentally separate.

**Source of truth.** AWS maintains the canonical, least-privilege harness IAM
policies in the [AgentCore harness security guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html).
This repo ships only `docs/iam-trust-policy.json`; permission policies are
documented as least-privilege guidance in `README.md` pointing at that guide,
rather than shipping copy-paste reference policies (per the v0.1 AppSec review).
Grant only the statements for features actually used.

### Principal A — IAM caller (calls AgentCore from n8n)

Attached to the IAM user/role whose access key/secret are stored in the n8n credential.

Base actions: `bedrock-agentcore:` CreateHarness, GetHarness, UpdateHarness, ListHarnesses, DeleteHarness, InvokeHarness, plus the paired runtime actions (CreateAgentRuntime, UpdateAgentRuntime, DeleteAgentRuntime, InvokeAgentRuntime) — harness APIs authorize against both the harness resource and the underlying AgentCore Runtime resource. v0.2 adds, per the callers table: `CreateMemory`/`UpdateMemory`/`DeleteMemory` (managed memory is the default), `ListHarnessVersions`, the `*HarnessEndpoint` actions, and the paired `*AgentRuntimeEndpoint` actions. 0.5.0 adds `TagResource`/`UntagResource` and `ListTagsForResource` (node state tags, plus Tags when used; best effort, without them editor runs update the harness once each) and `DeleteHarnessEndpoint` (Force Recreate on a harness with the node-managed endpoint). All actions except ListHarnesses are scoped to `arn:aws:bedrock-agentcore:<region>:<account>:harness/*` (Runtime/Memory companions use `…:<account>:*` since those ARNs are service-generated); ListHarnesses requires `Resource: "*"`.

`iam:PassRole` is not required by the harness API itself: the execution role ARN is passed to CreateHarness as a parameter and assumed by the AgentCore service, not passed by the caller. Note that CreateHarness provisions several underlying resources (AgentCore Runtime, runtime endpoint, memory store, workload identity) and IAM authorizes each against its own resource type, so a first run in a fresh account may surface additional caller grants — `iam:PassRole` on the execution role, `CreateAgentRuntime`, `CreateAgentRuntimeEndpoint`, `iam:CreateServiceLinkedRole`, and `CreateWorkloadIdentity` have all been reported. The AWS harness security guide is the source of truth.

### Principal B — Harness execution role (assumed by AgentCore at runtime)

Attached to a separate IAM role whose trust policy permits only `bedrock-agentcore.amazonaws.com` to assume it, with conditions on `aws:SourceAccount` and `aws:SourceArn` to prevent confused-deputy attacks.

Base permissions (the AWS guide's sample policy, public-network harness): `bedrock:InvokeModel(WithResponseStream)`, `ecr-public:GetAuthorizationToken` + `sts:GetServiceBearerToken` (managed container pull from ECR Public), `xray:*` trace APIs, `logs:*` scoped to `/aws/bedrock-agentcore/runtimes/*`, `cloudwatch:PutMetricData` (namespace-conditioned), `GetWorkloadAccessToken(ForJWT)`, and the built-in Browser / Code Interpreter session actions scoped to `…:<region>:aws:browser/*` and `…:code-interpreter/*`.

**VPC mode changes the container pull.** A VPC-mode harness pulls the managed image from a **private** ECR repository in the harness Region (`repository/harness-*`), not ECR Public, so its execution role additionally needs `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:BatchCheckLayerAvailability` (resource `arn:aws:ecr:<region>:*:repository/harness-*`, account wildcarded because the repo is AWS-owned) and `ecr:GetAuthorizationToken`. The subnets need no internet egress; instead the VPC needs interface endpoints for `ecr.dkr` and `ecr.api`, a gateway endpoint for `s3`, and an interface endpoint for `bedrock-runtime` when the agent calls Bedrock. Canonical list: [Network configuration](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-network-config).

v0.2 optional add-ons, each scoped to the specific resource and added only when the feature is used (mapped to the AWS guide's "Additional permissions for optional features" plus two additions the guide references in prose but does not ship as canned JSON):

- **Managed/BYO Memory** — `CreateEvent`/`GetEvent`/`ListEvents`/`DeleteEvent`/`RetrieveMemoryRecords` scoped to `memory/*`
- **OpenAI/Gemini/LiteLLM models, MCP credential refs** — `GetResourceApiKey` + `secretsmanager:GetSecretValue` on `…identity!default/apikey/…`
- **OpenAI via Bedrock Mantle (no key)** — `bedrock-mantle:CreateInference` scoped to `project/default` *(addition — separate IAM namespace, not in the canned sample)*
- **Gateway tool** — `InvokeGateway` on the gateway ARN; OAuth gateways also `GetResourceOauth2Token` + the secret
- **S3 skills / S3 Files** — `s3:GetObject`/`s3:ListBucket` on the bucket; private Git skills use an API key credential provider
- **Custom container** — `ecr:GetDownloadUrlForLayer`/`ecr:BatchGetImage` scoped to the repo ARN, plus `ecr:GetAuthorizationToken` on `*` (the only action that can't be resource-scoped)
- **EFS mount** — `elasticfilesystem:ClientMount`/`ClientWrite` scoped to the access-point ARN (`ClientRootAccess` deliberately omitted) *(addition — EFS mounts are GA but not in the canned sample)*
- **Lifecycle hooks (0.5.0)** — `lambda:InvokeFunction` on each Lambda target, `sns:Publish` on each topic (plus `kms:GenerateDataKey`/`kms:Decrypt` scoped by `kms:ViaService` for an encrypted topic), `events:PutEvents` on each event bus
- **Amazon Bedrock Guardrails** — `bedrock:ApplyGuardrail` on the guardrail ARN
- **Remote MCP with IAM auth (0.5.0)** — permission to call the endpoint, for example `lambda:InvokeFunctionUrl`

Because the node auto-provisions resources whose names it can't know in advance (managed-memory id, harness suffix), the documented defaults use resource-type wildcards within the account+region (`memory/*`, `gateway/*`, `harness_*`) rather than `Resource: "*"`; the README directs users to tighten these to exact ARNs for production.

## 9. Security properties

- **No local execution.** Zero `exec` / `spawn` / `eval` / file-system writes in the codebase (CI-enforced by the `no-eval` grep gate)
- **Credentials never persisted by the node.** Read from n8n vault per execution, used to sign the request, released. The OAuth Bearer token is read per-execution from the credential vault (the OAuth Bearer Token credential field), never logged
- **TLS 1.2+ enforced** for all AWS communications — requests go through n8n's `this.helpers.httpRequest`, which uses Node's HTTPS stack (all endpoints are hardcoded `https://`); there is no AWS SDK and no direct `fetch`
- **Inline SigV4 request signing** (`helpers/sigv4.ts`, `node:crypto` only); the OAuth path uses a caller-supplied JWT to the documented data-plane endpoint
- **Zero production dependencies.** AWS calls use n8n's `this.helpers.httpRequest` with an inline SigV4 signer (`helpers/sigv4.ts`, `node:crypto` only) and an inline event-stream decoder (`helpers/eventstream.ts`). `@aws-sdk/*` and `@smithy/*` are devDependencies only, used for offline signer-parity tests
- **TypeScript strict mode** enforced
- **Confused-deputy mitigation** via `aws:SourceAccount` + `aws:SourceArn` conditions in trust policy
- **Shared-responsibility passthrough.** Per the AgentCore security model, `additionalParams`/`apiBase`/`modelId` and the `skills` field are caller-controllable and can redirect inference or load arbitrary instructions. The node does not sanitize them (consistent with the service trust model); workflow authors exposing the node to untrusted callers must validate these — documented in README and the migration notes

## 10. Dependencies

### Runtime

- **None.** The package ships with zero production dependencies (n8n
  community-node verification and n8n Cloud forbid runtime dependencies). AWS
  calls are made through n8n's `this.helpers.httpRequest` helper. Request signing
  is done by an inline SigV4 signer (`helpers/sigv4.ts`, `node:crypto` only), and
  streaming responses are parsed by an inline event-stream decoder
  (`helpers/eventstream.ts`). The AWS SDK was removed for exactly this reason.

### devDependencies (test only)

- `@aws-sdk/client-bedrock-agentcore` (^3.1075.0)
- `@aws-sdk/client-bedrock-agentcore-control` (^3.1075.0)

  Retained only as devDependencies (along with `@smithy/*`) for the offline
  signer-parity and event-stream-decoder tests. They must never move to
  `dependencies`.

### Peer

- `n8n-workflow` — supplied by n8n at runtime, not bundled

### Build / dev only

TypeScript, eslint with `eslint-plugin-n8n-nodes-base`, prettier, gulp (for icon copying)

## 11. Build & publish

- Source: TypeScript compiled to ES2019 CommonJS via `tsc -p tsconfig.build.json`
- Icons: light and dark SVGs (`{ light, dark }` themed form) copied via gulp into `dist/`
- Output: `dist/` directory containing JS, type definitions, and icons
- npm package metadata in `package.json` `n8n` field points to compiled paths
- Distribution: published to public npm as `@aws/n8n-nodes-agentcore` (scoped, public access); n8n’s GUI installer downloads via npm
- Provenance: GitHub Actions OIDC trusted publishing with automatic npm provenance attestation
- 2FA enforced on maintainer npm accounts

## 12. Testing

### Local development

Local-only testing uses Verdaccio (private npm registry in Docker): build, `npm
publish` to a local Verdaccio, install into `~/.n8n/nodes`, then restart n8n and
verify in a fresh browser session. Detailed per-feature test matrices and the
AWS setup runbook are maintained by the team outside the published package.

### Smoke tests (manual, per release)

1. Create credential, save successfully (Test → "Connection successful")
2. Blank Harness ARN — completes, returns response, harness `READY`, output shows `harness.memory.mode: managed`
3. Re-run same workflow — fast reuse, same harness ID
4. Modify system prompt/model/tools — no `UpdateHarness`, same `harness.version`, response reflects the change on the next run (sent per invocation); a truncation change does run `UpdateHarness` and increments the version
5. Multi-turn with a stable session ID — second turn recalls the first (`sessionSource: provided`, higher inputTokens)
6. Tools: MCP, Code Interpreter, Browser — agent uses the tool
7. Multi-provider: OpenAI/Gemini/LiteLLM, and a mid-session provider switch
8. Inline function — `stopReason: tool_use` then Tool Results round-trip
9. Skills (AWS catalog / Git / S3), VPC harness, custom container, filesystem mount
10. Versions + named endpoint pin; invoke by qualifier
11. OAuth Bearer invoke success; SigV4 against an OAuth-only harness fails (401)
12. Populated Harness ARN — invokes without auto-provision; filled fields are per-invocation overrides
13. Force Recreate — with managed memory and Delete Managed Memory off it refuses and deletes nothing; with it on, harness and memory are deleted and rebuilt; with BYO memory the store is kept; with the node-managed endpoint present it is deleted and re-created; with a foreign endpoint present Force Recreate refuses
14. Allowed Built-in Tools — with only Read Files allowed the configured Code Interpreter is still used and shell is not; changing the selection returns in seconds (no UpdateHarness)
15. Lifecycle hooks — a Lambda deny on before_invocation and after_tool_call ends with `hook_stopped`; on before_tool_call the call is skipped and the agent continues; SNS / EventBridge targets receive events; `hookEvents` appear in the output
16. Truncation and Tags — visible on GetHarness / ListTagsForResource; a tag change issues TagResource/UntagResource only
17. Node version 3 with blank Model ID and System Prompt — GetHarness shows the AgentCore recommended model and managed system prompt
18. Named endpoint — first run waits for `READY`, invoke by qualifier succeeds, an unchanged rerun makes no endpoint call

### Automated tests

Unit tests live in `test/` and run with vitest — pure and offline (mocked
`this.helpers.httpRequest`/`fetch`, fixture bytes), so they run in CI on every PR
with no AWS credentials or network. The inline SigV4 signer (`helpers/sigv4.ts`),
the inline event-stream decoder (`helpers/eventstream.ts`), and the config
builders are directly covered; the signer and decoder are checked for parity
against the `@aws-sdk/*` / `@smithy/*` devDependencies. `test/node.test.ts`
drives the node's `execute()` against an in-memory AgentCore to pin which request
each option lands on, including that a 0.4.5-era workflow makes no UpdateHarness
(its first run only records the node state tags); `test/examples.test.ts` runs every example and template through the
builders so a field rename cannot break an importable workflow. CI integration
tests against real AgentCore remain planned.

## 13. Versioning and compatibility

Semantic versioning. v0.x is pre-1.0; minor versions may add fields but will not break existing workflow configurations. Breaking changes (if any) ship in major version bumps with a documented migration path.

v0.2 is additive over v0.1. Behavior changes for v0.1 users are limited (see the
migration note in `README.md`): memory now defaults to Managed (a populated
Memory ARN is still honored as BYO; set Disabled for the old no-memory behavior);
Force Recreate disassociates rather than deletes managed memory; the run-mode
default model is Claude Sonnet 4.6.

v0.5 is additive over v0.4. It adds node `typeVersion` 3 as the default for new
placements; version 3 differs from version 2 only in Run Agent defaults (a blank
Model ID or System Prompt is omitted so the AgentCore managed defaults apply).
Existing placements keep version 2 and their behaviour, and their configuration
hashes are pinned by test, so upgrading causes no UpdateHarness. The one
behaviour change for existing workflows: OpenAI **API Base URL**, previously
ignored, is now sent.

## 14. Open questions

- **Resource-ARN tightening for production** — the documented IAM defaults use resource-type wildcards (`memory/*`, `gateway/*`, `harness_*`) because the node auto-provisions resources with service-generated names. Production deployments should tighten to exact ARNs; AppSec to confirm the published default is acceptable.
- **Session-continuity default** — blank Session ID currently generates a random UUID (new conversation each run), matching the raw service contract. Whether to make persistence the default (deterministic per-node/per-actor id) is an open UX decision; v0.2 ships the visible `sessionSource` flag + docs as the safe interim step.
- **Harness lifecycle cost optimization** — `ListHarnesses` on every static-data cache miss may be slow for accounts with many harnesses; manual runs re-versioning on each execution was fixed in 0.5.0 with node state tags. Fast-follow for the ListHarnesses cost.
- **`ExecuteCommand` (shell)** — intentionally deferred (root shell, not scoped by `allowedTools`).

## 15. Glossary

|Term                  |Meaning                                                                                                      |
|----------------------|-------------------------------------------------------------------------------------------------------------|
|AgentCore harness     |Declarative agent primitive — config-driven, no container required                                           |
|AgentCore Runtime     |BYO-container agent hosting primitive (older, complementary to the harness)                                  |
|Harness execution role|IAM role AgentCore assumes when running the agent                                                            |
|Workload identity     |AgentCore’s internal auth mechanism between services                                                         |
|Inline function       |A tool whose schema is registered with the harness but whose execution happens client-side; the node surfaces `stopReason: tool_use` and round-trips the result via the Tool Results field|
|Workflow static data  |n8n’s per-workflow persistent key-value store, used here to cache harness ARNs                               |
|Verdaccio             |Private npm registry used for local testing                                                                  |
|Bedrock Mantle        |The OpenAI-compatible Bedrock inference endpoint (`bedrock-mantle` IAM namespace); reached via Bedrock provider + `apiFormat=responses/chat_completions`|
|Managed memory        |AgentCore Memory auto-provisioned and owned by the harness; the v0.2 default                                 |

## 16. Related documents

- `README.md` — user-facing setup, usage, per-feature IAM guidance, and the v0.1→v0.2 migration note
- `CHANGELOG.md` — semver release notes
- `examples/*.json` — importable example workflows (8)
- `docs/iam-trust-policy.json` — execution-role trust policy (the only IAM policy shipped in-repo; permission policies live in the AWS harness security guide, linked from README)

## 17. Change log

|Version|Date             |Notes                                                                                                               |
|-------|-----------------|--------------------------------------------------------------------------------------------------------------------|
|0.1.0  |TBD (pre-release)|Initial release: single operation (auto-provision or bring-your-own-ARN), MCP/Browser/Code Interpreter/Gateway tools|
|0.2.0  |TBD (pre-release)|Multi-provider models, managed memory, VPC, custom containers, filesystem mounts, skills, inline functions, OAuth Bearer invoke, versions & endpoints.|
|0.3.x  |2026             |Runtime became SDK-free / zero-dependency: AWS calls go through n8n's `this.helpers.httpRequest` with an inline SigV4 signer (`helpers/sigv4.ts`) and inline event-stream decoder (`helpers/eventstream.ts`); `@aws-sdk/*` and `@smithy/*` are now devDependencies only (^3.1075.0). OAuth Bearer token moved from a node field to an optional field on the `AgentCoreApi` credential. License is MIT.|
|0.5.0  |TBD              |Node version 3 managed defaults, allowed built-in tools, lifecycle hooks, truncation, tags, remote MCP IAM auth, cache usage, hook events in output, endpoint build waits, Force Recreate with endpoints, GovCloud (US-West), Gateway OAuth and OpenAI fixes.|