/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import type { INodeProperties } from 'n8n-workflow';
import { toolsField } from './Common';

/**
 * Single-operation field set for the Amazon Bedrock AgentCore node.
 *
 * The **Harness ARN** field is the mode discriminator:
 *   - blank  -> Run Agent: ListHarnesses -> CreateHarness on miss ->
 *               UpdateHarness when a deploy-time setting changes -> InvokeHarness
 *               with model / prompt / tools / skills / limits as per-call
 *               overrides, keyed by Agent Name
 *               and cached in workflow static data.
 *   - filled -> Invoke Existing: InvokeHarness directly against the given ARN.
 *               Every visible config field (Model, System Prompt, Tools, Skills,
 *               limits, Actor ID) is applied as a per-invocation override.
 *
 * Fields that only make sense when the node owns the harness lifecycle
 * (Agent Name, Provisioning Options) are hidden once an ARN is present.
 *
 * v0.2 additions: multi-provider models, managed memory, VPC + filesystem +
 * custom container, skills, inline-function tool-result round-trip, OAuth Bearer
 * invoke, and opt-in version/endpoint management.
 */

// Visible only in Run Agent mode (Harness ARN blank).
const RUN_ONLY = { show: { harnessArn: [''] } };

export const harnessFields: INodeProperties[] = [
	{
		displayName: 'Harness ARN',
		name: 'harnessArn',
		type: 'string',
		default: '',
		placeholder: 'arn:aws:bedrock-agentcore:us-west-2:123456789012:harness/MyAgent-abc123',
		description:
			'Leave blank to run an agent the node provisions and reuses for you (keyed by Agent Name). Provide the ARN of a harness created outside n8n (CLI, console, CloudFormation, Terraform) to invoke it directly — in that case the Model, System Prompt, Tools, Skills, limits, and Actor ID fields below are applied as per-invocation overrides.',
	},
	{
		displayName: 'Agent Name',
		name: 'agentName',
		type: 'string',
		default: '',
		// Not `required`. `displayOptions` matches the raw parameter value, so an
		// expression in Harness ARN does not equal '' and the field is hidden — but
		// n8n's pre-flight validator still enforced `required`, telling the user to
		// fill a field the UI had hidden. runAgent() validates it instead, which is
		// the only path that uses it.
		displayOptions: RUN_ONLY,
		placeholder: 'my_research_agent',
		description:
			'A name for this agent. Letters, numbers, and underscores only (max 40). The harness is created automatically on the first run and reused thereafter — this is the cache key, so renaming creates a new harness. Hidden when a harness ARN is provided.',
	},

	// ----- Model -----
	{
		displayName: 'Model Provider',
		name: 'modelProvider',
		type: 'options',
		default: 'bedrock',
		options: [
			{ name: 'Amazon Bedrock', value: 'bedrock' },
			{ name: 'OpenAI', value: 'openai' },
			{ name: 'Google Gemini', value: 'gemini' },
			{ name: 'LiteLLM', value: 'litellm' },
		],
		description:
			'Model provider. Bedrock is native (no API key). OpenAI and Gemini call the provider directly and require an API Key ARN. LiteLLM reaches any LiteLLM-supported provider. To call OpenAI models through Bedrock Mantle without an API key, pick Bedrock and set API Format to Responses or Chat Completions with a Mantle model ID. Switchable per invocation.',
	},
	{
		displayName: 'Model ID',
		name: 'modelId',
		type: 'string',
		default: '',
		placeholder: 'global.anthropic.claude-sonnet-4-6',
		description:
			'Model ID. Bedrock: e.g. global.anthropic.claude-sonnet-4-6. OpenAI: e.g. gpt-5.4. Gemini: e.g. gemini-2.5-pro. LiteLLM: provider-prefixed, e.g. gemini/gemini-2.5-pro. Leave blank in Run Agent mode to use the current AgentCore recommended model, which AWS updates over time; set a model ID to keep it fixed (node version 2 placements default to Claude Sonnet 4.6). When a harness ARN is set, overrides the harness model for this invocation only — leave blank to use the harness model as-is.',
	},
	{
		displayName: 'Model Options',
		name: 'modelOptions',
		type: 'collection',
		placeholder: 'Add Model Option',
		default: {},
		options: [
			{
				displayName: 'Additional Params (JSON)',
				name: 'additionalParams',
				type: 'json',
				default: '',
				placeholder: '{ "reasoning": { "effort": "high" } }',
				description:
					'Bedrock/OpenAI/LiteLLM only. Provider-specific parameters passed through unchanged. Security note: these can alter endpoint routing and credentials — validate before exposing this node to untrusted callers.',
			},
			{
				displayName: 'API Base URL',
				name: 'apiBase',
				type: 'string',
				default: '',
				placeholder: 'https://my-openai-proxy.example.com/v1',
				description:
					'OpenAI and LiteLLM only. Custom endpoint URL for an OpenAI-compatible gateway, proxy, or self-hosted endpoint. For OpenAI the harness sends the API key to this endpoint, so use only trusted endpoints.',
			},
			{
				displayName: 'API Format',
				name: 'apiFormat',
				type: 'options',
				default: 'converse_stream',
				options: [
					{ name: 'Converse Stream (Bedrock Default)', value: 'converse_stream' },
					{ name: 'Responses', value: 'responses' },
					{ name: 'Chat Completions', value: 'chat_completions' },
				],
				description:
					'Bedrock/OpenAI only. For Bedrock, Responses/Chat Completions route through the Bedrock Mantle endpoint (enables OpenAI-compatible and Mantle models with no API key). For OpenAI direct, choose Responses (default) or Chat Completions; Converse Stream is Bedrock-only and is not sent for OpenAI.',
			},
			{
				displayName: 'API Key ARN',
				name: 'apiKeyArn',
				type: 'string',
				typeOptions: { password: true },
				default: '',
				placeholder:
					'arn:aws:bedrock-agentcore:us-west-2:123456789012:token-vault/default/apikeycredentialprovider/my-key',
				description:
					'AgentCore Identity API key credential provider ARN. Required for OpenAI and Gemini; optional for LiteLLM (API-key providers) and unused for Bedrock.',
			},
			{
				displayName: 'Model Max Tokens',
				name: 'modelMaxTokens',
				type: 'number',
				default: 4096,
				description: 'Per-iteration max output tokens passed to the model provider',
			},
			{
				displayName: 'Temperature',
				name: 'temperature',
				type: 'number',
				default: 1,
				typeOptions: { minValue: 0, maxValue: 2, numberPrecision: 2 },
				description: 'Sampling temperature (0.0–2.0)',
			},
			{
				displayName: 'Top K',
				name: 'topK',
				type: 'number',
				default: 40,
				typeOptions: { minValue: 0, maxValue: 500 },
				description: 'Gemini only. Top-K sampling (0–500).',
			},
			{
				displayName: 'Top P',
				name: 'topP',
				type: 'number',
				default: 1,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				description: 'Nucleus sampling probability (0.0–1.0)',
			},
		],
	},

	{
		displayName: 'System Prompt',
		name: 'systemPrompt',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		description:
			'Instructions that define how the agent behaves. Leave blank in Run Agent mode to use the managed AgentCore task-oriented system prompt, which AWS improves over time (node version 2 placements use a one-line generic prompt). In Run Agent mode it is sent with every call, so editing it takes effect on the next run without a harness update; clearing it after the harness exists falls back to the prompt stored on the harness (use Force Recreate to return to the managed prompt). When a harness ARN is set, this overrides the harness system prompt for this invocation only — leave blank to use the harness prompt as-is.',
	},
	{
		displayName: 'Prompt',
		name: 'prompt',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		placeholder: '={{ $json.userMessage }}',
		description:
			'The user message to send to the agent. Optional only when sending Tool Results back for an inline-function round-trip.',
	},

	// ----- Tools (toggle to keep the form clean when unused) -----
	{
		displayName: 'Add Tools',
		name: 'addTools',
		type: 'boolean',
		default: false,
		description:
			'Whether to give the agent tools such as a code interpreter, browser, or MCP server',
	},
	{
		...toolsField,
		displayOptions: { show: { addTools: [true] } },
		description:
			'Tools the agent can use. In Run Agent mode these are baked into the harness configuration. When a Harness ARN is set, they override the harness tool list for this invocation only.',
	},

	// ----- Skills (toggle to keep the form clean when unused) -----
	{
		displayName: 'Add Skills',
		name: 'addSkills',
		type: 'boolean',
		default: false,
		description: 'Whether to load skill bundles that give the agent domain knowledge on demand',
	},
	{
		displayName: 'Skills',
		name: 'skills',
		type: 'fixedCollection',
		placeholder: 'Add Skill',
		typeOptions: { multipleValues: true },
		default: {},
		displayOptions: { show: { addSkills: [true] } },
		description:
			'Skill bundles the agent loads on demand. In Run Agent mode these are baked into the harness; with a Harness ARN they are appended per invocation (invoke-time wins on name collision).',
		options: [
			{
				name: 'skill',
				displayName: 'Skill',
				values: [
					{
						displayName: 'AWS Skill Globs',
						name: 'paths',
						type: 'string',
						default: '',
						placeholder: 'core-skills/*, specialized-skills/operations-skills/*',
						description:
							'Comma/newline-separated glob patterns selecting AWS skills. Leave blank to enable all AWS skills.',
					},
					{
						displayName: 'Filesystem Path',
						name: 'fsPath',
						type: 'string',
						default: '',
						placeholder: '.agents/skills/xlsx',
						description:
							'Path to a skill already on the harness filesystem (baked into the image or installed at session start)',
					},
					{
						displayName: 'Git Credential ARN',
						name: 'gitCredentialArn',
						type: 'string',
						default: '',
						description:
							'Optional. AgentCore Identity credential provider ARN holding a PAT for private repos.',
					},
					{
						displayName: 'Git Subdirectory',
						name: 'gitPath',
						type: 'string',
						default: '',
						placeholder: 'skills/docx',
						description: 'Optional subdirectory within the repo (sparse checkout)',
					},
					{
						displayName: 'Git URL',
						name: 'gitUrl',
						type: 'string',
						default: '',
						placeholder: 'https://github.com/anthropics/skills',
						description: 'HTTPS URL of the Git repository',
					},
					{
						displayName: 'Git Username',
						name: 'gitUsername',
						type: 'string',
						default: '',
						description: 'Optional git username. Defaults to oauth2.',
					},
					{
						displayName: 'S3 URI',
						name: 's3Uri',
						type: 'string',
						default: '',
						placeholder: 's3://my-skills-bucket/skills/company-style/',
						description: 'S3 URI pointing to the skill directory',
					},
					{
						displayName: 'Source',
						name: 'source',
						type: 'options',
						default: 'awsSkills',
						options: [
							{
								name: 'AWS Skills (Curated Catalog)',
								value: 'awsSkills',
							},
							{
								name: 'Git (HTTPS)',
								value: 'git',
							},
							{
								name: 'Amazon S3',
								value: 's3',
							},
							{
								name: 'Filesystem Path',
								value: 'path',
							},
						],
					},
				],
			},
		],
	},

	{
		displayName: 'Session ID',
		name: 'sessionId',
		type: 'string',
		default: '',
		placeholder: '={{ $json.userId }}',
		description:
			'Controls conversation continuity. Leave blank and each execution starts a NEW conversation (a fresh ID is generated, so the agent will not remember prior runs — the output shows sessionSource "generated"). To CONTINUE a conversation across runs, set a stable value and reuse it — e.g. an expression bound to a per-user field for a chat, or a fixed string like my-test-session for manual testing. Values under 33 chars are extended deterministically. Memory (managed or BYO) only recalls earlier turns when the session ID matches; set Actor ID too for per-user long-term memory scoping.',
	},

	// ----- Authentication (invoke-time) -----
	{
		displayName: 'Authentication',
		name: 'authentication',
		type: 'options',
		default: 'awsSigV4',
		options: [
			{ name: 'AWS SigV4 (Default)', value: 'awsSigV4' },
			{ name: 'OAuth Bearer Token', value: 'oauthBearer' },
		],
		description:
			'How to authenticate the InvokeHarness call. SigV4 uses the credential AWS keys. OAuth Bearer sends the JWT from the OAuth Bearer Token field on the Amazon Bedrock AgentCore API credential (the harness must have an inbound OAuth authorizer configured). Control-plane operations (create/update/provision) always use SigV4.',
	},

	{
		displayName: 'Additional Options',
		name: 'additionalOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		options: [
			{
				displayName: 'Actor ID',
				name: 'actorId',
				type: 'string',
				default: '',
				description:
					'Identifier for the entity interacting with the agent (used for memory scoping). Recommended when memory is enabled. When a harness ARN is provided, sent as a per-invocation override.',
			},
			{
				displayName: 'Additional Tool Selectors',
				name: 'additionalToolSelectors',
				type: 'string',
				default: '',
				placeholder: '@my-mcp-server/read_*, @my-gateway/search',
				description:
					'Optional, for narrowing an MCP server or Gateway to some of its tools: comma-separated selectors such as @my-mcp-server/tool_name or @my-mcp-server/read_*. A tool named here is limited to what you list; tools you configured and do not name stay fully available. Setting this without Allowed Built-in Tools removes every built-in tool (shell, files, web fetch and so on); add Allowed Built-in Tools to keep the ones you want.',
			},
			{
				displayName: 'Allowed Built-in Tools',
				name: 'allowedBuiltInTools',
				type: 'multiOptions',
				// Starts with every current built-in ticked, so adding the option and
				// leaving it alone never silently removes all built-in tools. Untick
				// what the agent should not have.
				default: [
					'edit',
					'read',
					'retrieve_context',
					'shell',
					'subagent',
					'todo_write',
					'web_fetch',
					'write',
				],
				options: [
					{ name: 'Edit Files', value: 'edit' },
					{ name: 'Read Files', value: 'read' },
					{ name: 'Retrieve Context', value: 'retrieve_context' },
					{ name: 'Shell', value: 'shell' },
					{ name: 'Subagent', value: 'subagent' },
					{ name: 'Todo Write', value: 'todo_write' },
					{ name: 'Web Fetch', value: 'web_fetch' },
					{ name: 'Write Files', value: 'write' },
				],
				description:
					'Untick the built-in tools the agent should not have; all are ticked when you add this option, and unticking all of them leaves no built-in tools. Ticking all of them still fixes the set, so tools AWS adds to the managed set later are not granted. The tools you configured under Tools always stay available. Without this option the agent gets the full built-in set, which AWS can extend and which adds about 3,000 input tokens to every model call. Applied per invocation, so changing it never updates the harness. This limits which tools the agent can choose, not what they can do: a configured Code Interpreter can still run system commands in its own sandbox.',
			},
			{
				displayName: 'Endpoint (Qualifier)',
				name: 'qualifier',
				type: 'string',
				default: '',
				placeholder: 'production-endpoint',
				description:
					'Optional named endpoint to invoke. If omitted, the DEFAULT endpoint (latest version) is used. Use this to invoke a staging/prod endpoint pinned to a specific version.',
			},
			{
				displayName: 'Max Iterations',
				name: 'maxIterations',
				type: 'number',
				default: 50,
				description: 'Maximum think-act-observe cycles per invocation',
			},
			{
				displayName: 'Max Tokens',
				name: 'maxTokens',
				type: 'number',
				default: 4096,
				description:
					'Token budget for the whole invocation, across every model call, not a per-response limit. Without this option the service sets no token budget.',
			},
			{
				displayName: 'Runtime User ID',
				name: 'runtimeUserId',
				type: 'string',
				default: '',
				description:
					'Optional end-user identifier passed to the runtime container (X-Amzn-Bedrock-AgentCore-Runtime-User-ID)',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				default: 600,
				description: 'Wall-clock timeout for the entire invocation',
			},
		],
	},

	// ----- Inline-function tool-result round-trip -----
	{
		displayName: 'Tool Results',
		name: 'toolResults',
		type: 'fixedCollection',
		placeholder: 'Add Tool Result',
		typeOptions: { multipleValues: true },
		default: {},
		description:
			'Results for inline-function tool calls returned by a previous invocation. Only send results when that invocation ended with stopReason "tool_use"; with lifecycle hooks a tool request can appear in toolUses and then be denied. Use the same Session ID: the harness resumes the pending call from session state using the Tool Use ID and your result.',
		options: [
			{
				name: 'result',
				displayName: 'Result',
				values: [
					{
						displayName: 'Function Input (JSON)',
						name: 'input',
						type: 'json',
						default: '',
						placeholder: '={{	$json.toolUses[0	].input	}}',
						description:
							'Optional. The input the model passed to the function, from the prior output. The harness resumes from its own session state, so this is not needed to continue.',
					},
					{
						displayName: 'Function Name',
						name: 'name',
						type: 'string',
						default: '',
						placeholder: '={{	$json.toolUses[0].name	}}',
						description: 'The inline function name the model called',
					},
					{
						displayName: 'Result Content',
						name: 'content',
						type: 'string',
						default: '',
						description: 'The result text to return to the agent',
					},
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						default: 'success',
						options: [
							{
								name: 'Success',
								value: 'success',
							},
							{
								name: 'Error',
								value: 'error',
							},
						],
						description: 'Whether the tool execution succeeded',
					},
					{
						displayName: 'Tool Use ID',
						name: 'toolUseId',
						type: 'string',
						default: '',
						placeholder: '={{	$json.toolUses[0].toolUseId	}}',
						description: 'The toolUseId from the prior invocation output',
					},
				],
			},
		],
	},

	// ----- Provisioning Options (run mode only) -----
	{
		displayName: 'Provisioning Options',
		name: 'provisioningOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: RUN_ONLY,
		description:
			'Options that apply only when the node owns the harness lifecycle (Harness ARN blank)',
		options: [
			{
				displayName: 'Container Image URI',
				name: 'containerUri',
				type: 'string',
				default: '',
				placeholder: '123456789012.dkr.ecr.us-west-2.amazonaws.com/my-agent:latest',
				description:
					'Optional custom container image (ECR URI). Must be built for linux/arm64. The harness overrides ENTRYPOINT/CMD; your filesystem, dependencies, and env vars are available to the agent.',
			},
			{
				displayName: 'Delete Managed Memory',
				name: 'deleteManagedMemory',
				type: 'boolean',
				default: false,
				description:
					'Whether Force Recreate also deletes the harness managed memory, including its stored conversations and long-term memory. Needed to recreate a harness that uses managed memory, because the new memory reuses the same name. Has no effect without Force Recreate.',
			},
			{
				displayName: 'Endpoint Description',
				name: 'endpointDescription',
				type: 'string',
				default: '',
				description: 'Optional description for the named endpoint',
			},
			{
				displayName: 'Endpoint Name',
				name: 'endpointName',
				type: 'string',
				default: '',
				placeholder: 'production-endpoint',
				description:
					'Optional. Create (or update) a named endpoint after provisioning. Use the Endpoint (Qualifier) option above to invoke it. Letters/numbers/underscores, max 48.',
			},
			{
				displayName: 'Endpoint Target Version',
				name: 'endpointTargetVersion',
				type: 'string',
				default: '',
				placeholder: '2',
				description:
					'Version the endpoint should point to (e.g. 2). If blank, points to the latest version at creation time.',
			},
			{
				displayName: 'Event Expiry (Days)',
				name: 'eventExpiryDuration',
				type: 'number',
				default: 30,
				typeOptions: { minValue: 3, maxValue: 365 },
				// Not gated on Memory Mode: in a collection that would hide it from Add
				// Option until Memory Mode is added too, though Managed is the default.
				description:
					'How long managed-memory events are retained (3–365 days). Applies to managed memory, the default; ignored with BYO or disabled memory.',
			},
			{
				displayName: 'Filesystem Mounts',
				name: 'filesystemMounts',
				type: 'fixedCollection',
				placeholder: 'Add Mount',
				typeOptions: { multipleValues: true },
				default: {},
				description:
					'Persistent storage mounts. Session storage needs no VPC; EFS and S3 Files require VPC mode (set on the credential).',
				options: [
					{
						name: 'mount',
						displayName: 'Mount',
						values: [
							{
								displayName: 'Access Point ARN',
								name: 'accessPointArn',
								type: 'string',
								default: '',
								displayOptions: { show: { type: ['efsAccessPoint', 's3FilesAccessPoint'] } },
								description: 'EFS or S3 Files access point ARN',
							},
							{
								displayName: 'Mount Path',
								name: 'mountPath',
								type: 'string',
								default: '',
								placeholder: '/mnt/data',
								description: 'Path under /mnt where the filesystem is mounted',
							},
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								default: 'sessionStorage',
								options: [
									{ name: 'Session Storage (No VPC)', value: 'sessionStorage' },
									{ name: 'EFS Access Point (VPC)', value: 'efsAccessPoint' },
									{ name: 'S3 Files Access Point (VPC)', value: 's3FilesAccessPoint' },
								],
							},
						],
					},
				],
			},
			{
				displayName: 'Force Recreate',
				name: 'forceRecreate',
				type: 'boolean',
				default: false,
				description:
					'Whether to delete and recreate the harness instead of updating it. Use only when an update fails or the harness is stuck. With managed memory (the default) also turn on Delete Managed Memory, or keep the memory by switching Memory Mode to Bring Your Own ARN; otherwise Force Recreate stops before deleting anything. Hidden when a Harness ARN is provided.',
			},
			{
				displayName: 'Lifecycle Hooks',
				name: 'lifecycleHooks',
				type: 'fixedCollection',
				placeholder: 'Add Hook',
				typeOptions: { multipleValues: true },
				default: {},
				description:
					'Run your own checks or notifications at fixed points in the agent loop (up to 20). A Lambda target returns allow or deny and can block the run or skip a tool call; SNS and EventBridge targets only receive notifications. The execution role needs lambda:InvokeFunction, sns:Publish, or events:PutEvents on each target. Configuring hooks here replaces any hooks set on the harness elsewhere; removing them all here removes only hooks the node set.',
				options: [
					{
						name: 'hook',
						displayName: 'Hook',
						values: [
							{
								displayName: 'Event',
								name: 'event',
								type: 'options',
								default: 'before_tool_call',
								options: [
									{
										name: 'Before Invocation',
										value: 'before_invocation',
										description:
											'Before the agent starts. A Lambda deny stops the run (stopReason hook_stopped).',
									},
									{
										name: 'Before Tool Call',
										value: 'before_tool_call',
										description:
											'After the model proposes a tool call. A Lambda deny skips the call and the agent continues.',
									},
									{
										name: 'After Tool Call',
										value: 'after_tool_call',
										description:
											'After a tool result exists. A Lambda deny keeps the result and stops the run.',
									},
									{
										name: 'After Invocation',
										value: 'after_invocation',
										description:
											'After the run completes. A Lambda deny is reported but cannot retract output.',
									},
								],
							},
							{
								displayName: 'Failure Mode',
								name: 'failureMode',
								type: 'options',
								default: 'deny',
								displayOptions: { show: { targetType: ['lambda'] } },
								options: [
									{ name: 'Deny (Default)', value: 'deny' },
									{ name: 'Allow', value: 'allow' },
								],
								description:
									'Decision applied when the Lambda function times out, errors, or returns an invalid response',
							},
							{
								displayName: 'Lambda Timeout (Seconds)',
								name: 'lambdaTimeoutSeconds',
								type: 'number',
								default: 60,
								typeOptions: { minValue: 1, maxValue: 900 },
								displayOptions: { show: { targetType: ['lambda'] } },
								description: 'How long the harness waits for the decision, 1 to 900 seconds',
							},
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								placeholder: 'refund_policy',
								description: 'Unique name for the hook; it appears in the output hookEvents',
							},
							{
								displayName: 'Target ARN',
								name: 'targetArn',
								type: 'string',
								default: '',
								placeholder: 'arn:aws:lambda:us-west-2:123456789012:function:my-policy',
								description: 'ARN of the Lambda function, SNS topic, or EventBridge event bus',
							},
							{
								displayName: 'Target Type',
								name: 'targetType',
								type: 'options',
								default: 'lambda',
								options: [
									{ name: 'Lambda (Allow or Deny)', value: 'lambda' },
									{ name: 'SNS Topic (Notify)', value: 'sns' },
									{ name: 'EventBridge Bus (Notify)', value: 'eventBridge' },
								],
							},
						],
					},
				],
			},
			{
				displayName: 'List Versions',
				name: 'listVersions',
				type: 'boolean',
				default: false,
				description:
					'Whether to list all immutable versions of this harness and include them in the output under "versions"',
			},
			{
				displayName: 'Memory ARN (BYO)',
				name: 'memoryArn',
				type: 'string',
				default: '',
				placeholder: 'arn:aws:bedrock-agentcore:us-west-2:...:memory/...',
				description:
					'Existing AgentCore Memory ARN. When set, takes precedence and the harness uses BYO memory. This is the v0.1-compatible field. Memory is a harness-level setting, so this is hidden when a Harness ARN is provided.',
			},
			{
				displayName: 'Memory Mode',
				name: 'memoryMode',
				type: 'options',
				default: 'managed',
				options: [
					{ name: 'Managed (Auto-Provision)', value: 'managed' },
					{ name: 'Bring Your Own ARN', value: 'byoArn' },
					{ name: 'Disabled', value: 'disabled' },
				],
				description:
					'Managed auto-provisions an AgentCore Memory instance (the GA default). BYO attaches an existing Memory ARN. Disabled opts out. NOTE: a populated Memory ARN below is always treated as BYO regardless of this setting, preserving v0.1 behavior.',
			},
			{
				displayName: 'Memory Strategies',
				name: 'memoryStrategies',
				type: 'multiOptions',
				default: ['SEMANTIC', 'SUMMARIZATION'],
				options: [
					{ name: 'Semantic', value: 'SEMANTIC' },
					{ name: 'Summarization', value: 'SUMMARIZATION' },
					{ name: 'User Preference', value: 'USER_PREFERENCE' },
					{ name: 'Episodic', value: 'EPISODIC' },
				],
				description:
					'Long-term memory strategies (1–4). Applies to managed memory, the default; ignored with BYO or disabled memory.',
			},
			{
				displayName: 'Tags (JSON)',
				name: 'tags',
				type: 'json',
				default: '',
				placeholder: '{ "team": "support", "cost-center": "1234" }',
				description:
					'Tags for cost allocation, as a JSON object of string values. Applied when the harness is created and copied to its managed runtime and memory. Later changes retag the harness in seconds (no harness update) but do not reach the runtime and memory created with it. Keys starting with n8n-nodes-agentcore: are reserved for the node.',
			},
			{
				displayName: 'Truncation',
				name: 'truncation',
				type: 'fixedCollection',
				placeholder: 'Add Truncation',
				default: {},
				description:
					'Pin how the harness manages a long conversation context. Without it AgentCore applies its managed policy (currently summarization), which can change. Changing the strategy updates the harness, but removing this option does NOT return it to the managed default: the last pinned strategy stays until you use Force Recreate.',
				options: [
					{
						name: 'config',
						displayName: 'Truncation',
						values: [
							{
								displayName: 'Preserve Recent Messages',
								name: 'preserveRecentMessages',
								type: 'number',
								default: 10,
								displayOptions: { show: { strategy: ['summarization'] } },
								description:
									'Number of most recent messages kept verbatim when older turns are summarized',
							},
							{
								displayName: 'Strategy',
								name: 'strategy',
								type: 'options',
								default: 'sliding_window',
								options: [
									{
										name: 'Sliding Window',
										value: 'sliding_window',
										description: 'Keep only the most recent messages',
									},
									{
										name: 'Summarization',
										value: 'summarization',
										description: 'Summarize older turns with the harness model',
									},
									{
										name: 'None',
										value: 'none',
										description: 'Keep the full conversation in context',
									},
								],
							},
							{
								displayName: 'Summary Prompt',
								name: 'summarizationSystemPrompt',
								type: 'string',
								typeOptions: { rows: 3 },
								default: '',
								displayOptions: { show: { strategy: ['summarization'] } },
								description: 'Optional system prompt used to generate the summaries',
							},
							{
								displayName: 'Summary Ratio',
								name: 'summaryRatio',
								type: 'number',
								typeOptions: { numberPrecision: 2 },
								default: 0.3,
								displayOptions: { show: { strategy: ['summarization'] } },
								description: 'Share of the older context to summarize, for example 0.3',
							},
							{
								displayName: 'Window Size',
								name: 'messagesCount',
								type: 'number',
								default: 20,
								displayOptions: { show: { strategy: ['sliding_window'] } },
								description: 'Number of recent messages kept in context',
							},
						],
					},
				],
			},
		],
	},
];
