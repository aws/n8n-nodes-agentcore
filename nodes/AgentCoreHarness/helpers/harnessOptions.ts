/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { ApplicationError, type IDataObject } from 'n8n-workflow';

/**
 * Builders for harness-level options that are not tools, skills, memory, or
 * environment: `allowedTools`, `truncation`, and `tags`.
 *
 * Shapes verified against @aws-sdk/client-bedrock-agentcore-control@3.1173.0
 * (CreateHarnessRequest, UpdateHarnessRequest, InvokeHarnessRequest) and the
 * harness tools / models documentation.
 */

/** Built-in tools documented for the harness managed tool set (selector names). */
export const BUILT_IN_TOOLS = [
	'shell',
	'read',
	'write',
	'edit',
	'todo_write',
	'retrieve_context',
	'subagent',
	'web_fetch',
] as const;

/** Splits a comma- or newline-separated selector list, trimmed and de-duplicated. */
export function parseSelectors(raw: string | undefined): string[] {
	if (!raw) return [];
	return Array.from(
		new Set(
			raw
				.split(/[\n,]/)
				.map((s) => s.trim())
				.filter(Boolean),
		),
	);
}

export interface AllowedToolsInput {
	/**
	 * Built-in tools to allow. `undefined` means the option was not added, so the
	 * built-in set is not restricted. An empty array means "no built-in tools".
	 */
	builtIns?: string[];
	/** Extra selectors, for example `@my-mcp-server/read_*`. */
	extraSelectors?: string;
	/** Names of the tools configured for this invocation (node tools or harness tools). */
	configuredToolNames: string[];
}

/**
 * Builds the per-invocation `allowedTools` list, or `undefined` for "no
 * restriction" (the service then allows every configured tool plus the managed
 * built-in set).
 *
 * Any restricted list also disables every configured tool it does not match,
 * and a plain name only matches built-in tools. A configured tool is matched by
 * `@<tool name>` (verified against the live service: `code_interpreter` does
 * not re-enable a configured Code Interpreter, `@code_interpreter` does). Users
 * restrict built-ins here, not the tools they configured on purpose, so every
 * configured tool is added as `@<name>` unless an extra selector already scopes
 * it (`@<name>` or `@<name>/...`), which lets users narrow an MCP server or
 * Gateway to some of its tools.
 */
export function buildAllowedTools(input: AllowedToolsInput): string[] | undefined {
	const extras = parseSelectors(input.extraSelectors);
	if (input.builtIns === undefined && extras.length === 0) return undefined;

	const selectors = [...(input.builtIns ?? []), ...extras];
	for (const name of input.configuredToolNames) {
		const scoped = selectors.some((s) => s === `@${name}` || s.startsWith(`@${name}/`));
		if (!scoped) selectors.push(`@${name}`);
	}
	return Array.from(new Set(selectors));
}

export type TruncationStrategy = 'none' | 'sliding_window' | 'summarization';

/**
 * Builds the `truncation` configuration (HarnessTruncationConfiguration) from
 * the Truncation group in Provisioning Options:
 *   { strategy: 'none' }
 *   { strategy: 'sliding_window', config: { slidingWindow: { messagesCount? } } }
 *   { strategy: 'summarization', config: { summarization: { summaryRatio?,
 *       preserveRecentMessages?, summarizationSystemPrompt? } } }
 *
 * `group` is the fixedCollection value, `{ config: { strategy, ... } }`.
 * Returns `undefined` when the group was not added, so the field is omitted and
 * the harness applies its managed context-management policy.
 */
export function buildTruncation(group: IDataObject | undefined): IDataObject | undefined {
	const cfg = group?.config as IDataObject | undefined;
	if (!cfg) return undefined;
	const strategy = ((cfg.strategy as string) || 'sliding_window') as TruncationStrategy;
	switch (strategy) {
		case 'none':
			return { strategy: 'none' };
		case 'summarization': {
			const summarization: IDataObject = {};
			// Ranges are not documented in the API model, so the service validates them.
			const ratio = numberOrUndef(cfg.summaryRatio);
			if (ratio !== undefined) summarization.summaryRatio = ratio;
			const preserve = wholeNumber(cfg.preserveRecentMessages, 'Preserve Recent Messages');
			if (preserve !== undefined) summarization.preserveRecentMessages = preserve;
			const prompt = ((cfg.summarizationSystemPrompt as string) || '').trim();
			if (prompt) summarization.summarizationSystemPrompt = prompt;
			return { strategy: 'summarization', config: { summarization } };
		}
		case 'sliding_window':
		default: {
			const slidingWindow: IDataObject = {};
			const messagesCount = wholeNumber(cfg.messagesCount, 'Window Size');
			if (messagesCount !== undefined) slidingWindow.messagesCount = messagesCount;
			return { strategy: 'sliding_window', config: { slidingWindow } };
		}
	}
}

