# @aws/n8n-nodes-agentcore

A **[verified](https://n8n.io/integrations/amazon-bedrock-agentcore/)** n8n community node for **Amazon Bedrock AgentCore harness**. Run production-grade AI agents with isolated microVMs, real browsers, real code execution, and persistent memory, directly from your n8n workflows.

Listed on n8n at
**[n8n.io/integrations/amazon-bedrock-agentcore](https://n8n.io/integrations/amazon-bedrock-agentcore/)**.

> Available in the AWS Regions listed in the
> [AgentCore Regions documentation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html).
> Pin this package to a specific version in production and review release notes
> before upgrading.

## Why this node?

n8n’s AI Agent node covers a lot of ground, and for many workflows it is all you need. AgentCore harness is for the cases where you want the agent loop, its execution environment and its memory managed for you: memory that persists across executions without you running a store for it, code and browser tools that execute inside an isolated microVM in your own AWS account, and long-running sessions. This node is the bridge.

|Capability    |n8n AI Agent, built in                          |AgentCore Agent (this node)               |
|--------------|------------------------------------------------|------------------------------------------|
|Memory        |Simple Memory in process; Postgres, Redis and other stores available as sub-nodes you operate|Managed store provisioned for you, scoped per actor, with semantic, summary and user-preference strategies|
|Code execution|Code node runs JS or Python in the n8n process  |Python, Node and shell inside an isolated microVM|
|Browser       |Community nodes such as Puppeteer, self-operated |Managed cloud browser|
|Session length|Bounded by your execution timeout               |Long-running sessions, with a per-invocation timeout you set|
|Isolation     |Shared n8n process                              |Isolated microVM per session              |

The distinction is not what n8n can do, it is what you have to run and secure
yourself to do it.

## Features

- **Auto-provision & reuse** — Leave the Harness ARN blank: the node creates a harness on first run, reuses it across executions, and updates it when configuration changes
- **Bring your own harness** — Paste a harness ARN (deployed via CLI / CloudFormation / console / Terraform) to invoke it directly, with any config field acting as a per-invocation override
- **Multi-provider models** (v0.2) — Amazon Bedrock (native), OpenAI, Google Gemini, and LiteLLM, switchable per invocation
- **Managed memory** (v0.2) — auto-provisioned AgentCore Memory with configurable strategies, or bring your own Memory ARN, or disable it
- **Inline tool configuration** — AgentCore Browser, Code Interpreter, Gateway (with optional OAuth outbound auth), remote MCP servers, and inline functions
- **Skills** (v0.2) — AWS curated catalog, Git, S3, and filesystem-path sources
- **VPC, custom containers, and filesystem mounts** (v0.2) — run in your VPC, bring a linux/arm64 ECR image, mount session storage / EFS / S3 Files
- **OAuth Bearer invoke** (v0.2) — invoke inbound-OAuth harnesses with a JWT stored on the AgentCore API credential
- **Versions & endpoints** (v0.2) — list immutable versions, pin named endpoints, invoke by qualifier
- **Structured responses** — tool-use trace, stop reason, token usage, and latency metadata on every invocation (the node consumes the AgentCore event stream and returns the completed result; it does not yet forward partial output to n8n's streaming UI)
- **Session persistence** — pass the same session ID across executions for multi-turn conversations
- **Execution limits** — max iterations, max tokens, timeout
- **Managed defaults** (0.5.0) — new nodes use AgentCore's recommended model and task-oriented system prompt when those fields are blank
- **Allowed built-in tools** (0.5.0) — choose which managed built-in tools (shell, file editing, sub-agents, web fetch, and others) the agent may use; configured tools always stay available
- **Lifecycle hooks** (0.5.0) — Lambda allow/deny checks and SNS / EventBridge notifications before and after each invocation and tool call
- **Truncation, tags, and cache usage** (0.5.0) — pin context management, apply cost-allocation tags kept in sync, and see cached input tokens in the output
- **Guardrails** — apply Amazon Bedrock Guardrails to model calls through Model Options

## Quick start

New here? **[docs/QUICKSTART.md](./docs/QUICKSTART.md)** takes you from install to
a working agent reply in ~5 minutes (install → credential → one prompt → multi-turn).

## Installation

This node is a **verified community node**, so it works on both **n8n Cloud** and
**self-hosted n8n** and appears directly in the in-editor nodes panel. Add a node,
search for **Amazon Bedrock AgentCore**, and select it. On n8n Cloud, an instance
owner does the one-time install.

> New to self-hosting? You can run n8n locally with a single command
> (`npx n8n`), or with Docker, or on a cloud provider. See the
> [n8n self-hosting guide](https://docs.n8n.io/hosting/) for all options.

### Via the nodes panel

1. In a workflow, add a node and search for **Amazon Bedrock AgentCore**.
2. Select it. n8n installs the verified node for you.

### Via settings

1. Go to **Settings → Community Nodes → Install**.
2. Enter `@aws/n8n-nodes-agentcore`.
3. Acknowledge the community-node prompt, then choose **Install**.

### Via npm (self-hosted only)

```bash
cd ~/.n8n
npm install @aws/n8n-nodes-agentcore
# restart n8n
```

## Prerequisites

You need:

1. **An AWS account** with Amazon Bedrock and AgentCore access in a supported region (see the [AgentCore Regions documentation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html))
2. **AWS credentials** (access key + secret key) with the IAM policy below attached
3. **An IAM execution role** that the harness assumes when running, with a trust policy and permissions described below
4. **An enabled foundation model** in the Amazon Bedrock console (Claude Haiku, Sonnet, etc.)

### IAM setup

> **Source of truth:** AWS maintains the canonical, least-privilege harness IAM
> policies in the
> [AgentCore harness security guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html)
> and updates them as the service ships features. Grant **only** the statements
> for the features your workflow actually uses — do not paste a broad policy.
> This repo intentionally ships only the trust policy (`docs/iam-trust-policy.json`);
> the permission policies live in the AWS guide so they never drift.

Two separate IAM principals are involved — keep them distinct:

**1. Caller** — the IAM user/role whose access keys go in the n8n credential.
Grant the actions in the
[Required IAM permissions for callers](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-iam-permissions)
table, **scoped to your harness ARN** (`arn:aws:bedrock-agentcore:<region>:<account>:harness/*`;
`ListHarnesses` requires `*`). That table already lists the paired
`*AgentRuntime*` / `*Memory` companion actions each harness API needs.

**2. Execution role** — the role AgentCore assumes at runtime. Use the
[Sample execution role policy](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#_sample_execution_role_policy),
plus the trust policy in `docs/iam-trust-policy.json`.

#### Which permissions each feature needs

Add only the blocks for features you enable. Each maps to a named section in the
AWS guide's
[Additional permissions for optional features](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#_additional_permissions_for_optional_features):

| If your workflow uses… | Add (least-privilege, scope to the named resource) |
|---|---|
| **Managed memory** (the v0.2 default) or BYO Memory | Caller: `CreateMemory`/`UpdateMemory`/`DeleteMemory` (per the callers table). Execution role: the *AgentCore Memory* block (`CreateEvent`/`GetEvent`/`ListEvents`/`DeleteEvent`/`RetrieveMemoryRecords`) scoped to your `memory/*`. |
| **OpenAI / Gemini / LiteLLM models, or MCP header credential refs** | Execution role: the *API key credential provider* block (`bedrock-agentcore:GetResourceApiKey` + the matching `secretsmanager:GetSecretValue` on `…identity!default/apikey/…`). |
| **OpenAI via Bedrock Mantle** (no API key) | Execution role: `bedrock-mantle:CreateInference`, scoped to `arn:aws:bedrock-mantle:<region>:<account>:project/default`. (Mantle is a separate IAM namespace from `bedrock:`; not in the canned sample — add it explicitly.) |
| **AgentCore Gateway tool** | Execution role: the *AgentCore Gateway* block (`bedrock-agentcore:InvokeGateway` on your `gateway/<id>`); for OAuth-protected gateways also the *OAuth2 credential provider* block. |
| **Skills from S3** (or S3 Files data) | Execution role: the *Skill sources in S3* block (`s3:GetObject`/`s3:ListBucket` on your bucket). Private **Git** skills: an API key credential provider holding the PAT. |
| **Custom container (private ECR)** | Execution role: the *Private ECR access* block — `ecr:GetDownloadUrlForLayer`/`ecr:BatchGetImage` scoped to your `repository/<name>`, and `ecr:GetAuthorizationToken` on `*` (that action can't be resource-scoped). |
| **EFS filesystem mount** (VPC) | Execution role: `elasticfilesystem:ClientMount`/`ClientWrite` scoped to your access-point ARN. (Session-storage mounts need no extra IAM; no `ClientRootAccess`.) |
| **Versions / named endpoints** | Caller: `ListHarnessVersions` and the `*HarnessEndpoint` actions, plus the paired `*AgentRuntimeEndpoint` actions (per the callers table). |
| **Lifecycle hooks** | Execution role: `lambda:InvokeFunction` on each Lambda target, `sns:Publish` on each topic (plus `kms:GenerateDataKey`/`kms:Decrypt` for an encrypted topic), `events:PutEvents` on each event bus. See [Lifecycle hook targets](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-lifecycle-hook-permissions). |
| **Tags** | Caller: `bedrock-agentcore:TagResource` and `UntagResource` on the harness (tags set at creation ride on `CreateHarness`; later changes use these). |
| **Fast editor re-runs** (recommended for Run Agent) | Caller: `bedrock-agentcore:ListTagsForResource` and `TagResource` on the harness. The node keeps its own state in three `n8n-nodes-agentcore:` tags on the harness, because n8n does not save workflow static data for runs started from the editor. Without these permissions each editor run updates the harness once (about 4 minutes). |
| **Amazon Bedrock Guardrails** | Execution role: `bedrock:ApplyGuardrail` on the guardrail ARN. |
| **Remote MCP with IAM auth** | Execution role: permission to call the MCP endpoint, for example `lambda:InvokeFunctionUrl` on a Lambda function URL. |
| **VPC networking** | Execution role: the *VPC mode: managed image pull from private ECR* block — in VPC mode the harness pulls its **managed** container from a private ECR repo in-Region (`repository/harness-*`), so add `ecr:BatchGetImage`/`GetDownloadUrlForLayer`/`BatchCheckLayerAvailability` plus `ecr:GetAuthorizationToken`. Your subnets need **no internet access**; create VPC endpoints instead, per [Network configuration](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-network-config). |

**On `iam:PassRole`.** The harness API itself does not require it: the
execution-role ARN is a CreateHarness parameter, assumed by the service rather than
passed by the caller. In practice, `CreateHarness` fans out into several underlying
resources (an AgentCore Runtime, a runtime endpoint, a memory store, and a workload
identity), and IAM authorizes each against its own resource type, so callers have
reported needing `iam:PassRole` on the execution role plus `CreateAgentRuntime`,
`CreateAgentRuntimeEndpoint`, `iam:CreateServiceLinkedRole`, and
`CreateWorkloadIdentity`. Build the caller policy from the
[callers table](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-iam-permissions)
and expect to add grants on a first run in a fresh account; the AWS guide is the
source of truth as the service evolves.

> A future `agentcore iam create-execution-role` CLI command will generate the
> role automatically (separate workstream).

## Configuring credentials

In n8n, go to **Credentials → New → Amazon Bedrock AgentCore API** and fill in:

|Field             |Value                                         |
|------------------|----------------------------------------------|
|Access Key ID     |From your IAM user                            |
|Secret Access Key |From your IAM user                            |
|Session Token     |Optional. Only for temporary STS credentials. |
|OAuth Bearer Token|Optional. JWT for OAuth-protected harnesses; used only when the node Authentication is set to OAuth Bearer Token. Leave blank for AWS SigV4. |
|Region            |A Region where AgentCore harness is available. The list covers 15 commercial Regions and AWS GovCloud (US-West), where ARNs use the `aws-us-gov` partition.|
|Execution Role ARN|The role ARN from Step 1                      |

Save.

## How it works

The node has a single operation. The **Harness ARN** field decides the mode.

### Leave Harness ARN blank — Run Agent

Type an Agent Name, set the system prompt and prompt, optionally turn on **Add Tools** to configure tools, and run. The node:

- Creates the harness on first execution (a few minutes, about 4 in our testing), stores the ARN in workflow static data and its own state in tags on the harness
- Reuses the same harness on subsequent runs (~3 seconds), including runs started from the editor
- Sends the model, system prompt, tools, skills and limits with every call (AgentCore's per-invocation overrides), so changing them takes effect on the next run in seconds. Allowed tools, the prompt, the session and tags are instant too
- Updates the harness only for settings AgentCore can't override per call: memory, network and filesystem, custom container, truncation and lifecycle hooks (about 4 minutes, since every update builds a new harness version). Clearing one of the per-call fields sends nothing, so the value stored on the harness applies; AgentCore can't clear the stored model, system prompt or limits, so use **Force Recreate** for a full reset. With **Endpoint Name** set, every change updates the harness, so the version the endpoint publishes includes it
- Streams the response back

### Fill in Harness ARN — Invoke Existing

For a harness deployed outside n8n (CLI, console, CloudFormation, Terraform). The node calls `InvokeHarness` directly (~3 seconds). Any config field you fill in — Model, System Prompt, Tools, Max Iterations / Tokens, Timeout, Actor ID — is sent as a **per-invocation override**; leave a field blank to use the harness’s own configuration. The Agent Name, Memory ARN, and Force Recreate fields are hidden in this mode because they only apply when the node owns the harness lifecycle.

**Output shape** (the `operation` field reports the resolved mode, `run` or `invokeExisting`):

```json
{
  "operation": "run",
  "agentName": "research_agent",
  "harnessId": "research_agent-abc1234567",
  "harnessArn": "arn:aws:bedrock-agentcore:us-west-2:...",
  "sessionId": "a1b2c3d4-...",
  "response": "The top 3 quantum computing breakthroughs are ...",
  "stopReason": "end_turn",
  "toolUses": [{ "name": "exa", "toolUseId": "...", "input": { "query": "..." } }],
  "usage": { "inputTokens": 234, "outputTokens": 567 },
  "latencyMs": 4123
}
```

When versioning/endpoint actions are enabled, the output also carries
`versions` and/or `endpoint` (+ `endpoints`).

`usage` is summed across every model call in the run. When the model reports
prompt caching (automatic for supported models using `converse_stream` on Amazon
Bedrock, initially Anthropic models), it also
carries `cacheReadInputTokens` and `cacheWriteInputTokens`. `inputTokens` then
counts only the uncached part (in our testing 4 tokens next to about 5,000 cached),
so include the cache fields when you track cost; cached tokens are billed at
different rates.

### Client identification

Every request the node makes to AgentCore, including the credential's Test request,
carries `User-Agent: n8n-nodes-agentcore` and the same value in `x-amz-user-agent`.
This lets AgentCore usage that comes from
n8n be told apart from usage by the AWS SDK, the AgentCore CLI, or the console, which
is otherwise impossible because this package is SDK-free and so sends none of the
SDK's own identification.

It is a fixed string on requests your workflow already makes to your own AWS account.
The node makes no additional request, contacts no third party, and sends no workflow,
prompt, credential, or end-user data in these headers.

## Capabilities

### Models

Pick a **Model Provider** (Amazon Bedrock, OpenAI, Google Gemini, LiteLLM) and a
**Model ID**, and expand **Model Options** for API Key ARN, API Base URL, API
Format, temperature, top-p/k, and JSON additional params. OpenAI and Gemini
require an API Key ARN (an AgentCore Identity token-vault credential provider).
To call OpenAI-style models through **Bedrock Mantle without a key**, pick the
Bedrock provider and set API Format to `Responses` or `Chat Completions` with a
Mantle model id (e.g. `openai.gpt-oss-120b`). You can switch providers between turns
of one session and the conversation continues.

Any Bedrock model or cross-Region inference profile ID works in **Model ID**, for
example `global.anthropic.claude-opus-5`, `us.anthropic.claude-sonnet-5-5`, or
Amazon Ergo (`us.amazon.ergo-1.0` for US Regions, `global.amazon.ergo-1.0` for
Global). The model must be available to your account in that Region; Bedrock
reports "The provided model identifier is invalid" when it is not.

**Leave Model ID blank** (new nodes, node version 3) to use AgentCore's current
recommended model, and leave **System Prompt** blank to use its managed,
task-oriented system prompt. AWS updates both over time; set the fields to pin them.

**Amazon Bedrock Guardrails.** Add a `guardrailConfig` to **Model Options ▸
Additional Params (JSON)** with the Bedrock provider and the default
`converse_stream` format:

```json
{ "guardrailConfig": { "guardrailIdentifier": "arn:aws:bedrock:us-west-2:111122223333:guardrail/abc123", "guardrailVersion": "1" } }
```

The execution role needs `bedrock:ApplyGuardrail` on the guardrail, which must be in
the same Region as the model call. When the guardrail intervenes, `stopReason` is
`guardrail_intervened`. See
[Apply Amazon Bedrock Guardrails](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-models.html#harness-model-guardrails).

### Memory & sessions

**Memory Mode** (Provisioning Options) chooses **Managed** (auto-provision, the
default — configurable strategies and event expiry), **Bring Your Own ARN**, or
**Disabled**. A populated **Memory ARN** is always treated as BYO so v0.1
workflows are unaffected.

Three related-but-distinct controls govern what the agent remembers — getting
these straight prevents the most common "it didn't remember" confusion:

- **Session ID** = *continuity of one conversation.* Reuse the same value across
  runs to continue a conversation; a new/blank value starts a fresh one. **Left
  blank, every run gets a new random session** and the agent won't recall prior
  turns — the output's `sessionSource` field reports `generated` (new) vs
  `provided` (continuing). For multi-turn, set a stable Session ID (e.g. bound to
  a user/thread id via an expression).
- **Memory Mode** = *whether anything is persisted/recalled at all.* Managed or
  BYO = on; Disabled = stateless. This is the on/off switch.
- **Actor ID** (Additional Options) = *whose memory, within enabled memory.*
  Memory is scoped by `actorId + sessionId`, so different actors on the same
  agent get isolated histories. It has no effect when memory is Disabled.

So: short-term continuity needs a stable **Session ID**; long-term recall needs
**Memory Mode** on; per-user isolation needs an **Actor ID**.

### Tools & skills

Turn on the **Add Tools** toggle to reveal the Tools section, and **Add Skills**
to reveal the Skills section (both are hidden by default to keep the node
compact). Tools now include **Gateway** with optional OAuth outbound auth and
**Inline Functions**, alongside Browser, Code Interpreter, and remote MCP.
**Skills** load domain knowledge on demand from the AWS catalog (glob patterns),
Git, S3, or a filesystem path.

**Gateway OAuth** needs the ARN of an AgentCore Identity OAuth2 credential
provider (`...:token-vault/default/oauth2credentialprovider/<name>`) and at least
one scope.

**Web search** is not a separate tool type. Create an AgentCore Gateway with the
Web Search connector as a target (`connectorId: "web-search"`), then add it here
as a **Gateway** tool with the default AWS IAM outbound auth. Two roles are
involved: the Gateway service role needs `bedrock-agentcore:InvokeWebSearch`, and
the harness execution role needs `bedrock-agentcore:InvokeGateway` on the gateway.
See [Web search](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-tools.html#harness-web-search)
for setup and Region availability.

#### Inline-function round-trip

Add an **Inline Function** tool (name, description, JSON input schema). When the
agent calls it, the invocation returns `stopReason: "tool_use"` and the output's
`toolUses[]` carries the `toolUseId`, `name`, and parsed `input`. Compute the
result in your workflow, then on a second node placement (same Session ID) fill
the **Tool Results** field (Tool Use ID, function name, result content). The
harness resumes the pending call from its session state and the agent continues.
The Prompt may be blank on that second call.

Only act on a tool call when `stopReason` is `"tool_use"`. If the harness has
lifecycle hooks, a tool request can show up in `toolUses` and then be denied by a
hook, in which case the run ends with a different stop reason (such as
`hook_stopped`). Gate the round-trip on `stopReason`, as
`examples/07-inline-function-roundtrip.json` does.

#### Limiting tools, context, and cost

- **Allowed Built-in Tools** (Additional Options). Every harness session includes
  a managed built-in tool set (`shell`, `read`, `write`, `edit`, `todo_write`,
  `retrieve_context`, `subagent`, `web_fetch`) that AWS can extend, and its
  definitions add roughly 3,000 input tokens to every model call. Add this option
  and tick only the built-ins the agent needs, or none. The tools you configured
  under **Tools** always stay available: the node adds them as `@<tool name>`,
  because a restricted list otherwise disables every tool it does not name. It is
  sent with each invocation and never written to the harness, so changing it is
  instant. In our testing, `read` alone cut a short run from about 5,000 to about
  750 input tokens. This limits which tools the agent can choose, not what those
  tools can do: with Shell removed, an agent that also has Code Interpreter still
  ran a shell command through it, inside the Code Interpreter sandbox. See
  [Tools](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-tools.html).
- **Additional Tool Selectors** (Additional Options). To narrow an MCP server or
  Gateway to some of its tools, list selectors such as `@my-mcp-server/read_*`.
  A configured tool named here is limited to what you list. Setting this without
  **Allowed Built-in Tools** removes every built-in tool; add that option to keep
  the ones you want.
- **Truncation** (Provisioning Options). Without it the harness applies
  AgentCore's managed policy, currently summarization, which can change. Add the
  Truncation group and pick **Sliding Window** (window size), **Summarization**
  (ratio, messages kept verbatim, optional summary prompt), or **None** when a
  workflow needs fixed behaviour; the matching fields appear with defaults.
  Changing the strategy updates the harness. Removing the group does **not**
  return the harness to the managed default; the last pinned strategy stays until
  you use Force Recreate.
- **Tags (JSON)** (Provisioning Options). Cost-allocation tags. They are set on
  CreateHarness, where AgentCore also copies them to the managed runtime and
  memory. Later changes are applied to the harness with TagResource /
  UntagResource, without a harness update (the copies on the runtime and memory
  are not changed). Tags set outside n8n are never removed. Needs
  `bedrock-agentcore:TagResource` and `UntagResource`.
- **Lifecycle Hooks** (Provisioning Options). Run your own checks or notifications
  at four points in the agent loop, up to 20 hooks. A **Lambda** target returns
  allow or deny: a deny before the invocation stops the run
  (`stopReason: "hook_stopped"`), a deny before a tool call skips that call and the
  agent continues, and a deny after a tool call keeps the result and stops the run.
  **SNS** and **EventBridge** targets receive notifications only (EventBridge
  events use source `bedrock-agentcore.harness`, detail type
  `Harness Lifecycle Hook`), which is a simple way to start an n8n workflow from an
  agent run. The execution role needs `lambda:InvokeFunction`, `sns:Publish`, or
  `events:PutEvents` on each target. Hooks also apply to tool calls made by
  subagents. Configuring hooks replaces any hooks set on the harness elsewhere;
  clearing them removes only hooks the node set. Each hook that fires appears in
  the output `hookEvents`, with the decision and reason for Lambda hooks. See
  [Lifecycle hooks](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-lifecycle-hooks.html).
- **Remote MCP IAM auth.** Set **MCP Outbound Auth** to AWS IAM / SigV4 and give
  the signing service (for example `lambda` for a Lambda function URL). The
  harness signs each MCP request with its execution role, so no secret is
  stored; the role needs permission to call the endpoint.

### VPC, containers, filesystems

Set **Network Mode = VPC** (plus subnets and security groups) on the credential
to run harnesses in your VPC. Provisioning Options add a **Container Image URI**
(linux/arm64 ECR) and **Filesystem Mounts** (session storage with no VPC; EFS and
S3 Files access points require VPC).

> **VPC requirements:** your subnets need **no internet access**. In VPC mode the
> harness pulls its managed container from a **private ECR repository in the same
> Region**, so create **VPC endpoints** instead of a NAT gateway: interface
> endpoints for `com.amazonaws.<region>.ecr.dkr` and
> `com.amazonaws.<region>.ecr.api`, a gateway endpoint for
> `com.amazonaws.<region>.s3`, and an interface endpoint for
> `com.amazonaws.<region>.bedrock-runtime` if the agent calls Bedrock for
> inference. Without them, sessions fail to start on image-pull timeouts. The
> execution role also needs private-ECR pull permissions (see
> [IAM setup](#iam-setup)). AWS keeps the canonical list in
> [Network configuration](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html#harness-network-config).
> **First creation of a VPC harness is slow** (network
> interface provisioning in your subnets can take several minutes); the node waits
> up to 10 minutes. Subsequent runs reuse the harness and return in seconds.

### OAuth Bearer invoke

For a harness with an inbound OAuth (JWT) authorizer, set **Authentication =
OAuth Bearer Token** on the node, and enter your JWT in the **OAuth Bearer
Token** field of the Amazon Bedrock AgentCore API credential. The node invokes
InvokeHarness over HTTPS (through n8n's HTTP request helper) with an
`Authorization: Bearer …` header; provisioning and all other control-plane calls
still use the credential's AWS keys with SigV4.

#### Bearer token security (bring-your-own JWT)

This path is for harnesses configured with an **inbound JWT (OIDC) authorizer**
only. The token is a **JWT issued by your identity provider** (e.g. Amazon
Cognito or any OIDC IdP), not an AWS SigV4 / Bedrock API key. The node does
**not** mint, exchange, or derive it — it is strictly **bring-your-own**: you
supply the JWT and the node passes it through verbatim as the
`Authorization: Bearer …` header. It is stored encrypted in the n8n credential
vault (never in the workflow JSON), read per-execution, and never logged.
Because you own the token, follow these practices:

- **Prefer short-lived JWTs and rotate them.** The token is a static value on
  the credential, so set a short TTL at your IdP and update the credential when
  it expires. The node validates the token is a well-formed, unexpired JWT
  before calling AWS, so an expired token fails fast with a clear message rather
  than an opaque 401.
- **Constrain the authorizer.** The inbound JWT authorizer is IdP-agnostic and
  validates tokens against the discovery URL plus any of: allowed **audiences**
  (`aud`), allowed **clients** (`client_id`), allowed **scopes**, and required
  **custom claims** (e.g. `group == Developer`). At least one of these must be
  configured, and if you set several the authorizer enforces all of them — so
  scope it tightly so only tokens minted for this harness are accepted. See
  [inbound JWT authorizer](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/inbound-jwt-authorizer.html).
- **Plan for revocation and rotation.** Revoke at the IdP (rotate signing keys,
  revoke the session/refresh token, or disable the client) if a token is
  exposed, then update or clear the credential.
- **Keep the token in the credential, not in workflow data.** Storing it on the
  credential keeps it out of the workflow JSON and execution logs.

For the full inbound-OAuth setup and how end-user identity threads through to
downstream tools, see
[AgentCore Identity](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/identity.html)
and the
[AgentCore harness security guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness-security.html).
If you don't need per-user identity propagation, the default **AWS SigV4** path
(IAM credentials from the n8n credential vault) is simpler and avoids handling
tokens entirely.

### Versions & endpoints

Enable **List Versions** to return all immutable versions. Set an **Endpoint
Name** (+ optional **Target Version**) to create or update a named endpoint
pinned to a version. Use **Additional Options ▸ Endpoint (Qualifier)** to invoke
a specific endpoint instead of the latest version.

Each endpoint create or update runs its own build, which takes about 4 minutes, and
an endpoint cannot be invoked until it is `READY`. The node waits for `READY` before
invoking, so the first run that creates or moves an endpoint takes several minutes.
Later runs leave an endpoint that already matches alone and return in seconds. New
endpoints get the node's **Tags**, because an endpoint does not inherit the harness
tags.

**Force Recreate** deletes the harness and creates it again. AgentCore will not
delete a harness that still has named endpoints, so the node first deletes the
endpoint it manages (the **Endpoint Name** one, waiting for any build to finish)
and re-creates it afterwards. If the harness has other named endpoints, for example
one created in the console, Force Recreate stops and names them rather than delete
them.

**Force Recreate and managed memory.** Managed memory (the default) is named after
the harness, and AgentCore cannot re-attach an existing managed memory store to a
new harness. So when the harness has managed memory, Force Recreate stops before
deleting anything unless you choose what happens to that memory:

- Turn on **Provisioning Options ▸ Delete Managed Memory** to delete it with the
  harness. Its stored conversations and long-term memory are lost; the node waits
  until the harness and the memory are gone, then rebuilds with fresh managed memory.
- Or keep it: set **Memory Mode** to *Bring Your Own ARN* with the memory ARN the
  error message shows, and run Force Recreate again. The rebuilt harness uses the
  kept memory.

With BYO or disabled memory, Force Recreate keeps the memory store and proceeds. With a named endpoint, Force
Recreate runs two deletions and three builds, so expect it to take 15 to 20
minutes (about 18 minutes in our testing); without one, about 5.

> **Migrating from v0.1?** v0.2 is additive — existing workflows keep working.
> The one behavior change to know: memory now defaults to **Managed** for new
> placements (a populated Memory ARN is still honored as BYO; set Memory Mode =
> Disabled for the old no-memory behavior). Force Recreate now disassociates
> managed memory instead of deleting it, and the run-mode default model is
> Claude Sonnet 4.6.

> **Upgrading to 0.5.0?** Existing workflows keep working unchanged: their nodes
> stay on node version 2, and none of the new options is on until you add it.
> New placements use node version 3, where a blank **Model ID** or **System
> Prompt** uses AgentCore's managed defaults (the current recommended model and a
> task-oriented system prompt that AWS improves over time) instead of Claude
> Sonnet 4.6 and a one-line prompt. Set either field to pin it. One behaviour
> change: for the OpenAI provider, **API Base URL** is now honoured, so a value
> left in that field redirects calls and the API key to that URL.

## Examples

The `examples/` folder has importable workflows:

1. **`01-mcp-research-agent.json`** — Research agent using Exa search (remote MCP)
2. **`02-code-interpreter.json`** — Data analyst agent that writes and runs Python
3. **`03-multiturn-support.json`** — Webhook-triggered support agent with session persistence
4. **`04-multi-provider-switch.json`** — Bedrock on turn 1, Gemini via LiteLLM on turn 2, same session (v0.2)
5. **`05-oauth-invoke.json`** — Invoke an OAuth-protected harness with a Bearer token set on the AgentCore API credential (v0.2)
6. **`06-skills-agent.json`** — Agent loading AWS catalog + Git + S3 skills (v0.2)
7. **`07-inline-function-roundtrip.json`** — Inline function tool_use → compute result → send it back (v0.2)
8. **`08-vpc-filesystem.json`** — VPC harness with an EFS access-point mount (v0.2)
9. **`09-memory-isolation-test.json`** — Three-step check that memory persists across separate executions and that one actor never sees another's memory. Requires only the `agentCoreApi` credential; run the three webhooks in order and read the `pass` field from each verdict node.

Import any of them via **Workflows → Import from File** in n8n. The v0.2 examples
contain placeholder ARNs / IDs — replace them with your own.

### End-to-end templates

The `examples/templates/` folder has fuller workflows that show the agent working
alongside other n8n nodes in complete, importable automations:

- **`calculate-campaign-statistics-from-a-webhook.json`** — Webhook batch of numbers → code interpreter computes statistics in a microVM → n8n independently recomputes and labels the result → Slack.
- **`remember-each-customer-across-chat-sessions.json`** — Chat assistant with per-customer long-term memory, scoped by Actor ID. `agentCoreApi` only.
- **`add-long-term-memory-to-an-n8n-ai-agent.json`** — n8n's own AI Agent with this node attached as a tool, giving it memory that outlives the Simple Memory buffer.

If you publish one of these (or your own workflow) to the n8n template library,
run it through the pre-submission check first. Exporting from the n8n editor bakes
in your credential IDs and instance fingerprint, which must not appear in a public
template:

```bash
node scripts/check-template-export.mjs path/to/exported-workflow.json
```

## Local development

### Step 1 — Clone and install

```bash
git clone https://github.com/aws/n8n-nodes-agentcore.git
cd n8n-nodes-agentcore
npm install
```

### Step 2 — Build and test

```bash
npm run build
npm test
```

`npm run build` compiles TypeScript to `dist/` and copies the light and dark SVG icons. `npm
test` runs the unit suite (vitest); it is offline and needs no AWS credentials.

### Step 3 — Link into a local n8n instance

```bash
# from the repo root
npm link

# in the n8n custom directory
mkdir -p ~/.n8n/custom
cd ~/.n8n/custom
npm init -y           # if package.json doesn't already exist
npm link @aws/n8n-nodes-agentcore
```

### Step 4 — Start n8n

```bash
npx n8n start
```

Open `http://localhost:5678`. The **Amazon Bedrock AgentCore** node should appear in the node palette under the Development / Utility categories.

### Step 5 — Configure credentials and run an example

1. Add an **Amazon Bedrock AgentCore API** credential with your IAM access keys, region, and execution role ARN
2. **Workflows → Import from File** → select `examples/01-mcp-research-agent.json`
3. Attach the credential to the agent node
4. Click **Execute Workflow**

First run takes a few minutes (harness creation, about 4 minutes in our testing). Subsequent runs reuse the harness and return in seconds.

### Step 6 — Verify

Check that a harness was created in your AWS account:

```bash
aws bedrock-agentcore-control list-harnesses --region us-west-2
```

You should see `research_agent-<10 char id>` in `READY` state.

## Publishing

Releases are cut through the **Release** GitHub Actions workflow
(`.github/workflows/release.yml`), which publishes to npm via
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, with
provenance) behind a manual approval gate — no tokens.

### Cutting a release

1. Ensure CI is green and `CHANGELOG.md` has an entry for the new version.
2. **Actions → Release → Run workflow**, and pick the bump type (patch / minor / major / prerelease). The workflow bumps the version and opens a 3release/vX.Y.Z` pull request.
4. Review and merge that release PR into `main`.
5. Approve the `npm-publish` environment on the waiting run. The publish job then verifies the version on `main`, builds, publishes `@aws/n8n-nodes-agentcore` with provenance, tags `vX.Y.Z`, and creates the GitHub Release.

The package name `@aws/n8n-nodes-agentcore` matches n8n’s required
`@scope/n8n-nodes-*` convention, so n8n’s community node scanner will discover it.

> **First publish only:** trusted publishing can’t create a package that doesn’t
> exist yet, so the initial `0.1.0` is published manually with a token. Every
> release after that uses the workflow above.

### Discovery on n8n

n8n has no per-node registry in its docs. Unverified community nodes are
discovered as npm packages and installed on **self-hosted** n8n via
**Settings → Community Nodes** (or `npm install`) by package name.

Appearing in the in-editor nodes panel, and installing on **n8n Cloud**, both
require the node to be **verified** through the
[n8n Creator Portal](https://creators.n8n.io/nodes). n8n's verification requires
an MIT license and no runtime dependencies; this node is MIT-licensed, ships with
zero runtime dependencies, and **is verified**. It is listed at
[n8n.io/integrations/amazon-bedrock-agentcore](https://n8n.io/integrations/amazon-bedrock-agentcore/).

### Announce

- Post in the n8n community forum under **Show and Tell**
- Link to the GitHub repo, the npm package, and one of the example workflows

## Roadmap

|Version           |Capability                                                                                       |
|------------------|-------------------------------------------------------------------------------------------------|
|**v0.1**          |Run Agent, Invoke Existing, MCP / Browser / Code Interpreter / Gateway tools, sessions|
|**v0.2**          |Multi-provider models, managed memory, VPC, custom containers, filesystem mounts, skills, inline functions, versions & endpoints|
|**v0.4**          |OAuth Bearer Token moved to the credential, Add Tools / Add Skills toggles, AWS calls through n8n's HTTP helper, node `typeVersion` 2|
|**v0.5** (current)|Managed defaults (node `typeVersion` 3), allowed built-in tools, lifecycle hooks, truncation, tags, remote MCP IAM auth, cache usage, GovCloud (US-West)|
|**later**         |Streaming partial output to n8n's streaming UI, AgentCore connections, environment variables, inbound JWT authorizer, ExecuteCommand (shell) with Bearer, custom Browser/Code Interpreter resources, CloudFormation quick-create, Export to Code, Step Functions|

## Limitations

- **No shell ExecuteCommand.** `InvokeAgentRuntimeCommand` (root shell in the
  microVM, not scoped by `allowedTools`) is intentionally not exposed for
  security reasons.
- **OpenAI-via-Mantle without a key** uses the Bedrock provider with API Format
  `Responses`/`Chat Completions`; the SDK's `openAiModelConfig` requires an API
  key (Q1).
- **First run is slow.** Harness creation takes a few minutes (about 4 minutes in
  us-west-2 in November 2026, with or without managed memory); VPC mode can take
  longer. Subsequent runs reuse the harness and return in seconds.
- **Tag keys starting with `n8n-nodes-agentcore:` are reserved.** The node stores its
  config hash and the list of tags it applied under that prefix on the harness, so
  editor runs (which get no saved static data from n8n) can tell nothing changed.
  Don't edit or remove them; if they are missing the node updates the harness once
  and writes them again.
- **Workflow static data** holds the harness ARN. Renaming an agent creates a new
  harness; the old one remains in your account until manually deleted.
- **Inline functions are stateless across calls.** The tool-result round-trip is
  a two-node pattern (Tool Results field), not an in-node interactive pause.
- **Allowed Built-in Tools limits choice, not capability.** With Shell removed, an
  agent that has Code Interpreter can still run commands in the Code Interpreter
  sandbox.
- **Some settings cannot be reset by clearing them.** A cleared Model, System
  Prompt, Tools, Skills or limit sends nothing with the call, so the value stored
  on the harness (from its creation or last update) applies; AgentCore cannot
  clear those on update either. Clearing Truncation also keeps the last pinned
  strategy. Use Force Recreate to return to the managed defaults.
- **AgentCore connections (preview)** are not exposed yet; AWS documents them as a
  console option without an API field.

## Troubleshooting

| Symptom | Likely cause & fix |
|---|---|
| **The agent doesn't remember previous turns** | The **Session ID** was left blank, so each run is a new conversation (output shows `sessionSource: "generated"`). Set a stable Session ID and reuse it across runs. See [Memory & sessions](#memory--sessions). |
| **`AccessDenied` / `not authorized to perform` on the first run** | Either the **Bedrock model isn't enabled** (Bedrock console → Model access), or the **execution role is missing a scoped action** for the feature you used (e.g. `bedrock-mantle:CreateInference` for Mantle models, token-vault read for OpenAI/Gemini keys, `InvokeGateway` for gateways). See [IAM setup](#iam-setup). |
| **First run takes several minutes** | Expected — the node is creating the harness on first use (about 4 minutes in our testing, longer in VPC mode). The node waits up to 10 minutes. Subsequent runs reuse it and return in a few seconds. |
| **"Harness … did not reach READY within …" on a VPC harness** | VPC harness creation is slow (ENI provisioning in your subnets). The node now waits up to 10 minutes; if you still see this, the harness is often **still creating** — re-run the node shortly and it will find the now-READY harness and invoke it. A *persistent* failure (or `CREATE_FAILED`) usually means the managed container image could not be pulled: check that the **VPC endpoints** exist (`ecr.dkr` + `ecr.api` interface, `s3` gateway) and that the **execution role has private-ECR pull permissions** on `repository/harness-*`. See [IAM setup](#iam-setup). |
| **OpenAI / Gemini model errors about a missing key** | Direct OpenAI/Gemini require an **API Key ARN** (a token-vault credential provider) in Model Options. To use OpenAI-style models without a key, pick the **Bedrock** provider with API Format `Responses`/`Chat Completions` and a Mantle model id. |
| **Two "Amazon Bedrock AgentCore" nodes in the palette** | A leftover/older install. Remove the stale package from `~/.n8n/nodes` (or `~/.n8n/custom`), then fully restart n8n and open a fresh browser tab. |
| **OAuth invoke returns 401 / Unauthorized** | The harness needs an **inbound JWT authorizer** configured, and the Bearer Token must be a valid, unexpired JWT from that IdP whose `aud`/`client_id`/scopes satisfy the authorizer. See [OAuth Bearer invoke](#oauth-bearer-invoke). |
| **"The provided model identifier is invalid"** | Bedrock does not offer that model ID to your account in that Region (access not enabled, a typo, or a model still rolling out). Check it in the Bedrock console for the Region, and use a cross-Region profile ID such as `us.` or `global.` where the model requires one. |
| **Invoking an endpoint fails right after creating it, or a run takes minutes after changing Endpoint Name / Target Version** | Each endpoint build takes about 4 minutes. The node waits for `READY`; if it reports the endpoint is still building after 10 minutes, run the workflow again. |
| **"Force Recreate stopped before deleting anything: harness … has managed memory"** | The rebuilt harness cannot reuse the managed memory's name while it exists. Turn on **Delete Managed Memory** (its contents are deleted), or keep it by switching Memory Mode to *Bring Your Own ARN* with the ARN in the message. See [Versions & endpoints](#versions--endpoints). |
| **"Force Recreate cannot delete harness … named endpoints this node does not manage"** | The harness has endpoints created outside this node. Delete them (the message includes the command) if they are no longer needed, then run again. |
| **Run ends with `stopReason: "hook_stopped"`** | A lifecycle hook denied the invocation or a tool result. The output `hookEvents` names the hook and its reason. |
| **Run ends with `stopReason: "guardrail_intervened"`** | An Amazon Bedrock Guardrail in Model Options blocked the input or output. |
| **Changed config but the agent behaves the same** | Model, system prompt, tools, skills and limits are sent with each call, so a change applies on the next run without a new `harness.version`; check `harness.model` and `allowedTools` in the output. If you *cleared* one of them, the value stored on the harness applies (use Force Recreate). Memory, network, container, truncation and hook changes update the harness and increment `harness.version`. |
| **Node not in the palette after install** | Fully restart the n8n process (not just reload the browser) and open a fresh/incognito tab — n8n caches the node palette and icons. |

## Getting help and contributing

- **Bug reports and feature requests:** [open an issue](https://github.com/aws/n8n-nodes-agentcore/issues)
- **Security issues:** please do not open a public issue. See [SECURITY.md](./SECURITY.md) for the disclosure process.
- **Contributing:** see [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines, development setup, and the Developer Certificate of Origin process.
- **Code of Conduct:** this project adheres to the [Amazon Open Source Code of Conduct](./CODE_OF_CONDUCT.md).

## Support

This is a community-maintained project. Maintainers respond to GitHub issues
on a best-effort basis. For production support of Amazon Bedrock AgentCore
itself, please use [AWS Support](https://aws.amazon.com/support).

## Trademarks

Amazon Web Services, AWS, and Amazon Bedrock are trademarks of Amazon.com, Inc.
or its affiliates. n8n is a trademark of n8n GmbH. All other trademarks are
the property of their respective owners. Use of these names does not imply
endorsement.

## License

MIT