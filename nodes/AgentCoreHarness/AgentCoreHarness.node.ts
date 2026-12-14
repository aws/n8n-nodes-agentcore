/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import {
	ApplicationError,
	type ICredentialDataDecryptedObject,
	type IDataObject,
	type IExecuteFunctions,
	type INodeCredentialTestResult,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	NodeConnectionTypes,
	NodeOperationError,
} from 'n8n-workflow';

import { createHash, randomUUID } from 'crypto';

import { harnessFields } from './descriptions/HarnessFields';
import { buildToolsArray, configHash, deployConfigHash, type ToolConfig } from './helpers/tools';
import { buildModelConfig, type ModelProvider } from './helpers/model';
import { buildMemoryConfig, buildMemoryUpdate, type MemoryMode } from './helpers/memory';
import {
	buildEnvironment,
	buildEnvironmentArtifact,
	buildEnvironmentArtifactUpdate,
	buildEnvironmentUpdate,
	type FilesystemMount,
} from './helpers/environment';
import { buildSkillsArray } from './helpers/skills';
import {
	buildTruncation,
	buildAllowedTools,
	buildHooks,
	parseSelectors,
	readNodeState,
	syncTags,
	writeNodeState,
	parseTags,
	withHarnessOptions,
	type HarnessOptions,
} from './helpers/harnessOptions';
import { invokeWithBearer } from './helpers/oauth';
import {
	listHarnessVersions,
	listHarnessEndpoints,
	upsertHarnessEndpoint,
	deleteHarnessForRecreate,
} from './helpers/versioning';
import {
	getAwsCredentials,
	getExecutionRoleArn,
	getRegion,
	getVpcConfig,
	waitForHarnessReady,
} from './helpers/client';
import { consumeStream } from './helpers/stream';
import { ControlClient } from './helpers/controlClient';
import {
	invokeHarnessStream,
	type AwsCallerConfig,
	type HttpRequestFn,
} from './helpers/httpClient';
import { decodeEventStream } from './helpers/eventstream';

/**
 * Static-data shape per workflow.
 *   harnesses[<agentName>] = { harnessId, arn, configHash }
 * One agent name maps to exactly one harness. Renaming the agent in the node
 * config creates a new harness (and orphans the old one until the user deletes it).
 */
interface HarnessRecord {
	harnessId: string;
	arn: string;
	configHash: string;
	/** Tags the node last applied; absent for harnesses recorded before tag sync. */
	tags?: Record<string, string>;
	/** True once the node has applied lifecycle hooks to this harness. */
	managesHooks?: boolean;
}
interface NodeStaticData {
	harnesses?: Record<string, HarnessRecord>;
}

// Run-mode fallbacks. The merged field set defaults model/system prompt to
// empty so that, in ARN/invoke mode, a blank field sends no override. Run mode
// applies these defaults in code instead, preserving the prior behavior.
// v0.2: the service default model is Claude Sonnet 4.6 on Bedrock.
/**
 * Run Agent fallbacks for node version 2 only. From version 3 a blank Model ID
 * or System Prompt is omitted, so the harness applies AgentCore's managed
 * defaults: the current recommended model and the task-oriented system prompt,
 * which AWS improves over time. Version 2 placements keep these fixed values so
 * existing workflows behave exactly as before.
 */
const V2_DEFAULT_MODEL_ID = 'global.anthropic.claude-sonnet-4-6';
const V2_DEFAULT_SYSTEM_PROMPT = 'You are a helpful AI assistant.';

/** Bundle of the model/config field values shared by run + invoke paths. */
interface ResolvedConfig {
	modelConfig?: IDataObject;
	systemPrompt: string;
	tools: ToolConfig[];
	skills: IDataObject[];
	maxIterations?: number;
	maxTokens?: number;
	timeoutSeconds?: number;
	/** Built-in tools to allow; undefined when the option was not added (no restriction). */
	builtInTools?: string[];
	/** Extra allowed-tool selectors, for example `@my-mcp-server/read_*`. */
	toolSelectors: string;
	actorId: string;
	qualifier: string;
	runtimeUserId: string;
}

export class AgentCoreHarness implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Amazon Bedrock AgentCore',
		name: 'agentCoreHarness',
		icon: { light: 'file:agentcore.svg', dark: 'file:agentcore.dark.svg' },
		group: ['transform'],
		version: [2, 3],
		defaultVersion: 3,
		subtitle:
			'={{ $parameter["harnessArn"] ? "Invoke Existing harness" : ("Run Agent" + ($parameter["agentName"] ? ": " + $parameter["agentName"] : "")) }}',
		description:
			'Run AI agents on Amazon Bedrock AgentCore harness. Auto-provisions and reuses harnesses across executions.',
		defaults: {
			name: 'Amazon Bedrock AgentCore',
		},
		usableAsTool: true,
		// n8n's verification scanner (@n8n/community-nodes) requires
		// NodeConnectionTypes.Main over the 'main' literal; the older
		// eslint-plugin-n8n-nodes-base rule wants the literal. They resolve to the
		// same value ('main'); we follow the verification scanner and disable the
		// legacy rule here.
		// eslint-disable-next-line n8n-nodes-base/node-class-description-inputs-wrong-regular-node
		inputs: [NodeConnectionTypes.Main],
		// eslint-disable-next-line n8n-nodes-base/node-class-description-outputs-wrong
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				// One credential carries everything: AWS keys for the control plane
				// and SigV4 invoke, plus an optional OAuth Bearer Token used only for
				// the OAuth invoke path. A single credential slot keeps the node UI
				// clean and leaves the Authentication field as a normal body dropdown
				// (a second, displayOptions-gated credential would make n8n hoist and
				// hide that dropdown). AWS access is always present, so adding
				// OAuth-authenticated control-plane calls later is a pure execute()
				// change with no breaking migration.
				name: 'agentCoreApi',
				required: true,
			},
		],
		properties: [...harnessFields],
	};

	// The AgentCore API credential carries its own `test` request + `authenticate`
	// signer, so it validates itself (AWS keys via ListHarnesses) and needs no
	// node-level credential test method. The optional OAuth Bearer Token on that
	// credential is validated at invoke time.

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const creds = await this.getCredentials('agentCoreApi');
		const region = getRegion(creds);
		const awsCreds = getAwsCredentials(creds);

		// Bind n8n's HTTP helper so the SDK-free transport layer sends requests
		// through n8n's HTTP stack (proxy / logging / audit) instead of the global
		// `fetch`. SigV4 signing still happens in our signer; we only hand the
		// signed request to the helper.
		const httpRequest: HttpRequestFn = (options) =>
			this.helpers.httpRequest(options) as ReturnType<HttpRequestFn>;

		const callerConfig: AwsCallerConfig = { region, credentials: awsCreds, httpRequest };
		const controlClient = new ControlClient(callerConfig);

		const staticData = this.getWorkflowStaticData('node') as NodeStaticData;
		if (!staticData.harnesses) {
			staticData.harnesses = {};
		}

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				// Harness ARN is the mode discriminator: blank -> auto-provision and
				// reuse (Run Agent); populated -> invoke that harness directly, with
				// the config fields applied as per-invocation overrides.
				const harnessArn = (this.getNodeParameter('harnessArn', itemIndex, '') as string).trim();

				let result: IDataObject;
				if (harnessArn) {
					result = await invokeExisting(this, itemIndex, callerConfig, controlClient);
				} else {
					result = await runAgent(this, itemIndex, creds, callerConfig, controlClient, staticData);
				}
				returnData.push({ json: result, pairedItem: { item: itemIndex } });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				throw error instanceof NodeOperationError
					? error
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}

		return [returnData];
	}
}