/**
 * Parses the Tags (JSON) field into a string-to-string map for CreateHarness.
 * Returns `undefined` when empty. Non-string values are rejected rather than
 * coerced, so a typo such as a nested object is reported instead of sent.
 */
export function parseTags(raw: unknown): Record<string, string> | undefined {
	if (raw === undefined || raw === null || raw === '') return undefined;
	let parsed: unknown = raw;
	if (typeof raw === 'string') {
		if (raw.trim() === '') return undefined;
		try {
			parsed = JSON.parse(raw);
		} catch {
			// Reported below as "must be a JSON object", outside the catch clause.
			parsed = undefined;
		}
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new ApplicationError('Tags must be a JSON object, for example {"team": "support"}.');
	}
	const tags: Record<string, string> = {};
	for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (key.startsWith(NODE_TAG_PREFIX)) {
			throw new ApplicationError(`Tag "${key}" uses a prefix reserved for the node's own state.`);
		}
		if (typeof value !== 'string') {
			throw new ApplicationError(`Tag "${key}" must have a string value.`);
		}
		tags[key] = value;
	}
	return Object.keys(tags).length > 0 ? tags : undefined;
}

function numberOrUndef(value: unknown): number | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	const n = Number(value);
	return Number.isNaN(n) ? undefined : n;
}

function wholeNumber(value: unknown, label: string): number | undefined {
	const n = numberOrUndef(value);
	if (n === undefined) return undefined;
	if (!Number.isInteger(n) || n < 0) {
		throw new ApplicationError(`${label} must be a whole number, got ${n}.`);
	}
	return n;
}

export interface HarnessOptions {
	truncation?: IDataObject;
	tags?: Record<string, string>;
	/** Lifecycle hooks to set; an empty list means none configured in n8n. */
	hooks?: IDataObject[];
	/**
	 * True when the node applied hooks to this harness earlier. Only then does an
	 * empty Hooks field send `hooks: []` (remove all) on update; otherwise hooks
	 * configured outside n8n are kept.
	 */
	managesHooks?: boolean;
}

/**
 * Adds `truncation` and `tags` to a CreateHarness or UpdateHarness payload.
 * Returns a new object; `payload` is not mutated.
 *
 * Truncation is sent whenever configured. UpdateHarness has no value meaning
 * "back to the managed default", so removing it keeps the stored setting.
 * Tags go on CreateHarness only; later changes are applied with
 * TagResource / UntagResource (see `syncTags`), which needs no harness update.
 * Allowed tools are not set on the harness at all: they are sent on every
 * InvokeHarness instead, so changing them never triggers an update.
 */
export function withHarnessOptions(
	payload: IDataObject,
	options: HarnessOptions,
	mode: 'create' | 'update',
): IDataObject {
	const out: IDataObject = { ...payload };
	if (options.truncation) out.truncation = options.truncation;
	if (mode === 'create' && options.tags) out.tags = options.tags;
	// UpdateHarness: a supplied list replaces the stored hooks, [] removes them,
	// and omission keeps them. Never remove hooks the node did not set.
	if (options.hooks && options.hooks.length > 0) {
		out.hooks = options.hooks;
	} else if (mode === 'update' && options.managesHooks) {
		out.hooks = [];
	}
	return out;
}

export interface TagClient {
	tagResource(resourceArn: string, tags: Record<string, string>): Promise<unknown>;
	untagResource(resourceArn: string, tagKeys: string[]): Promise<unknown>;
}

/**
 * Brings the harness tags in line with the Tags field and returns the tags to
 * remember for next time.
 *
 * `stored` is what the node last applied. It is `undefined` for a harness the
 * node created before tag sync existed or adopted by name, in which case tags
 * are only added or overwritten, never removed, so tags set outside n8n are not
 * deleted. Tags copied to the managed runtime and memory at creation are not
 * changed; TagResource applies to the harness itself.
 */
