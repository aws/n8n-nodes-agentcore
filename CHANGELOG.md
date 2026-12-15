# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.1] - 2026-12-14

### Changed

- **n8n verification review.** The codex `nodeVersion` now matches the node version
  (`3.0`), and the node and credential icons use the themed `{ light, dark }` form
  (`agentcore.svg` / `agentcore.dark.svg`). The dark variant keeps the same artwork:
  the white glyph on the AWS teal tile reads on both backgrounds.

## [0.5.0] - 2026-12-11

### Fixed (0.5.0)

- **Changing the system prompt, model, tools, skills or limits no longer rebuilds
  the harness.** These are InvokeHarness overrides in AgentCore ("reusable
  configuration on the harness, overrides at invocation time"), so Run Agent now
  sends them with every call, and editing them takes effect on the next run in
  seconds instead of waiting about 4 minutes for an UpdateHarness. Only settings
  that cannot be overridden per call (memory, network and filesystem, custom
  container, truncation, lifecycle hooks) update the harness. Clearing one of the
  per-call fields sends nothing, so the value stored on the harness applies;
  UpdateHarness cannot clear the model, system prompt or limits either, so use
  Force Recreate for a full reset (unchanged from 0.4.x). When the node manages a
  named endpoint (Endpoint Name set), every change still updates the harness so the
  published version captures it. Existing workflows are adopted without an update.
  The output's `harness.model` and tool counts now report what the run used.
  **This applies to node version 2 workflows too, and it means the configuration
  stored on the harness goes stale:** after an edit, the AWS console, other callers,
  and Invoke Existing without overrides still see the model, prompt and tools the
  harness was created with (or last updated with). This node's own runs always use
  the current values. Use Force Recreate to write the current configuration to the
  harness.

- **Every run from the editor updated the harness, which took about 4 minutes and
  bumped its version each time.** n8n does not save workflow static data for manual
  (editor) executions, so each editor run found the harness by name, did not know
  its stored configuration, and forced an UpdateHarness. This has been in the node
  since v0.1; it became painful once each harness update turned into a snapshot
  build of several minutes. The node now keeps its state on the harness itself as
  three tags (`n8n-nodes-agentcore:config-hash`, `n8n-nodes-agentcore:manages-hooks`,
  `n8n-nodes-agentcore:tag-keys`), so an unchanged editor re-run makes no update, and
  changing per-invocation settings (allowed tools, prompt, session) or tags returns
  in seconds. Reading and writing these tags is best effort: without
  `bedrock-agentcore:ListTagsForResource` / `TagResource` the node falls back to the
  old behaviour of one update per editor run. Tag keys starting with
  `n8n-nodes-agentcore:` are now reserved and rejected in the Tags field. Upgrading
  is not write-free: the first run of an existing workflow after upgrading writes
  these tags to its harness (two TagResource calls), and adopting a harness calls
  ListTagsForResource, so grant `bedrock-agentcore:ListTagsForResource` and
  `TagResource` on the harness. Both calls are best effort and never fail a run.

- **Named endpoints were rebuilt on every run and could be invoked before they were
  ready.** Each endpoint create or update runs its own snapshot build (about 4
  minutes), and the node called UpdateHarnessEndpoint on every execution even when
  nothing had changed, then invoked without waiting. The node now leaves an endpoint
  that already matches alone, waits for READY after a create or update (and for an
  endpoint a previous run left building), and reports `CREATE_FAILED` /
  `UPDATE_FAILED` with the service reason. New endpoints get the node's Tags, since
  endpoints do not inherit harness tags.
- **Force Recreate failed when the harness had a named endpoint.** AgentCore will not
  delete a harness that still has named endpoints, and the node ignored the delete
  error, then hit a name conflict on create. Force Recreate now deletes the endpoint
  the node manages (waiting for any build to finish, since a building endpoint cannot
  be deleted), deletes the harness, waits until it is gone, and creates it again. If
  the harness has named endpoints the node does not manage, Force Recreate stops and
  names them instead of deleting someone else's endpoint. Verified against the live
  service, including Force Recreate while the endpoint was rebuilding.
- **Force Recreate failed with managed memory, the default.** The node kept the
  managed memory store when it deleted the harness (so stored conversations are not
  lost), but managed memory is named after the harness, so the rebuilt harness hit
  "Memory with name ... already exists" and ended in `CREATE_FAILED`. AgentCore
  ignores a managed memory ARN on create, so the store cannot be re-attached as
  managed. Force Recreate now stops before deleting anything in that case and names
  both ways out: turn on the new **Delete Managed Memory** option (the memory and
  its contents are deleted with the harness, and the node waits until both are gone
  before rebuilding), or keep the memory by switching Memory Mode to Bring Your Own
  ARN with the memory ARN shown. With BYO or disabled memory there is no collision
  and the memory is kept.
- **AWS GovCloud (US-West)** is now in the Region list, and harness and execution
  role ARNs in the `aws-us-gov` partition are accepted. Harness is available there
  per the AgentCore Regions page; not tested against a GovCloud account.
- **Allowed Built-in Tools now starts with every built-in ticked**, so adding the
  option without changing it no longer removes all built-in tools. **MCP IAM Service**
  defaults to `lambda`. **Max Tokens** help now describes it as a budget for the whole
  invocation rather than "output tokens".
- **Memory Strategies and Event Expiry could not be found with default memory.** Both
  were shown only after Memory Mode was also added and set to Managed, although
  Managed is the default, so a user relying on the default never saw them in Add
  Option. They are now always available and apply to managed memory.
  `test/ux.test.ts` now fails if any collection option is gated on a sibling option.

### Changed

- **New node placements use AgentCore's managed defaults** (node `typeVersion` 3).
  Version 3 leaves a blank Model ID or System Prompt out of the request, so the harness
  applies AgentCore's current recommended model and its managed, task-oriented system
  prompt, both of which AWS improves over time. Earlier releases always filled in
  Claude Sonnet 4.6 and the one-line prompt "You are a helpful AI assistant.", which
  replaced those defaults. Existing workflows keep node version 2 and keep those
  pinned defaults; set a Model ID or System Prompt to pin either one. Clearing a System Prompt
  that was previously set does not restore the managed prompt on an existing harness
  (UpdateHarness keeps the stored value); use Force Recreate.

### Fixed

- **Gateway tools with OAuth outbound auth failed on every invocation** (#111). The
  node sent `outboundAuth.oauth.oauthCredentialProvider.credentialProviderName`, but
  `oauth` is an `OAuthCredentialProvider` with a required `providerArn` and required
  `scopes`, so the service rejected the request with `providerArn must not be null`.
  The Gateway tool now asks for the **OAuth Credential Provider ARN** and at least one
  scope, and sends `{ oauth: { providerArn, scopes } }`. A provider ARN saved in the
  old name field is still read; a saved name gets an error explaining that the ARN is
  needed. Verified against the live service. Covered by `test/tools.test.ts`.
- **OpenAI could be sent an invalid API Format.** The API Format option defaults to
  Bedrock's `converse_stream`, which was passed through for OpenAI, where only
  `responses` and `chat_completions` are valid. It is no longer sent for OpenAI, so
  the service default (`responses`) applies. Covered by `test/model.test.ts`.
- **API Base URL now works for OpenAI.** `openAiModelConfig.apiBase` routes a direct
  OpenAI call through an OpenAI-compatible gateway or proxy. The field was labelled
  "LiteLLM only" and dropped for OpenAI.
- **Docs corrected against the current AgentCore harness documentation.** First-run
  provisioning takes a few minutes (measured at about 4 minutes in us-west-2, with or
  without managed memory), not ~30 seconds. Web search is a Gateway connector
  attached as a Gateway tool, not a pending `agentcore_web_search` type. The Tool
  Results help no longer says the tool-use message must be rebuilt, since the
  harness resumes from session state. `examples/07` now checks `stopReason` before
  running the inline function, because a lifecycle hook can deny a tool request that
  already appeared in `toolUses`.
- **`usage` and `latencyMs` reported only the last model call.** The harness emits one
  `metadata` event per model call, so a run that uses tools emits several, and each
  one overwrote the previous. A run with a single tool call reported 1,789 input / 12
  output tokens instead of the 3,509 / 46 it consumed. Usage and latency are now summed
  across every `metadata` event in the stream. Covered by `test/stream.test.ts`.
- **A harness stayed in its VPC after the credential was switched back to Public.**
  `UpdateHarness` treats an omitted field as "keep the stored value", and the update
  payload omitted `environment` whenever nothing was configured, so a harness created
  in VPC mode kept running in that VPC indefinitely. The harness version incremented
  on every run while `networkMode` never changed. The update path now always states
  the environment, including an explicit `PUBLIC` when the credential asks for no
  VPC. `CreateHarness` still omits the field, where omission correctly means "use the
  service default". Covered by `test/environment.test.ts`.
- **"Agent Name is required" when Harness ARN held an expression.** `displayOptions`
  matches the raw parameter value, so an expression such as
  `{{ $json.harnessArn }}` is not `''` and the Agent Name field is hidden, but n8n's
  pre-flight validator still enforced `required: true` and blocked the workflow with
  a message about a field the user could not see. Agent Name is now validated inside
  the Run Agent path, which is the only path that reads it, with a message that names
  both ways to resolve it.
- **Sticky-note layout in every template.** Node name labels render wider than the
  node icon, so nodes near a sticky edge pushed their labels outside the group, and
  nodes placed too high covered the sticky's own text. n8n's template review
  reported both. Every workflow is relaid out with the node row below each sticky's
  measured text and margins wide enough for labels.
- **The chat templates returned an empty reply.** At `typeVersion` 1.1 with
  `public: false` the Chat Trigger has no `responseMode`, so it answered the browser
  as soon as the message arrived and the agent's reply never reached the chat panel.
  `add-long-term-memory-to-an-n8n-ai-agent` and
  `remember-each-customer-across-chat-sessions` now use `typeVersion` 1.4 with
  `responseMode: lastNode`, matching the multi-agent template.

### Added

- **Allowed Built-in Tools** (#112). Restricts the managed built-in tools (shell,
  read, write, edit, todo_write, retrieve_context, subagent, web_fetch), which AWS
  can extend and which add about 3,000 input tokens per model call. Tools
  configured on the node always stay available: a restricted `allowedTools` list
  disables every tool it does not name, and a plain name only matches built-ins,
  so the node adds each configured tool as `@<tool name>` (verified live). Sent
  per invocation in both modes and never written to the harness, so changing it
  is instant. **Additional Tool Selectors** narrows an MCP server or Gateway to
  some of its tools. Selecting no built-ins sends `[]`, which the service treats
  as no built-in tools.
- **Truncation** (#112): pin `none`, `sliding_window`, or
  `summarization` (with ratio, preserved messages, and summary prompt) instead of
  the managed default.
- **Tags** (#112): set on harness creation (AgentCore copies them to the managed
  runtime and memory) and kept in sync afterwards with TagResource /
  UntagResource, without a harness update. Tags set outside n8n are not removed.
- **IAM (SigV4) outbound auth for remote MCP servers** (#112):
  `remoteMcp.outboundAuth.awsIam { service, region? }`, so the harness signs MCP
  calls with its execution role.
- **Prompt-cache usage** (#112): `usage.cacheReadInputTokens` and
  `usage.cacheWriteInputTokens`, summed across model calls, when the model reports
  them.

- **Lifecycle hooks** (Provisioning Options). Up to 20 hooks at four points in the
  agent loop (before invocation, before a tool call, after a tool call, after
  invocation), each targeting a Lambda function (returns allow or deny), an SNS topic,
  or an EventBridge bus (notifications). Lambda timeout (1 to 900 seconds) and failure
  mode are configurable. Names, ARNs, and limits are validated before any AWS call.
  On update the configured list replaces the harness hooks; clearing the field removes
  only hooks the node set, so hooks configured outside n8n are kept. Verified against
  the live service for all four events and all three target types, including each
  documented Lambda deny behaviour.
- **Lifecycle hook events in the output**: `hookEvents` lists each hook that fired
  (`name`, `type`, and for Lambda hooks `decision` and `reason`), and
  `stopReason: "hook_stopped"` is passed through when a hook stops the run. Useful
  with harnesses whose hooks are configured outside n8n.
- **Output shows what was applied** (#112): `allowedTools` (the effective list sent
  with the invocation), `tags` (Run Agent), and `harness.truncation`.
  `harness.builtInToolsAvailable` is `false` when the list leaves out every
  built-in tool.

Existing workflows are unaffected: the new fields are hashed only when set, so a
workflow that does not use them keeps its configuration hash and issues no
`UpdateHarness`. Covered by `test/harnessOptions.test.ts`, `test/tools.test.ts`,
`test/stream.test.ts`, and the new node-level `test/node.test.ts`, which drives
`execute()` against an in-memory AgentCore and checks which request each option
lands on.

- **The node now identifies itself on every AgentCore request.** Requests carry
  `User-Agent: n8n-nodes-agentcore` and the same value in `x-amz-user-agent`, so
  harness usage that originates in n8n is distinguishable from usage by the AWS SDK,
  the AgentCore CLI, or the console. This package is SDK-free, so before this change
  its traffic was indistinguishable from any other hand-rolled SigV4 caller and
  arrived carrying only the HTTP layer's own default agent. The value is a fixed
  string: no additional request is made, no third party is contacted, and no
  workflow, prompt, credential, or end-user data is included. Signing matches the
  AWS SDK: `x-amz-user-agent` is part of the SigV4 signed header set, and
  `User-Agent` is added after signing because the SDK lists it in
  `ALWAYS_UNSIGNABLE_HEADERS`. This covers all four request paths: control plane,
  SigV4 invoke, OAuth Bearer invoke, and the credential's Test request. Covered by
  `test/userAgent.test.ts`.
- **`examples/templates/build-a-multi-agent-support-team-with-shared-customer-memory.json`**
  — a triage agent routes each question to one of three specialists. All four run
  on one harness with tools granted per invocation, and share one memory per
  customer scoped by Actor ID.
- **`scripts/check-sticky-fit.mjs`** — checks sticky notes against how current n8n
  renders them: content that clips, nodes covering sticky text, node name labels
  spilling outside their group, sticky overlaps, and unused empty space.
- **End-to-end templates** in `examples/templates/`: a chat assistant with
  per-customer long-term memory, a webhook-driven statistics workflow that
  computes in the code interpreter and independently verifies the result in n8n,
  and n8n's own AI Agent with this node attached as a tool for memory that
  outlives the Simple Memory buffer.
- **`examples/09-memory-isolation-test.json`** — a three-step verification
  workflow for the memory guarantees: that memory persists across separate
  executions, and that one actor never sees another actor's memory. Uses only the
  `agentCoreApi` credential.
- **`scripts/check-template-export.mjs`** — pre-submission check for a workflow
  exported from the n8n editor. Reports real credential IDs and names, instance
  fingerprints, pinned run data, AWS account IDs, ARNs, access keys and secret
  keys, emails, JWTs, private keys, long hex secrets, and Slack, OpenAI,
  Anthropic, GitHub, GitLab and Google tokens, so none of it reaches a public
  template submission.

### Changed

- **The harness summary no longer implies an agent has no tools.** `toolCount` counts
  the tools the node configured, but every harness session also has the built-in
  shell and file editor inside its microVM, so a run could report `toolCount: 0`
  alongside `toolUses` entries for the shell. The summary now also reports
  `configuredToolCount` and `builtInToolsAvailable`. `toolCount` is retained so
  existing workflows keep working. Reported by n8n partner engineering.
- **Corrected the `iam:PassRole` guidance in the README and spec.** Both stated it
  was not required. That holds for the harness API itself, but `CreateHarness`
  provisions an AgentCore Runtime, a runtime endpoint, a memory store and a workload
  identity, and IAM authorizes each against its own resource type, so a first run in
  a fresh account can need `iam:PassRole` plus `CreateAgentRuntime`,
  `CreateAgentRuntimeEndpoint`, `iam:CreateServiceLinkedRole` and
  `CreateWorkloadIdentity`. Reported by n8n partner engineering.
- **Region dropdown now lists every AgentCore harness Region.** The credential
  offered only four (`us-east-1`, `us-west-2`, `ap-southeast-2`, `eu-central-1`)
  while harness is available in 15, so customers in Regions such as Europe
  (Ireland) could not select their Region even though the service supported it.
  The Region value is only interpolated into the API hostname and was never
  validated against that list, so the restriction was UI-only. Added Ohio,
  Ireland, London, Paris, Stockholm, Mumbai, Singapore, Tokyo, Seoul, Canada
  (Central), and Sao Paulo. Milan, Spain, Malaysia, Thailand and GovCloud stay out
  deliberately: they run other AgentCore capabilities but not harness. The field
  description now points at the AgentCore Regions documentation, since Regions are
  added over time.
- **VPC guidance corrected: VPC endpoints, not a NAT gateway.** AgentCore changed
  how a VPC-mode harness pulls its managed container. It now comes from a
  **private ECR repository in the harness Region** rather than ECR Public, so the
  subnets need **no internet access**. Create VPC endpoints instead: interface
  endpoints for `ecr.dkr` and `ecr.api`, a gateway endpoint for `s3`, and an
  interface endpoint for `bedrock-runtime` if the agent calls Bedrock. The
  execution role also needs private-ECR pull permissions on
  `repository/harness-*`. The previous guidance (route `0.0.0.0/0` to a NAT
  gateway because ECR Public has no VPC endpoint) is no longer correct and would
  produce a VPC that both costs more and still fails to start sessions. Updated
  the **VPC Subnet IDs** credential field description, the README VPC
  requirements and troubleshooting rows, the feature-to-IAM table, and
  `docs/SPEC.md`.
- **Install and discovery docs** now state that the node is verified and works on
  n8n Cloud as well as self-hosted, and link to the listing at
  [n8n.io/integrations/amazon-bedrock-agentcore](https://n8n.io/integrations/amazon-bedrock-agentcore/).
  The README and QUICKSTART previously said verification was in progress and that
  a self-hosted instance was required.
- **QUICKSTART** no longer hardcodes the supported Region list, which can drift;
  it links to the AgentCore Regions documentation instead.
- **AGENTS.md** repo layout, node version, and roadmap brought up to date. The
  layout omitted `examples/templates/`, `scripts/`, `docs/QUICKSTART.md`, and
  `examples/09`; the node version was documented as `1` when it is `2`; and the
  roadmap listed shipped v0.2 and v0.4 features as future work. Adds the n8n
  Creator hub conventions that workflows under `examples/templates/` must follow.
- **README roadmap** marked v0.2 as current at version 0.4.1; it now reflects
  v0.4.
- **npm package description** now says the node is verified, and `verified` was
  added to `keywords`. npm always publishes `README.md` regardless of the `files`
  field, so this release is what surfaces the verified status on the npm page.
- **Three capability claims corrected in the README comparison table and feature
  list.** All three described behaviour the node does not have. (1) "Session length:
  up to 8 hours" cited a limit that belongs to other resources: `maxLifetime` on
  `LifecycleConfiguration` is the AgentCore *Runtime* instance lifetime, and the
  28800-second ceiling on `SessionConfiguration.sessionTimeoutInSeconds` is for MCP
  *Gateway* sessions. The only duration this node sends is the per-invocation
  `timeoutSeconds` (default 600), so no user could reach eight hours through it.
  (2) "Streaming responses" was listed as a shipped feature, but `consumeStream()`
  accumulates the event stream and returns a completed result; the node never calls
  n8n's `sendChunk`, so nothing streams to the UI. Renamed to "Structured
  responses", which is what it delivers, and moved streaming to the `later` roadmap
  row. (3) "Firecracker microVM per session" named a hypervisor that AWS public
  documentation does not, so the table and `docs/SPEC.md` now say "isolated microVM"
  as the AgentCore docs do. Follows the same class of error as the AI Agent
  comparison corrected in the previous entry.

## [0.4.0] - 2026-07-27

### Changed

- **OAuth Bearer Token moved to the credential.** The bearer JWT is now an
  optional password field on the Amazon Bedrock AgentCore API credential
  instead of a node input field, so the secret is stored in the credential
  vault and never appears in node input or the workflow execution log. Set
  Authentication to OAuth Bearer Token on the node and enter the JWT on the
  credential. **Breaking for OAuth workflows:** re-enter any bearer token on the
  credential; it can no longer be bound per-execution from an upstream node.
- **Node `typeVersion` bumped 1 → 2.** The Bearer Token node field was removed,
  so existing node placements keep their v1 field set; re-add or re-save the
  node to pick up v2 (Add Tools / Add Skills toggles, OAuth via credential).
- **AWS calls now go through n8n's HTTP request helper** (`this.helpers.httpRequest`)
  instead of the global `fetch`, so requests honor n8n's proxy, logging, and
  auditing. SigV4 signing is unchanged.

### Added

- **Add Tools / Add Skills toggles.** The Tools and Skills sections are hidden
  until you turn on the respective toggle, keeping the node compact.

### Removed

- **Node-level credential test.** The credential validates itself (its own
  `test` request + `authenticate` signer), so the duplicate node test method was
  removed.

## [0.2.0] - 2026-06-24

### Added

- **Multi-provider models** — Model Provider selector for Amazon Bedrock (native),
  OpenAI, Google Gemini, and LiteLLM, with per-invocation switching. New Model
  Options for API Key ARN, API Base URL, API Format, temperature, top-p, top-k,
  per-model max tokens, and JSON additional params.
- **Managed memory auto-provisioning** — Memory Mode selector (Managed / Bring
  Your Own ARN / Disabled). Managed memory exposes strategies (Semantic,
  Summarization, User Preference, Episodic) and event expiry. A populated Memory
  ARN is always honored as BYO for v0.1 compatibility.
- **VPC networking** — Network Mode, subnets, and security groups on the
  credential, threaded into the harness `environment` for auto-provisioned
  harnesses.
- **Custom containers** — Container Image URI (linux/arm64 ECR) wired to the
  harness `environmentArtifact`.
- **Filesystem mounts** — session storage (no VPC), EFS access point, and S3
  Files access point (both VPC-only, validated client-side).
- **Skills** — AWS curated catalog (glob patterns), Git (HTTPS, optional auth),
  S3, and filesystem-path sources, settable per-harness or per-invocation.
- **Inline functions** — new tool type; the node surfaces `stopReason: tool_use`
  with parsed tool inputs and a Tool Results field to send results back over the
  same session.
- **OAuth Bearer invoke** — Authentication selector with an operation-level
  Bearer Token field. Uses a raw HTTPS request and an event-stream decoder
  (`@smithy/core/event-streams`) because the AWS SDK cannot Bearer-auth
  InvokeHarness. Control-plane calls remain SigV4.
- **Versioning & endpoints** — opt-in List Versions, create/update a named
  endpoint pinned to a target version, and an Endpoint (Qualifier) field to
  invoke a specific endpoint.

### Changed

- Bumped `@aws-sdk/client-bedrock-agentcore` and
  `@aws-sdk/client-bedrock-agentcore-control` to `^3.1071.0` (adds GA harness
  endpoint/version commands, managed memory, and AWS skills). No new packages.
- Run-mode default model is now `global.anthropic.claude-sonnet-4-6`.
- Force Recreate disassociates managed memory (`deleteManagedMemory=false`)
  instead of cascade-deleting it.
- Config-drift hash extended to cover model union, memory, skills, environment,
  and container so changes to any of them trigger an UpdateHarness.
- Harness-ready polling timeout raised from 180s to 600s. VPC harness creation
  (network-interface provisioning + container pull through the NAT) can take
  several minutes; the shorter timeout reported a misleading "did not reach
  READY" error on harnesses that were still creating.

### Migration

- Memory now defaults to Managed for new placements and v0.1 workflows re-saved
  without a Memory ARN. A populated Memory ARN is still honored as BYO; set
  Memory Mode = Disabled for the old no-memory behavior. Force Recreate
  disassociates managed memory instead of deleting it. Run-mode default model is
  now Claude Sonnet 4.6.

## [0.1.0] - YYYY-MM-DD

### Added

- Initial release of `n8n-nodes-agentcore`
- `AgentCoreHarness` node with two operations:
  - **Run Agent**: auto-provisions an AgentCore harness on first execution,
    reuses it across subsequent runs, and updates it when configuration changes.
  - **Invoke Existing harness**: invokes a harness deployed outside n8n (CLI,
    CloudFormation, console).
- `AgentCoreApi` credential type with AWS access keys, region selector,
  execution role ARN, and optional session token for STS temporary credentials.
- Inline tool configuration for AgentCore Browser, Code Interpreter, Gateway,
  and remote MCP servers.
- Streaming response handling with tool-use trace, token usage, and latency
  metadata surfaced in node output.
- Session ID handling with deterministic extension for short user-supplied
  session keys, enabling multi-turn conversation support.
- Three importable example workflows: MCP research agent, Code Interpreter
  data analysis, webhook-triggered multi-turn support agent.

### Known limitations

- Supported regions are us-east-1, us-west-2, ap-southeast-2, eu-central-1.
- Inline n8n functions as tools are not supported in v0.1 (planned for v0.2).
- Memory is BYO-ARN; automatic memory provisioning is planned for v0.3.
- Custom container images are not supported in v0.1 (planned for v0.4).