/* ----- top-level helpers (kept outside the class to keep `this` typing simple) ----- */

/**
 * Reads the model / tools / skills / limits fields shared by run and invoke.
 * `applyDefaults` substitutes the run-mode model/system-prompt fallbacks (node
 * version 2 only; version 3 leaves them blank for the managed defaults); in
 * invoke mode a blank field stays blank so no override is sent.
 */
function resolveConfig(
	ctx: IExecuteFunctions,
	itemIndex: number,
	applyDefaults: boolean,
): ResolvedConfig {
	const provider = ctx.getNodeParameter('modelProvider', itemIndex, 'bedrock') as ModelProvider;
	const modelIdRaw = (ctx.getNodeParameter('modelId', itemIndex, '') as string).trim();
	const pinnedDefaults = applyDefaults && ctx.getNode().typeVersion < 3;
	const modelId = pinnedDefaults && !modelIdRaw ? V2_DEFAULT_MODEL_ID : modelIdRaw;
	const modelOptions = ctx.getNodeParameter('modelOptions', itemIndex, {}) as IDataObject;
	const modelConfig = buildModelConfig({ provider, modelId, options: modelOptions });

	const systemPromptRaw = ctx.getNodeParameter('systemPrompt', itemIndex, '') as string;
	const systemPrompt =
		pinnedDefaults && !systemPromptRaw.trim() ? V2_DEFAULT_SYSTEM_PROMPT : systemPromptRaw;

	// The Add Tools / Add Skills toggles gate the fields in the UI. n8n still
	// returns a hidden field's stored value, so we honor the toggle here too:
	// what the user sees enabled is exactly what gets sent.
	const addTools = ctx.getNodeParameter('addTools', itemIndex, false) as boolean;
	const toolsUi = addTools ? (ctx.getNodeParameter('tools', itemIndex, {}) as IDataObject) : {};
	const tools = buildToolsArray(toolsUi);

	const addSkills = ctx.getNodeParameter('addSkills', itemIndex, false) as boolean;
	const skillsUi = addSkills ? (ctx.getNodeParameter('skills', itemIndex, {}) as IDataObject) : {};
	const skills = buildSkillsArray(skillsUi);

	const additional = ctx.getNodeParameter('additionalOptions', itemIndex, {}) as IDataObject;

	return {
		modelConfig,
		systemPrompt,
		tools,
		skills,
		maxIterations: additional.maxIterations as number | undefined,
		maxTokens: additional.maxTokens as number | undefined,
		timeoutSeconds: additional.timeoutSeconds as number | undefined,
		builtInTools: Array.isArray(additional.allowedBuiltInTools)
			? (additional.allowedBuiltInTools as string[])
			: undefined,
		toolSelectors: (additional.additionalToolSelectors as string) || '',
		actorId: (additional.actorId as string) || '',
		qualifier: ((additional.qualifier as string) || '').trim(),
		runtimeUserId: ((additional.runtimeUserId as string) || '').trim(),
	};
}

/**
 * "Run Agent" operation. Creates the harness on first run, reuses it on
 * subsequent runs, updates it when the configuration drifts.
 */