export async function syncTags(
	client: TagClient,
	resourceArn: string,
	stored: Record<string, string> | undefined,
	desired: Record<string, string> | undefined,
): Promise<Record<string, string>> {
	const want = desired ?? {};
	const toSet: Record<string, string> = {};
	for (const [k, v] of Object.entries(want)) {
		if (stored?.[k] !== v) toSet[k] = v;
	}
	const toRemove = stored ? Object.keys(stored).filter((k) => !(k in want)) : [];
	if (Object.keys(toSet).length > 0) await client.tagResource(resourceArn, toSet);
	if (toRemove.length > 0) await client.untagResource(resourceArn, toRemove);
	return want;
}

export type HookEventType =
	| 'before_invocation'
	| 'before_tool_call'
	| 'after_tool_call'
	| 'after_invocation';

/** API union member for each lifecycle event (HarnessHook). */
const HOOK_MEMBER: Record<HookEventType, string> = {
	before_invocation: 'beforeInvocation',
	before_tool_call: 'beforeToolCall',
	after_tool_call: 'afterToolCall',
	after_invocation: 'afterInvocation',
};

/** Documented limit: a harness supports up to 20 hooks. */
export const MAX_HOOKS = 20;

const TARGET_ARN: Record<string, { pattern: RegExp; example: string }> = {
	lambda: {
		pattern: /^arn:aws[a-z-]*:lambda:[a-z0-9-]+:\d{12}:function:[^/\s]+$/,
		example: 'arn:aws:lambda:<region>:<account-id>:function:<name>',
	},
	sns: {
		pattern: /^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[^/\s]+$/,
		example: 'arn:aws:sns:<region>:<account-id>:<topic>',
	},
	eventBridge: {
		pattern: /^arn:aws[a-z-]*:events:[a-z0-9-]+:\d{12}:event-bus\/[^\s]+$/,
		example: 'arn:aws:events:<region>:<account-id>:event-bus/<name>',
	},
};

/**
 * Builds the harness `hooks` list (HarnessHook[]) from the Lifecycle Hooks
 * field. Each hook is `{ <eventMember>: { name, target: { lambda | sns |
 * eventBridge } } }`. Lambda targets are the only blocking ones and accept
 * `timeoutSeconds` (1 to 900, service default 60) and `failureMode`
 * (`deny` default, or `allow`).
 *
 * Validates the documented limits up front (at most 20 hooks, unique names,
 * timeout range) and that each ARN matches its target type, so a typo fails in
 * n8n instead of after a multi-minute harness update.
 */
export function buildHooks(hooksUi: IDataObject | undefined): IDataObject[] {
	const entries = ((hooksUi?.hook as IDataObject[] | undefined) ?? []).filter(Boolean);
	if (entries.length > MAX_HOOKS) {
		throw new ApplicationError(
			`A harness supports at most ${MAX_HOOKS} lifecycle hooks; ${entries.length} are configured.`,
		);
	}
	const names = new Set<string>();
	return entries.map((entry, i) => {
		const label = `Lifecycle hook ${i + 1}`;
		const event = (entry.event as HookEventType) || 'before_tool_call';
		const member = HOOK_MEMBER[event];
		if (!member) throw new ApplicationError(`${label}: unknown event "${event}".`);

		const name = ((entry.name as string) || '').trim();
		if (!name) throw new ApplicationError(`${label}: Name is required.`);
		if (names.has(name)) {
			throw new ApplicationError(`Lifecycle hook names must be unique; "${name}" is used twice.`);
		}
		names.add(name);

		const targetType = (entry.targetType as string) || 'lambda';
		const spec = TARGET_ARN[targetType];
		if (!spec) throw new ApplicationError(`${label}: unknown target type "${targetType}".`);
		const arn = ((entry.targetArn as string) || '').trim();
		if (!spec.pattern.test(arn)) {
			throw new ApplicationError(
				`${label} ("${name}"): Target ARN "${arn}" is not a valid ${targetType} ARN. Expected ${spec.example}.`,
			);
		}

		const target: IDataObject = { arn };
		if (targetType === 'lambda') {
			const timeout = entry.lambdaTimeoutSeconds;
			if (timeout !== undefined && timeout !== null && timeout !== '') {
				const n = Number(timeout);
				if (!Number.isInteger(n) || n < 1 || n > 900) {
					throw new ApplicationError(
						`${label} ("${name}"): Lambda Timeout must be a whole number from 1 to 900 seconds, got ${timeout}.`,
					);
				}
				target.timeoutSeconds = n;
			}
			const failureMode = (entry.failureMode as string) || 'deny';
			if (failureMode !== 'deny' && failureMode !== 'allow') {
				throw new ApplicationError(`${label} ("${name}"): Failure Mode must be deny or allow.`);
			}
			target.failureMode = failureMode;
		}
		return { [member]: { name, target: { [targetType]: target } } };
	});
}

/**
 * Tags the node writes on harnesses it manages, so its state survives where n8n
 * does not keep workflow static data: manual executions from the editor never
 * save it, so without these every editor run re-adopts the harness and forces a
 * multi-minute UpdateHarness. Kept separate from the user's Tags field, which
 * never adds or removes them.
 */
export const NODE_TAG_CONFIG_HASH = 'n8n-nodes-agentcore:config-hash';
export const NODE_TAG_MANAGES_HOOKS = 'n8n-nodes-agentcore:manages-hooks';
/** Comma-separated keys of the user tags the node applied (from the Tags field). */
export const NODE_TAG_APPLIED_KEYS = 'n8n-nodes-agentcore:tag-keys';
const NODE_TAG_PREFIX = 'n8n-nodes-agentcore:';
/** AWS tag values are limited to 256 characters. */
const MAX_TAG_VALUE = 256;

export interface NodeHarnessState {
	configHash: string;
	managesHooks: boolean;
	/**
	 * User tags the node applied earlier, with their current values, or
	 * undefined when unknown (never removed then).
	 */
	appliedTags?: Record<string, string>;
}

export interface NodeTagClient extends TagClient {
	listTagsForResource(resourceArn: string): Promise<unknown>;
}

/**
 * Reads the node's state tags from a harness it is adopting. Best-effort: any
 * error (for example a policy without ListTagsForResource) returns an empty
 * hash, which forces one UpdateHarness, the pre-0.5.0 behaviour.
 */
export async function readNodeState(
	client: NodeTagClient,
	resourceArn: string,
): Promise<NodeHarnessState> {
	let tags: Record<string, string> = {};
	try {
		const resp = (await client.listTagsForResource(resourceArn)) as {
			tags?: Record<string, string>;
		};
		tags = resp?.tags ?? {};
	} catch {
		tags = {};
	}
	const keysTag = tags[NODE_TAG_APPLIED_KEYS];
	let appliedTags: Record<string, string> | undefined;
	if (keysTag !== undefined) {
		appliedTags = {};
		for (const key of decodeKeyList(keysTag)) {
			if (key in tags) appliedTags[key] = tags[key];
		}
	}
	return {
		configHash: tags[NODE_TAG_CONFIG_HASH] ?? '',
		managesHooks: tags[NODE_TAG_MANAGES_HOOKS] === 'true',
		appliedTags,
	};
}

/**
 * Records the node's state on the harness after a create or update.
 * Best-effort: a policy without TagResource only loses the optimisation.
 */
export async function writeNodeState(
	client: NodeTagClient,
	resourceArn: string,
	state: NodeHarnessState,
): Promise<void> {
	// The hash goes in its own call so that nothing about the key list can stop
	// it being recorded: AgentCore rejects the whole TagResource call if any one
	// value has a character outside letters, digits, spaces and _ . : / = + - @.
	await bestEffortTag(client, resourceArn, {
		[NODE_TAG_CONFIG_HASH]: state.configHash,
		[NODE_TAG_MANAGES_HOOKS]: String(state.managesHooks),
	});
	if (!state.appliedTags) return;
	const keys = encodeKeyList(Object.keys(state.appliedTags));
	// Too many keys to record: leave the key list out, so removal falls back to
	// "never remove" rather than recording a truncated, wrong list.
	if (keys.length > MAX_TAG_VALUE) return;
	await bestEffortTag(client, resourceArn, { [NODE_TAG_APPLIED_KEYS]: keys });
}

async function bestEffortTag(
	client: NodeTagClient,
	resourceArn: string,
	tags: Record<string, string>,
): Promise<void> {
	try {
		await client.tagResource(resourceArn, tags);
	} catch {
		// Ignored on purpose: a policy without TagResource only loses the optimisation.
	}
}

/**
 * Tag keys may themselves contain spaces, `:` and `/`, so no allowed character
 * works as a separator. base64url of a JSON array uses only letters, digits,
 * `-` and `_`, all of which AgentCore accepts in a tag value.
 */
export function encodeKeyList(keys: string[]): string {
	return Buffer.from(JSON.stringify(keys), 'utf8').toString('base64url');
}

export function decodeKeyList(value: string): string[] {
	try {
		const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
		return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
	} catch {
		return [];
	}
}