async function runAgent(
	ctx: IExecuteFunctions,
	itemIndex: number,
	creds: ICredentialDataDecryptedObject,
	callerConfig: AwsCallerConfig,
	controlClient: ControlClient,
	staticData: NodeStaticData,
): Promise<IDataObject> {
	const agentName = ctx.getNodeParameter('agentName', itemIndex) as string;
	validateAgentName(agentName);

	const cfg = resolveConfig(ctx, itemIndex, true);
	const prompt = ctx.getNodeParameter('prompt', itemIndex, '') as string;
	const provisioning = ctx.getNodeParameter('provisioningOptions', itemIndex, {}) as IDataObject;

	const memoryMode = (provisioning.memoryMode as MemoryMode) || 'managed';
	const memoryArn = (provisioning.memoryArn as string) || '';
	const memoryStrategies = (provisioning.memoryStrategies as string[]) || undefined;
	const eventExpiryDuration = provisioning.eventExpiryDuration as number | undefined;
	const containerUri = (provisioning.containerUri as string) || '';
	const forceRecreate = (provisioning.forceRecreate as boolean) || false;
	const mounts = parseFilesystemMounts(provisioning.filesystemMounts as IDataObject);

	const memoryConfig = buildMemoryConfig({
		mode: memoryMode,
		memoryArn,
		strategies: memoryStrategies,
		eventExpiryDuration,
		actorId: cfg.actorId,
	});

	const vpc = getVpcConfig(creds);
	const environment = buildEnvironment({ vpc, mounts });
	const environmentArtifact = buildEnvironmentArtifact(containerUri);

	const executionRoleArn = getExecutionRoleArn(creds);
	if (!executionRoleArn) {
		throw new NodeOperationError(
			ctx.getNode(),
			'Execution Role ARN is required. Configure it on the Amazon Bedrock AgentCore credential.',
			{ itemIndex },
		);
	}
	validateExecutionRoleArn(executionRoleArn);

	const truncation = buildTruncation(provisioning.truncation as IDataObject | undefined);
	const tags = parseTags(provisioning.tags);
	const hooks = buildHooks(provisioning.lifecycleHooks as IDataObject | undefined);

	const hashInput = {
		model: cfg.modelConfig,
		systemPrompt: cfg.systemPrompt,
		tools: cfg.tools,
		skills: cfg.skills.length > 0 ? cfg.skills : undefined,
		memory: memoryConfig,
		environment,
		environmentArtifact,
		maxIterations: cfg.maxIterations,
		maxTokens: cfg.maxTokens,
		timeoutSeconds: cfg.timeoutSeconds,
		truncation,
		hooks,
	};
	// The full hash covers every field. It is what 0.4.x recorded, and it is
	// still used when the node manages a named endpoint: an endpoint publishes a
	// harness version for other callers, so every change must reach a version.
	const fullHash = configHash(hashInput);
	// Otherwise model, system prompt, tools, skills and limits travel with each
	// invocation and only deploy-time settings need an UpdateHarness.
	const publishesEndpoint = ((provisioning.endpointName as string) || '').trim() !== '';
	const desiredHash = publishesEndpoint ? fullHash : deployConfigHash(hashInput);

	// Resolve harness: existing match, drift-update, or create.
	let record = staticData.harnesses![agentName];

	if (forceRecreate) {
		const existing = await resolveExistingHarness(controlClient, agentName);
		if (existing) {
			// Managed memory is named after the harness, so a kept managed memory
			// store blocks a new harness that wants managed memory again (CreateHarness
			// fails with "Memory with name ... already exists"), and AgentCore ignores
			// a managed memory ARN on create, so it cannot be re-attached as managed.
			// Never delete it implicitly: stop before deleting anything unless the
			// user chose Delete Managed Memory, or uses BYO / disabled memory (no
			// collision, and the store is kept).
			const deleteManagedMemory = (provisioning.deleteManagedMemory as boolean) === true;
			let managedMemoryArn: string | undefined;
			if (existing.status !== 'DELETING') {
				const detail = await controlClient.getHarness(existing.harnessId);
				managedMemoryArn = detail?.harness?.memory?.managedMemoryConfiguration?.arn;
			}
			if (managedMemoryArn && memoryMode === 'managed' && !deleteManagedMemory) {
				throw new NodeOperationError(
					ctx.getNode(),
					`Force Recreate stopped before deleting anything: harness ${existing.harnessId} has managed memory, and a new harness cannot reuse its name while that memory exists.`,
					{
						itemIndex,
						description:
							`Choose one: turn on Provisioning Options > Delete Managed Memory to delete it with the harness (its stored conversations and long-term memory are lost), ` +
							`or keep it by setting Memory Mode to Bring Your Own ARN with Memory ARN ${managedMemoryArn} and running Force Recreate again.`,
					},
				);
			}

			// Deletes the node-managed endpoint first (AgentCore will not delete a
			// harness with named endpoints), refuses if other endpoints exist, and
			// waits until the harness (and, if deleted, its managed memory) is gone
			// before CreateHarness reuses the name.
			const managedEndpoint = ((provisioning.endpointName as string) || '').trim() || undefined;
			await deleteHarnessForRecreate(
				controlClient,
				existing.harnessId,
				managedEndpoint,
				deleteManagedMemory && !!managedMemoryArn,
				undefined,
				undefined,
				existing.status === 'DELETING',
				deleteManagedMemory ? memoryIdFromArn(managedMemoryArn) : undefined,
			);
		}
		// Tear down the local cache only once the remote harness is gone.
		delete staticData.harnesses![agentName];
		record = undefined as any;
	}

	// AWS is the source of truth. If static data is missing or stale, look up
	// the harness by agent name. This survives: workflow copies, n8n restarts,
	// test-execution static-data loss, and users deleting .n8n/database.sqlite.
	if (!record) {
		const existing = await resolveExistingHarness(controlClient, agentName);
		if (existing) {
			if (existing.status === 'READY') {
				// Adopt the live harness. n8n does not save static data for manual
				// (editor) executions, so this path runs on every editor run. The
				// node's state tags carry the config hash it last applied; when they
				// match, no update is needed. Without them, an empty hash forces one.
				const state = await readNodeState(controlClient, existing.arn);
				record = {
					harnessId: existing.harnessId,
					arn: existing.arn,
					configHash: state.configHash,
					managesHooks: state.managesHooks,
					tags: state.appliedTags,
				};
				staticData.harnesses![agentName] = record;
			} else if (
				existing.status === 'CREATE_FAILED' ||
				existing.status === 'UPDATE_FAILED' ||
				existing.status === 'DELETE_FAILED'
			) {
				throw new NodeOperationError(
					ctx.getNode(),
					`Harness "${existing.harnessId}" for agent "${agentName}" is in terminal state ${existing.status}. ` +
						`Enable "Force Recreate" in Provisioning Options, or delete the harness manually with: ` +
						`aws bedrock-agentcore-control delete-harness --harness-id ${existing.harnessId}`,
					{ itemIndex },
				);
			} else {
				// CREATING / UPDATING — wait for it to settle.
				const ready = await waitForHarnessReady(controlClient, existing.harnessId);
				if (ready.status !== 'READY') {
					throw new NodeOperationError(
						ctx.getNode(),
						`Harness ${existing.harnessId} reached terminal state ${ready.status}: ${ready.failureReason}`,
						{ itemIndex },
					);
				}
				const state = await readNodeState(controlClient, existing.arn);
				record = {
					harnessId: existing.harnessId,
					arn: existing.arn,
					configHash: state.configHash,
					managesHooks: state.managesHooks,
					tags: state.appliedTags,
				};
				staticData.harnesses![agentName] = record;
			}
		}
	}

	const provisionInput: ProvisionInput = {
		modelConfig: cfg.modelConfig,
		systemPrompt: cfg.systemPrompt,
		tools: cfg.tools,
		skills: cfg.skills,
		memoryConfig,
		memoryUpdate: buildMemoryUpdate({
			mode: memoryMode,
			memoryArn,
			strategies: memoryStrategies,
			eventExpiryDuration,
			actorId: cfg.actorId,
		}),
		environment,
		environmentArtifact,
		environmentUpdate: buildEnvironmentUpdate({ vpc, mounts }),
		environmentArtifactUpdate: buildEnvironmentArtifactUpdate(containerUri),
		maxIterations: cfg.maxIterations,
		maxTokens: cfg.maxTokens,
		timeoutSeconds: cfg.timeoutSeconds,
		harnessOptions: { truncation, tags, hooks, managesHooks: record?.managesHooks },
	};

	if (!record) {
		record = await createHarness(
			controlClient,
			agentName,
			executionRoleArn,
			provisionInput,
			desiredHash,
		);
		// Tags and hooks were sent on CreateHarness.
		record.tags = tags ?? {};
		record.managesHooks = hooks.length > 0;
		staticData.harnesses![agentName] = record;
		await writeNodeState(controlClient, record.arn, {
			configHash: desiredHash,
			managesHooks: record.managesHooks,
			appliedTags: record.tags,
		});
	} else {
		const previousTags = record.tags;
		const previousManagesHooks = record.managesHooks;
		// A record written by 0.4.x (or in endpoint mode) holds the full hash. If
		// it matches, the harness already has exactly this configuration, so adopt
		// the new hash without an update.
		const migrated = record.configHash !== desiredHash && record.configHash === fullHash;
		if (migrated) record.configHash = desiredHash;
		const updated = record.configHash !== desiredHash;
		if (updated) {
			record = await updateHarness(
				controlClient,
				record.harnessId,
				record.arn,
				provisionInput,
				desiredHash,
			);
		}
		// Hooks are in the config hash, so an update applied the configured list
		// (or [] if the node had set hooks before). After an update the node owns
		// the hook list only if it set a non-empty one; without one, nothing changed.
		record.managesHooks = updated ? hooks.length > 0 : previousManagesHooks;
		// Tags are not part of the config hash: TagResource / UntagResource apply
		// a change directly, without a multi-minute UpdateHarness.
		record.tags = await syncTags(controlClient, record.arn, previousTags, tags);
		staticData.harnesses![agentName] = record;
		const tagsChanged = JSON.stringify(previousTags ?? null) !== JSON.stringify(record.tags);
		if (updated || migrated || tagsChanged || previousTags === undefined) {
			await writeNodeState(controlClient, record.arn, {
				configHash: desiredHash,
				managesHooks: record.managesHooks ?? false,
				appliedTags: record.tags,
			});
		}
	}

	// Opt-in version/endpoint management (TODO(v0.2-question-9)).
	const versionEndpointOutput = await manageVersionsAndEndpoints(
		controlClient,
		record.harnessId,
		provisioning,
		tags,
	);

	// Summarize what was actually provisioned (memory ARN, model, version, …) so
	// the user can see it in the node output instead of guessing.
	const harnessSummary = await getHarnessSummary(controlClient, record.harnessId);
	// Report what this run used. The harness may still hold older defaults for
	// fields the node now sends per invocation.
	if (harnessSummary) applyInvocationOverrides(harnessSummary, cfg);

	const sessionInput = (ctx.getNodeParameter('sessionId', itemIndex, '') as string).trim();
	const sessionId = resolveSessionId(sessionInput);
	const messages = buildMessages(ctx, itemIndex, prompt);

	// Sent per invocation (never on the harness), so changing it is instant.
	const allowedTools = buildAllowedTools({
		builtIns: cfg.builtInTools,
		extraSelectors: cfg.toolSelectors,
		configuredToolNames: cfg.tools.map((t) => t.name),
	});

	const invokePayload = buildInvokePayload({
		harnessArn: record.arn,
		runtimeSessionId: sessionId,
		messages,
		// Per-invocation overrides: the values in the node always win over the
		// defaults stored on the harness, with no UpdateHarness needed.
		modelConfig: cfg.modelConfig,
		systemPrompt: cfg.systemPrompt.trim() ? cfg.systemPrompt : undefined,
		tools: cfg.tools.length > 0 ? cfg.tools : undefined,
		skills: cfg.skills,
		allowedTools,
		actorId: cfg.actorId,
		qualifier: cfg.qualifier,
		maxIterations: cfg.maxIterations,
		maxTokens: cfg.maxTokens,
		timeoutSeconds: cfg.timeoutSeconds,
	});

	const result = await invoke(ctx, itemIndex, callerConfig, {
		harnessArn: record.arn,
		runtimeSessionId: sessionId,
		runtimeUserId: cfg.runtimeUserId,
		qualifier: cfg.qualifier,
		payload: invokePayload,
	});

	return describeAllowedTools(
		{
			operation: 'run',
			agentName,
			harnessId: record.harnessId,
			harnessArn: record.arn,
			sessionId,
			// "generated" means the node created a fresh session this run (Session ID
			// left blank) — i.e. this is a NEW conversation and prior turns are not
			// recalled. "provided" means the user supplied a stable Session ID, so the
			// conversation continues. See the Session ID field help.
			sessionSource: sessionInput ? 'provided' : 'generated',
			...(cfg.actorId ? { actorId: cfg.actorId } : {}),
			...(harnessSummary ? { harness: harnessSummary } : {}),
			response: result.text,
			stopReason: result.stopReason,
			toolUses: result.toolUses,
			usage: result.usage,
			latencyMs: result.latencyMs,
			...(result.hookEvents.length > 0 ? { hookEvents: result.hookEvents } : {}),
			...(record.tags && Object.keys(record.tags).length > 0 ? { tags: record.tags } : {}),
			...versionEndpointOutput,
		},
		allowedTools,
	);
}

/**
 * "Invoke Existing Harness" operation. BYO-ARN escape hatch.
 */
async function invokeExisting(
	ctx: IExecuteFunctions,
	itemIndex: number,
	callerConfig: AwsCallerConfig,
	controlClient: ControlClient,
): Promise<IDataObject> {
	const harnessArn = (ctx.getNodeParameter('harnessArn', itemIndex) as string).trim();
	validateHarnessArn(harnessArn);
	const prompt = ctx.getNodeParameter('prompt', itemIndex, '') as string;

	// In the merged operation the visible config fields ARE the per-invocation
	// overrides. A blank field sends nothing, so the harness config is used as-is.
	const cfg = resolveConfig(ctx, itemIndex, false);

	const sessionInput = (ctx.getNodeParameter('sessionId', itemIndex, '') as string).trim();
	const sessionId = resolveSessionId(sessionInput);
	const messages = buildMessages(ctx, itemIndex, prompt);

	const allowedTools = await resolveInvokeExistingAllowedTools(controlClient, harnessArn, cfg);

	const invokePayload = buildInvokePayload({
		harnessArn,
		runtimeSessionId: sessionId,
		messages,
		modelConfig: cfg.modelConfig,
		systemPrompt: cfg.systemPrompt.trim() ? cfg.systemPrompt : undefined,
		tools: cfg.tools.length > 0 ? cfg.tools : undefined,
		skills: cfg.skills,
		allowedTools,
		actorId: cfg.actorId || undefined,
		qualifier: cfg.qualifier,
		maxIterations: cfg.maxIterations,
		maxTokens: cfg.maxTokens,
		timeoutSeconds: cfg.timeoutSeconds,
	});

	const result = await invoke(ctx, itemIndex, callerConfig, {
		harnessArn,
		runtimeSessionId: sessionId,
		runtimeUserId: cfg.runtimeUserId,
		qualifier: cfg.qualifier,
		payload: invokePayload,
	});

	// Best-effort harness summary (memory ARN, model, version, …) for visibility.
	// Uses control-plane GetHarness, which is SigV4 even on the OAuth invoke path.
	const harnessSummary = await getHarnessSummary(controlClient, harnessIdFromArn(harnessArn));

	return describeAllowedTools(
		{
			operation: 'invokeExisting',
			harnessArn,
			sessionId,
			sessionSource: sessionInput ? 'provided' : 'generated',
			...(cfg.actorId ? { actorId: cfg.actorId } : {}),
			...(harnessSummary ? { harness: harnessSummary } : {}),
			response: result.text,
			stopReason: result.stopReason,
			toolUses: result.toolUses,
			usage: result.usage,
			latencyMs: result.latencyMs,
			...(result.hookEvents.length > 0 ? { hookEvents: result.hookEvents } : {}),
		},
		allowedTools,
	);
}

/* ----- invoke dispatch (SigV4 vs OAuth Bearer) ----- */

interface InvokeDispatch {
	harnessArn: string;
	runtimeSessionId: string;
	runtimeUserId: string;
	qualifier: string;
	payload: IDataObject;
}

/**
 * Dispatches the invoke through either the SDK (SigV4) or the raw-HTTPS Bearer
 * path, depending on the Authentication field. Both paths funnel through
 * consumeStream so the output shape is identical.
 */
async function invoke(
	ctx: IExecuteFunctions,
	itemIndex: number,
	callerConfig: AwsCallerConfig,
	dispatch: InvokeDispatch,
) {
	const authentication = ctx.getNodeParameter('authentication', itemIndex, 'awsSigV4') as string;

	// The path/header params (harnessArn, runtimeSessionId, qualifier) travel on
	// the URL/headers, not in the JSON body, for both invoke paths.
	const { harnessArn, runtimeSessionId, qualifier, ...body } = dispatch.payload as IDataObject &
		Record<string, unknown>;
	void harnessArn;
	void runtimeSessionId;
	void qualifier;

	if (authentication === 'oauthBearer') {
		// The token comes from the OAuth Bearer Token field on the AgentCore API
		// credential — held in the credential vault, never a node input field, so
		// it stays out of the workflow execution log. One credential carries both
		// the AWS keys (control plane) and the optional bearer token (OAuth invoke).
		const creds = await ctx.getCredentials('agentCoreApi', itemIndex);
		const bearerToken = ((creds?.bearerToken as string) || '').trim();
		if (!bearerToken) {
			throw new NodeOperationError(
				ctx.getNode(),
				'OAuth Bearer authentication is selected but the AgentCore API credential has no OAuth Bearer Token. Open the credential and enter your JWT, or switch Authentication to AWS SigV4.',
				{ itemIndex },
			);
		}
		// Fail fast with a clear message on a malformed or expired JWT, rather than
		// letting AWS return an opaque 403.
		const tokenCheck = validateBearerToken(bearerToken);
		if (tokenCheck.status !== 'OK') {
			throw new NodeOperationError(
				ctx.getNode(),
				`OAuth Bearer Token problem: ${tokenCheck.message}`,
				{ itemIndex },
			);
		}
		return invokeWithBearer({
			region: callerConfig.region,
			harnessArn: dispatch.harnessArn,
			bearerToken,
			runtimeSessionId: dispatch.runtimeSessionId,
			qualifier: dispatch.qualifier || undefined,
			runtimeUserId: dispatch.runtimeUserId || undefined,
			body,
			httpRequest: callerConfig.httpRequest,
		});
	}

	// SigV4 path: sign + fetch the data-plane invoke, then decode the binary
	// event-stream response through the same accumulator the OAuth path uses.
	const stream = await invokeHarnessStream(callerConfig, {
		harnessArn: dispatch.harnessArn,
		runtimeSessionId: dispatch.runtimeSessionId,
		qualifier: dispatch.qualifier || undefined,
		runtimeUserId: dispatch.runtimeUserId || undefined,
		body,
	});
	return consumeStream(decodeEventStream(stream));
}

/* ----- versioning / endpoints (opt-in) ----- */

async function manageVersionsAndEndpoints(
	controlClient: ControlClient,
	harnessId: string,
	provisioning: IDataObject,
	tags?: Record<string, string>,
): Promise<IDataObject> {
	const output: IDataObject = {};

	if (provisioning.listVersions === true) {
		output.versions = await listHarnessVersions(controlClient, harnessId);
	}

	const endpointName = ((provisioning.endpointName as string) || '').trim();
	if (endpointName) {
		validateEndpointName(endpointName);
		const targetVersion = ((provisioning.endpointTargetVersion as string) || '').trim();
		const description = ((provisioning.endpointDescription as string) || '').trim();
		output.endpoint = await upsertHarnessEndpoint(
			controlClient,
			harnessId,
			endpointName,
			targetVersion || undefined,
			description || undefined,
			undefined,
			tags,
		);
		// Surface the full endpoint list too, for convenience.
		output.endpoints = await listHarnessEndpoints(controlClient, harnessId);
	}

	return output;
}

/* ----- message construction (incl. inline-function tool-result round-trip) ----- */

/**
 * Builds the messages array. Normally just the user prompt; if Tool Results are
 * provided (inline-function round-trip), prepends the assistant tool-use message
 * and appends the user tool-result message on the same turn, per the harness
 * contract (TODO(v0.2-question-6)). The prompt is optional in that case.
 */
function buildMessages(ctx: IExecuteFunctions, itemIndex: number, prompt: string): IDataObject[] {
	const toolResultsUi = ctx.getNodeParameter('toolResults', itemIndex, {}) as IDataObject;
	const entries = (toolResultsUi.result as IDataObject[] | undefined) ?? [];

	const messages: IDataObject[] = [];

	if (entries.length > 0) {
		// Assistant message replays the tool-use blocks the model emitted.
		const assistantContent: IDataObject[] = [];
		const toolResultContent: IDataObject[] = [];
		for (const entry of entries) {
			const toolUseId = ((entry.toolUseId as string) || '').trim();
			const name = ((entry.name as string) || '').trim();
			if (!toolUseId || !name) {
				throw new ApplicationError(
					'Each Tool Result requires a Tool Use ID and Function Name (from the prior invocation output).',
				);
			}
			const input = parseToolInput(entry.input);
			assistantContent.push({ toolUse: { toolUseId, name, input } });
			toolResultContent.push({
				toolResult: {
					toolUseId,
					content: [{ text: (entry.content as string) ?? '' }],
					status: (entry.status as string) || 'success',
				},
			});
		}
		messages.push({ role: 'assistant', content: assistantContent });
		messages.push({ role: 'user', content: toolResultContent });
		return messages;
	}

	if (!prompt) {
		throw new ApplicationError('A Prompt is required (unless sending Tool Results back).');
	}
	messages.push({ role: 'user', content: [{ text: prompt }] });
	return messages;
}

function parseToolInput(value: unknown): unknown {
	if (value === undefined || value === null || value === '') return {};
	if (typeof value === 'object') return value;
	if (typeof value === 'string') {
		try {
			return JSON.parse(value);
		} catch {
			// Not JSON — pass the raw string through.
			return value;
		}
	}
	return value;
}

function parseFilesystemMounts(mountsUi: IDataObject | undefined): FilesystemMount[] {
	if (!mountsUi || !mountsUi.mount) return [];
	const entries = mountsUi.mount as IDataObject[];
	return entries.map((m) => ({
		type: m.type as FilesystemMount['type'],
		mountPath: (m.mountPath as string) || '',
		accessPointArn: (m.accessPointArn as string) || undefined,
	}));
}

/* ----- validators ----- */

/**
 * Offline validation for the bearer credential's "Test" button. A JWT can't be
 * checked against the service without a specific harness's inbound authorizer,
 * so we do the two checks that catch real problems locally: that the token is a
 * well-formed JWT (three dot-separated base64url segments with a decodable JSON
 * payload) and that it is not already expired (`exp` claim, if present). No
 * network call and no secret is logged — only the pass/fail status is returned.
 */
export function validateBearerToken(token: string): INodeCredentialTestResult {
	if (!token) {
		return { status: 'Error', message: 'No bearer token provided.' };
	}
	const parts = token.split('.');
	if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
		return {
			status: 'Error',
			message: 'Token is not a well-formed JWT (expected three dot-separated segments).',
		};
	}
	let payload: Record<string, unknown>;
	try {
		const json = Buffer.from(parts[1], 'base64url').toString('utf8');
		payload = JSON.parse(json) as Record<string, unknown>;
	} catch {
		return { status: 'Error', message: 'Token payload is not valid base64url-encoded JSON.' };
	}
	const exp = payload.exp;
	if (typeof exp === 'number') {
		const nowSeconds = Math.floor(Date.now() / 1000);
		if (exp <= nowSeconds) {
			return { status: 'Error', message: 'Token has expired. Issue a fresh token and try again.' };
		}
	}
	return { status: 'OK', message: 'Token is a well-formed JWT and not expired.' };
}

function validateAgentName(name: string): void {
	// Only reached in Run Agent mode (blank Harness ARN), so a missing value is a
	// distinct case from a malformed one and deserves its own message.
	if (!name.trim()) {
		throw new ApplicationError(
			'Agent Name is required when Harness ARN is blank. Enter a name for the node to provision and reuse, or provide a Harness ARN to invoke an existing agent.',
		);
	}
	if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) {
		throw new ApplicationError(
			`Invalid agent name: "${name}". Must start with a letter and contain only letters, numbers, and underscores (max 40 chars).`,
		);
	}
}

function validateHarnessArn(arn: string): void {
	// Any partition: arn:aws: (commercial) and arn:aws-us-gov: (GovCloud).
	if (
		!/^arn:aws(-[a-z-]+)?:bedrock-agentcore:[a-z0-9-]+:\d{12}:harness\/[A-Za-z0-9_-]+$/.test(arn)
	) {
		throw new ApplicationError(
			`Invalid harness ARN: "${arn}". Expected format: arn:aws:bedrock-agentcore:<region>:<account-id>:harness/<harness-id>`,
		);
	}
}

function validateExecutionRoleArn(arn: string): void {
	if (!/^arn:aws(-[a-z-]+)?:iam::\d{12}:role\/[\w+=,.@\/-]+$/.test(arn)) {
		throw new ApplicationError(
			`Invalid execution role ARN: "${arn}". Expected format: arn:aws:iam::<account-id>:role/<role-name>`,
		);
	}
}

function validateEndpointName(name: string): void {
	if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(name)) {
		throw new ApplicationError(
			`Invalid endpoint name: "${name}". Must start with a letter and contain only letters, numbers, and underscores (max 48 chars).`,
		);
	}
}

/**
 * Resolves an existing harness for the given agent name by querying AWS.
 * This is the source of truth. Workflow static data is used as a fast-path
 * cache but its absence or staleness must never cause a CreateHarness call
 * when the harness already exists in the AWS account.
 */
async function resolveExistingHarness(
	controlClient: ControlClient,
	agentName: string,
): Promise<{ harnessId: string; arn: string; status: string } | null> {
	let nextToken: string | undefined;
	do {
		const resp = await controlClient.listHarnesses({ maxResults: 100, nextToken });
		const summaries = resp.harnesses ?? resp.harnessSummaries ?? resp.items ?? [];
		const match = summaries.find((h: any) => {
			const name = h.harnessName ?? h.name ?? h.harnessId ?? '';
			return name === agentName || name.startsWith(agentName + '-');
		});
		if (match) {
			const detail = await controlClient.getHarness(match.harnessId);
			const h = detail.harness ?? {};
			return {
				harnessId: h.harnessId,
				arn: h.arn,
				status: h.status ?? 'UNKNOWN',
			};
		}
		nextToken = resp.nextToken;
	} while (nextToken);

	return null;
}

/**
 * Reads the live harness back via GetHarness and distills the fields users care
 * about into a flat summary: the provisioned memory (incl. the managed-memory
 * ARN the service assigns), the resolved model, version, network mode, custom
 * container, and tool/skill counts. Best-effort — returns undefined on any
 * error so surfacing this never breaks the invoke result.
 */
async function getHarnessSummary(
	controlClient: ControlClient,
	harnessId: string,
): Promise<IDataObject | undefined> {
	try {
		const detail = await controlClient.getHarness(harnessId);
		return summarizeHarness(detail.harness ?? {});
	} catch {
		return undefined;
	}
}

function summarizeHarness(h: any): IDataObject {
	const summary: IDataObject = {};
	if (h.status) summary.status = h.status;
	if (h.harnessVersion) summary.version = h.harnessVersion;

	const mem = h.memory ?? {};
	if (mem.managedMemoryConfiguration) {
		const m = mem.managedMemoryConfiguration;
		summary.memory = {
			mode: 'managed',
			arn: m.arn,
			...(m.strategies ? { strategies: m.strategies } : {}),
			...(m.eventExpiryDuration !== undefined
				? { eventExpiryDuration: m.eventExpiryDuration }
				: {}),
		};
	} else if (mem.agentCoreMemoryConfiguration) {
		const m = mem.agentCoreMemoryConfiguration;
		summary.memory = {
			mode: 'byoArn',
			arn: m.arn,
			...(m.actorId ? { actorId: m.actorId } : {}),
		};
	} else if (mem.disabled) {
		summary.memory = { mode: 'disabled' };
	}

	const model = h.model ?? {};
	const providerKey = Object.keys(model)[0];
	if (providerKey) {
		const providerNames: Record<string, string> = {
			bedrockModelConfig: 'bedrock',
			openAiModelConfig: 'openai',
			geminiModelConfig: 'gemini',
			liteLlmModelConfig: 'litellm',
		};
		summary.model = {
			provider: providerNames[providerKey] ?? providerKey,
			modelId: model[providerKey]?.modelId,
			...(model[providerKey]?.apiFormat ? { apiFormat: model[providerKey].apiFormat } : {}),
		};
	}

	const networkMode = h.environment?.agentCoreRuntimeEnvironment?.networkConfiguration?.networkMode;
	if (networkMode) summary.networkMode = networkMode;

	const containerUri = h.environmentArtifact?.containerConfiguration?.containerUri;
	if (containerUri) summary.containerUri = containerUri;

	// `configuredToolCount` counts the tools this node configured. It is NOT the
	// number of tools the agent can reach: every harness session also has the
	// built-in shell and file editor inside its microVM, which is why a session
	// can show `toolUses` entries while this count is 0. `builtInToolsAvailable`
	// records that so the summary cannot be read as "the agent has no tools".
	// Reported by n8n partner engineering, August 2026.
	if (Array.isArray(h.tools)) {
		summary.configuredToolCount = h.tools.length;
		// Retained for compatibility with workflows that read the old field.
		summary.toolCount = h.tools.length;
	}
	summary.builtInToolsAvailable = true;
	if (Array.isArray(h.skills)) summary.skillCount = h.skills.length;
	if (h.truncation?.strategy) summary.truncation = h.truncation;

	return summary;
}

function applyInvocationOverrides(summary: IDataObject, cfg: ResolvedConfig): void {
	if (cfg.modelConfig) {
		const sum = summarizeHarness({ model: cfg.modelConfig });
		if (sum.model) summary.model = sum.model;
	}
	if (cfg.tools.length > 0) {
		summary.configuredToolCount = cfg.tools.length;
		summary.toolCount = cfg.tools.length;
	}
	if (cfg.skills.length > 0) summary.skillCount = cfg.skills.length;
}

/** Extracts the harnessId (the `<name>-<10char>` suffix) from a harness ARN. */
function memoryIdFromArn(arn: string | undefined): string | undefined {
	if (!arn) return undefined;
	const idx = arn.lastIndexOf('memory/');
	return idx === -1 ? undefined : arn.slice(idx + 'memory/'.length);
}

function harnessIdFromArn(arn: string): string {
	const idx = arn.lastIndexOf('harness/');
	return idx === -1 ? '' : arn.slice(idx + 'harness/'.length);
}

function resolveSessionId(input: string): string {
	if (!input) return randomUUID();

	const isValid = /^[A-Za-z0-9_-]+$/.test(input);
	const hash = createHash('sha256').update(input).digest('hex');
	let sessionId: string;

	if (isValid && input.length >= 33) {
		sessionId = input.slice(0, 128);
	} else if (isValid) {
		sessionId = `${input}-${hash}`.slice(0, 128);
	} else {
		const sanitized = input.replace(/[^A-Za-z0-9_-]/g, '_');
		sessionId = `${sanitized.slice(0, 63)}-${hash}`;
	}

	return sessionId;
}

/* ----- provisioning payload builders ----- */

interface ProvisionInput {
	modelConfig?: IDataObject;
	systemPrompt: string;
	tools: ToolConfig[];
	skills: IDataObject[];
	memoryConfig?: IDataObject;
	memoryUpdate?: IDataObject;
	environment?: IDataObject;
	environmentArtifact?: IDataObject;
	environmentArtifactUpdate?: IDataObject;
	environmentUpdate?: IDataObject;
	maxIterations?: number;
	maxTokens?: number;
	timeoutSeconds?: number;
	harnessOptions: HarnessOptions;
}

async function createHarness(
	controlClient: ControlClient,
	agentName: string,
	executionRoleArn: string,
	input: ProvisionInput,
	desiredHash: string,
): Promise<HarnessRecord> {
	const payload: IDataObject = {
		harnessName: agentName,
		executionRoleArn,
		...systemPromptField(input.systemPrompt),
	};
	if (input.modelConfig) payload.model = input.modelConfig;
	if (input.tools.length > 0) payload.tools = input.tools;
	if (input.skills.length > 0) payload.skills = input.skills;
	if (input.memoryConfig) payload.memory = input.memoryConfig;
	if (input.environment) payload.environment = input.environment;
	if (input.environmentArtifact) payload.environmentArtifact = input.environmentArtifact;
	if (input.maxIterations !== undefined) payload.maxIterations = input.maxIterations;
	if (input.maxTokens !== undefined) payload.maxTokens = input.maxTokens;
	if (input.timeoutSeconds !== undefined) payload.timeoutSeconds = input.timeoutSeconds;

	const response = await controlClient.createHarness(
		withHarnessOptions(payload, input.harnessOptions, 'create'),
	);
	const harness = response.harness ?? {};
	if (!harness.harnessId || !harness.arn) {
		throw new ApplicationError('CreateHarness did not return harnessId and arn');
	}

	const ready = await waitForHarnessReady(controlClient, harness.harnessId);
	if (ready.status !== 'READY') {
		throw new ApplicationError(
			`Harness ${harness.harnessId} reached terminal state ${ready.status}: ${ready.failureReason}`,
		);
	}

	return {
		harnessId: harness.harnessId,
		arn: harness.arn,
		configHash: desiredHash,
	};
}

async function updateHarness(
	controlClient: ControlClient,
	harnessId: string,
	arn: string,
	input: ProvisionInput,
	desiredHash: string,
): Promise<HarnessRecord> {
	const payload: IDataObject = {
		...systemPromptField(input.systemPrompt),
	};
	if (input.modelConfig) payload.model = input.modelConfig;
	if (input.tools.length > 0) payload.tools = input.tools;
	if (input.skills.length > 0) payload.skills = input.skills;
	// Memory + environmentArtifact use the optionalValue wrapper on update.
	if (input.memoryUpdate) payload.memory = input.memoryUpdate;
	// Always send `environment`. An omitted field on UpdateHarness means "keep the
	// stored value", so omitting it stranded a harness in its VPC after the
	// credential was switched back to Public.
	if (input.environmentUpdate) payload.environment = input.environmentUpdate;
	if (input.environmentArtifactUpdate) {
		payload.environmentArtifact = input.environmentArtifactUpdate;
	}
	if (input.maxIterations !== undefined) payload.maxIterations = input.maxIterations;
	if (input.maxTokens !== undefined) payload.maxTokens = input.maxTokens;
	if (input.timeoutSeconds !== undefined) payload.timeoutSeconds = input.timeoutSeconds;

	await controlClient.updateHarness(
		harnessId,
		withHarnessOptions(payload, input.harnessOptions, 'update'),
	);

	const ready = await waitForHarnessReady(controlClient, harnessId);
	if (ready.status !== 'READY') {
		throw new ApplicationError(
			`Harness ${harnessId} update reached terminal state ${ready.status}: ${ready.failureReason}`,
		);
	}

	return { harnessId, arn, configHash: desiredHash };
}

/* ----- invoke payload builder ----- */

/**
 * Allowed tools for Invoke Existing. A restricted list disables every configured
 * tool it does not name, so the harness's own tools must be included. When the
 * invocation overrides Tools, those are the configured tools; otherwise they are
 * read from GetHarness. GetHarness is only called when a restriction is set.
 */
async function resolveInvokeExistingAllowedTools(
	controlClient: ControlClient,
	harnessArn: string,
	cfg: ResolvedConfig,
): Promise<string[] | undefined> {
	if (cfg.builtInTools === undefined && parseSelectors(cfg.toolSelectors).length === 0) {
		return undefined;
	}
	let configuredToolNames = cfg.tools.map((t) => t.name);
	if (configuredToolNames.length === 0) {
		const response = await controlClient.getHarness(harnessIdFromArn(harnessArn));
		const harnessTools = (response?.harness?.tools ?? []) as Array<{ name?: string }>;
		configuredToolNames = harnessTools.map((t) => t.name).filter((n): n is string => !!n);
	}
	return buildAllowedTools({
		builtIns: cfg.builtInTools,
		extraSelectors: cfg.toolSelectors,
		configuredToolNames,
	});
}

/**
 * Records the effective per-invocation tool restriction in the output, so a
 * workflow (or someone testing in the editor) can see what the agent was
 * allowed to use. `builtInToolsAvailable` is corrected when the list leaves out
 * every built-in tool; it otherwise describes the harness default.
 */
function describeAllowedTools(
	output: IDataObject,
	allowedTools: string[] | undefined,
): IDataObject {
	if (allowedTools === undefined) return output;
	const allowsBuiltIns = allowedTools.some(
		(s) => s === '*' || !s.startsWith('@') || s.startsWith('@builtin'),
	);
	const harness = output.harness as IDataObject | undefined;
	return {
		...output,
		allowedTools,
		...(harness ? { harness: { ...harness, builtInToolsAvailable: allowsBuiltIns } } : {}),
	};
}

/**
 * `systemPrompt` for Create/UpdateHarness. A blank prompt is omitted so the
 * harness uses AgentCore's managed system prompt (node version 3). On update,
 * omission keeps the stored prompt, so clearing a prompt that was set earlier
 * does not restore the managed one; Force Recreate does.
 */
function systemPromptField(systemPrompt: string): IDataObject {
	return systemPrompt.trim() ? { systemPrompt: [{ text: systemPrompt }] } : {};
}

interface InvokePayloadInput {
	harnessArn: string;
	runtimeSessionId: string;
	messages: IDataObject[];
	modelConfig?: IDataObject;
	systemPrompt?: string;
	tools?: ToolConfig[];
	skills?: IDataObject[];
	allowedTools?: string[];
	actorId?: string;
	qualifier?: string;
	maxIterations?: number;
	maxTokens?: number;
	timeoutSeconds?: number;
}

function buildInvokePayload(input: InvokePayloadInput): IDataObject {
	const payload: IDataObject = {
		harnessArn: input.harnessArn,
		runtimeSessionId: input.runtimeSessionId,
		messages: input.messages,
	};

	if (input.qualifier) payload.qualifier = input.qualifier;
	if (input.modelConfig) payload.model = input.modelConfig;
	if (input.systemPrompt) payload.systemPrompt = [{ text: input.systemPrompt }];
	if (input.tools && input.tools.length > 0) payload.tools = input.tools;
	if (input.skills && input.skills.length > 0) payload.skills = input.skills;
	// An empty list is meaningful (no tools at all), so send it whenever defined;
	// dropping it would silently mean "unrestricted".
	if (input.allowedTools !== undefined) payload.allowedTools = input.allowedTools;
	if (input.actorId) payload.actorId = input.actorId;
	if (input.maxIterations !== undefined) payload.maxIterations = input.maxIterations;
	if (input.maxTokens !== undefined) payload.maxTokens = input.maxTokens;
	if (input.timeoutSeconds !== undefined) payload.timeoutSeconds = input.timeoutSeconds;

	return payload;
}
