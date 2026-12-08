/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { AgentCoreHarness } from '../nodes/AgentCoreHarness/AgentCoreHarness.node';
import { buildFrame, streamOf } from './fixtures/eventStreamFrames';

/**
 * Node-level tests: drive the real `execute()` with a minimal IExecuteFunctions
 * and an in-memory AgentCore. They pin the wiring that the builder tests
 * cannot see: which request each option lands on (CreateHarness, UpdateHarness,
 * TagResource, InvokeHarness), and that an unchanged workflow makes no
 * mutating calls.
 */

const ARN = 'arn:aws:bedrock-agentcore:us-west-2:111122223333:harness/agent-abc1234567';
const HARNESS_ID = 'agent-abc1234567';

interface SentRequest {
	method: string;
	path: string;
	query: URLSearchParams;
	body?: IDataObject;
}

/** A tiny stand-in for the AgentCore control and data planes. */
class FakeAgentCore {
	requests: SentRequest[] = [];
	harness?: IDataObject;
	endpoints: Record<string, IDataObject> = {};
	memoryAlive = true;
	tags: Record<string, string> = {};
	/** Extra stream events to emit before messageStop, e.g. hookEvent frames. */
	extraEvents: Array<{ type: string; payload: unknown }> = [];

	httpRequest = async (options: IDataObject) => {
		const url = new URL(options.url as string);
		const body = options.body ? (JSON.parse(options.body as string) as IDataObject) : undefined;
		const method = options.method as string;
		const path = decodeURIComponent(url.pathname);
		this.requests.push({ method, path, query: url.searchParams, body });
		const json = (b: unknown) => ({ statusCode: 200, headers: {}, body: JSON.stringify(b) });

		if (path === '/harnesses/invoke') {
			return {
				statusCode: 200,
				headers: {},
				body: streamOf(
					buildFrame(
						{ ':message-type': 'event', ':event-type': 'contentBlockDelta' },
						{ contentBlockIndex: 0, delta: { text: 'ok' } },
					),
					...this.extraEvents.map((e) =>
						buildFrame({ ':message-type': 'event', ':event-type': e.type }, e.payload),
					),
					buildFrame(
						{ ':message-type': 'event', ':event-type': 'messageStop' },
						{ stopReason: 'end_turn' },
					),
					buildFrame(
						{ ':message-type': 'event', ':event-type': 'metadata' },
						{ usage: { inputTokens: 3, outputTokens: 1 }, metrics: { latencyMs: 5 } },
					),
				),
			};
		}
		if (method === 'GET' && path === '/harnesses') {
			return json({
				harnesses: this.harness
					? [{ harnessId: HARNESS_ID, harnessName: 'agent', arn: ARN, status: 'READY' }]
					: [],
			});
		}
		if (method === 'POST' && path === '/harnesses') {
			this.harness = {
				...body,
				harnessId: HARNESS_ID,
				arn: ARN,
				status: 'READY',
				harnessVersion: '1',
			};
			Object.assign(this.tags, (body?.tags as Record<string, string>) ?? {});
			return json({ harness: this.harness });
		}
		const notFound = () => ({
			statusCode: 404,
			headers: { 'x-amzn-errortype': 'ResourceNotFoundException:' },
			body: JSON.stringify({ message: 'not found' }),
		});
		if (method === 'GET' && path === `/harnesses/${HARNESS_ID}`) {
			return this.harness ? json({ harness: this.harness }) : notFound();
		}
		if (method === 'DELETE' && path === `/harnesses/${HARNESS_ID}`) {
			if (url.searchParams.get('deleteManagedMemory') === 'true') this.memoryAlive = false;
			this.harness = undefined;
			return json({});
		}
		if (method === 'GET' && path.startsWith('/memories/')) {
			return this.memoryAlive ? json({ memory: { status: 'ACTIVE' } }) : notFound();
		}
		if (method === 'PATCH' && path === `/harnesses/${HARNESS_ID}`) {
			this.harness = { ...this.harness, ...body };
			return json({ harness: this.harness });
		}
		if (path.startsWith('/tags/')) {
			if (method === 'GET') return json({ tags: { ...this.tags } });
			if (method === 'POST') {
				const incoming = (body?.tags as Record<string, string>) ?? {};
				// Same rule as the real service: one bad character rejects the whole call.
				const ok = /^[\p{L}\p{N}\s_.:/=+\-@]*$/u;
				if (Object.entries(incoming).some(([k, v]) => !ok.test(k) || !ok.test(v))) {
					return {
						statusCode: 400,
						headers: { 'x-amzn-errortype': 'BadRequestException:' },
						body: JSON.stringify({
							message:
								'Tags can only contain letters, numbers, spaces, and the following special characters: _ . : / = + - @',
						}),
					};
				}
				Object.assign(this.tags, incoming);
			}
			if (method === 'DELETE')
				for (const k of url.searchParams.getAll('tagKeys')) delete this.tags[k];
			return { statusCode: 204, headers: {}, body: '' };
		}
		const ep = path.match(/^\/harnesses\/[^/]+\/endpoints(?:\/([^/]+))?$/);
		if (ep) {
			const name = ep[1];
			if (method === 'GET' && name) {
				const found = this.endpoints[name];
				if (!found) {
					return {
						statusCode: 404,
						headers: { 'x-amzn-errortype': 'ResourceNotFoundException:' },
						body: JSON.stringify({ message: 'not found' }),
					};
				}
				return json({ endpoint: { ...found, status: 'READY' } });
			}
			if (method === 'GET') return json({ endpoints: Object.values(this.endpoints) });
			if (method === 'POST') {
				this.endpoints[body!.endpointName as string] = { ...body };
				return json({ endpoint: { ...body, status: 'CREATING' } });
			}
			if (method === 'PATCH' && name) {
				this.endpoints[name] = { ...this.endpoints[name], ...body };
				return json({ endpoint: { ...this.endpoints[name], status: 'UPDATING' } });
			}
		}
		throw new Error(`unexpected request ${method} ${path}`);
	};

	mutations() {
		return this.requests.filter((r) => r.method !== 'GET' && r.path !== '/harnesses/invoke');
	}
	invokes() {
		return this.requests.filter((r) => r.path === '/harnesses/invoke');
	}
	reset() {
		this.requests = [];
	}
}

const BASE_PARAMS: IDataObject = {
	harnessArn: '',
	agentName: 'agent',
	modelProvider: 'bedrock',
	modelId: 'global.anthropic.claude-sonnet-4-6',
	modelOptions: {},
	systemPrompt: 'You are a test agent.',
	prompt: 'hello',
	addTools: true,
	tools: { tool: [{ type: 'agentcore_code_interpreter', name: 'code_interpreter' }] },
	addSkills: false,
	skills: {},
	sessionId: 'session-1',
	authentication: 'awsSigV4',
	additionalOptions: {},
	toolResults: {},
	provisioningOptions: { memoryMode: 'disabled' },
};

async function execute(
	fake: FakeAgentCore,
	staticData: IDataObject,
	params: IDataObject,
	typeVersion = 2,
) {
	const p = { ...BASE_PARAMS, ...params };
	const ctx = {
		getInputData: () => [{ json: {} }],
		getCredentials: async () => ({
			accessKeyId: 'AKID',
			secretAccessKey: 'secret',
			region: 'us-west-2',
			executionRoleArn: 'arn:aws:iam::111122223333:role/HarnessRole',
			networkMode: 'PUBLIC',
		}),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name in p ? p[name] : fallback,
		getWorkflowStaticData: () => staticData,
		getNode: () => ({
			name: 'AgentCore',
			type: 'agentCoreHarness',
			typeVersion,
			parameters: {},
		}),
		continueOnFail: () => false,
		helpers: { httpRequest: fake.httpRequest },
	} as unknown as IExecuteFunctions;
	const [[item]] = await new AgentCoreHarness().execute.call(ctx);
	return item.json as IDataObject;
}

describe('Run Agent wiring', () => {
	let fake: FakeAgentCore;
	let staticData: IDataObject;
	beforeEach(() => {
		fake = new FakeAgentCore();
		staticData = {};
	});

	it('sends truncation and tags on CreateHarness, allowed tools only on InvokeHarness', async () => {
		const out = await execute(fake, staticData, {
			additionalOptions: { allowedBuiltInTools: ['read'] },
			provisioningOptions: {
				memoryMode: 'disabled',
				truncation: { config: { strategy: 'sliding_window', messagesCount: 8 } },
				tags: '{"team":"a"}',
			},
		});

		const create = fake.mutations().find((r) => r.method === 'POST' && r.path === '/harnesses');
		expect(create?.body?.truncation).toEqual({
			strategy: 'sliding_window',
			config: { slidingWindow: { messagesCount: 8 } },
		});
		expect(create?.body?.tags).toEqual({ team: 'a' });
		expect(create?.body).not.toHaveProperty('allowedTools');

		// The configured Code Interpreter is kept available as @<name>.
		expect(fake.invokes()[0].body?.allowedTools).toEqual(['read', '@code_interpreter']);
		expect(out.allowedTools).toEqual(['read', '@code_interpreter']);
		expect(out.tags).toEqual({ team: 'a' });
		expect((out.harness as IDataObject).truncation).toEqual({
			strategy: 'sliding_window',
			config: { slidingWindow: { messagesCount: 8 } },
		});
	});

	it('changing allowed tools makes no harness mutation', async () => {
		await execute(fake, staticData, { additionalOptions: { allowedBuiltInTools: ['read'] } });
		fake.reset();

		await execute(fake, staticData, {
			additionalOptions: { allowedBuiltInTools: ['read', 'shell'] },
		});
		expect(fake.mutations()).toEqual([]);
		expect(fake.invokes()[0].body?.allowedTools).toEqual(['read', 'shell', '@code_interpreter']);
	});

	it('sends an empty list for "no built-ins and no configured tools"', async () => {
		const out = await execute(fake, staticData, {
			addTools: false,
			additionalOptions: { allowedBuiltInTools: [] },
		});
		expect(fake.invokes()[0].body?.allowedTools).toEqual([]);
		expect((out.harness as IDataObject).builtInToolsAvailable).toBe(false);
	});

	it('omits allowedTools entirely when the option is not added', async () => {
		const out = await execute(fake, staticData, {});
		expect(fake.invokes()[0].body).not.toHaveProperty('allowedTools');
		expect(out).not.toHaveProperty('allowedTools');
	});

	it('applies a tag change with TagResource / UntagResource, not UpdateHarness', async () => {
		await execute(fake, staticData, {
			provisioningOptions: { memoryMode: 'disabled', tags: '{"team":"a","old":"x"}' },
		});
		fake.reset();

		await execute(fake, staticData, {
			provisioningOptions: { memoryMode: 'disabled', tags: '{"team":"b","env":"prod"}' },
		});
		const muts = fake.mutations();
		expect(muts.some((r) => r.method === 'PATCH')).toBe(false);
		const tag = muts.find((r) => r.method === 'POST' && r.path.startsWith('/tags/'));
		const untag = muts.find((r) => r.method === 'DELETE' && r.path.startsWith('/tags/'));
		expect(tag?.path).toBe(`/tags/${ARN}`);
		expect(tag?.body).toEqual({ tags: { team: 'b', env: 'prod' } });
		expect(untag?.query.getAll('tagKeys')).toEqual(['old']);
	});

	it('updates the harness when truncation changes', async () => {
		await execute(fake, staticData, {
			provisioningOptions: { memoryMode: 'disabled', truncation: { config: { strategy: 'none' } } },
		});
		fake.reset();

		await execute(fake, staticData, {
			provisioningOptions: {
				memoryMode: 'disabled',
				truncation: { config: { strategy: 'summarization', summaryRatio: 0.4 } },
			},
		});
		const patch = fake.mutations().find((r) => r.method === 'PATCH');
		expect(patch?.body?.truncation).toEqual({
			strategy: 'summarization',
			config: { summarization: { summaryRatio: 0.4 } },
		});
		expect(patch?.body).not.toHaveProperty('allowedTools');
		expect(patch?.body).not.toHaveProperty('tags');
	});

	it('an unchanged workflow recorded before these options existed makes no mutating calls', async () => {
		// First run with none of the new options, then drop `tags` from the record
		// to mimic a harness recorded by 0.4.5.
		await execute(fake, staticData, {});
		const records = staticData.harnesses as Record<string, IDataObject>;
		delete records.agent.tags;
		fake.reset();

		await execute(fake, staticData, {});
		// Never an UpdateHarness. The node records its state tags once (the hash,
		// then the key list), then a further run makes no mutating call at all.
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		expect(fake.mutations().map((r) => r.method)).toEqual(['POST', 'POST']);
		expect(fake.mutations()[0].path).toBe(`/tags/${ARN}`);
		fake.reset();
		await execute(fake, staticData, {});
		expect(fake.mutations()).toEqual([]);
		expect(fake.invokes()).toHaveLength(1);
	});
});

describe('Invoke Existing wiring', () => {
	let fake: FakeAgentCore;
	beforeEach(async () => {
		fake = new FakeAgentCore();
		// A harness created elsewhere with its own configured tools.
		fake.harness = {
			harnessId: HARNESS_ID,
			arn: ARN,
			status: 'READY',
			tools: [
				{ type: 'agentcore_code_interpreter', name: 'ci' },
				{ type: 'remote_mcp', name: 'search' },
			],
		};
	});

	const existing = (additionalOptions: IDataObject, extra: IDataObject = {}) => ({
		harnessArn: ARN,
		modelId: '',
		systemPrompt: '',
		addTools: false,
		additionalOptions,
		...extra,
	});

	it('reads the harness tools so a restriction keeps them available', async () => {
		await execute(fake, {}, existing({ allowedBuiltInTools: [] }));
		const invokeIndex = fake.requests.findIndex((r) => r.path === '/harnesses/invoke');
		const getBefore = fake.requests
			.slice(0, invokeIndex)
			.filter((r) => r.method === 'GET' && r.path === `/harnesses/${HARNESS_ID}`);
		expect(getBefore).toHaveLength(1);
		expect(fake.invokes()[0].body?.allowedTools).toEqual(['@ci', '@search']);
	});

	it('uses the invocation tool override instead of the harness tools', async () => {
		await execute(
			fake,
			{},
			existing(
				{ allowedBuiltInTools: ['read'] },
				{ addTools: true, tools: { tool: [{ type: 'agentcore_browser', name: 'browser' }] } },
			),
		);
		expect(fake.invokes()[0].body?.allowedTools).toEqual(['read', '@browser']);
	});

	it('lets an extra selector narrow one harness tool', async () => {
		await execute(
			fake,
			{},
			existing({ allowedBuiltInTools: [], additionalToolSelectors: '@search/web_*' }),
		);
		expect(fake.invokes()[0].body?.allowedTools).toEqual(['@search/web_*', '@ci']);
	});

	it('makes no extra GetHarness call before invoking when there is no restriction', async () => {
		await execute(fake, {}, existing({}));
		const invokeIndex = fake.requests.findIndex((r) => r.path === '/harnesses/invoke');
		expect(fake.requests.slice(0, invokeIndex).filter((r) => r.method === 'GET')).toEqual([]);
		expect(fake.invokes()[0].body).not.toHaveProperty('allowedTools');
	});
});

describe('managed defaults by node version', () => {
	let fake: FakeAgentCore;
	beforeEach(() => {
		fake = new FakeAgentCore();
	});
	const blank = { modelId: '', systemPrompt: '' };
	const create = () => fake.mutations().find((r) => r.method === 'POST' && r.path === '/harnesses');

	it('version 3 omits a blank model and system prompt so AgentCore applies its managed defaults', async () => {
		await execute(fake, {}, blank, 3);
		expect(create()?.body).not.toHaveProperty('model');
		expect(create()?.body).not.toHaveProperty('systemPrompt');
		expect(fake.invokes()[0].body).not.toHaveProperty('model');
	});

	it('version 2 keeps the pinned model and one-line prompt, unchanged from 0.4.x', async () => {
		await execute(fake, {}, blank, 2);
		expect(create()?.body?.model).toEqual({
			bedrockModelConfig: { modelId: 'global.anthropic.claude-sonnet-4-6' },
		});
		expect(create()?.body?.systemPrompt).toEqual([{ text: 'You are a helpful AI assistant.' }]);
	});

	it('version 3 still sends an explicit model and system prompt', async () => {
		await execute(
			fake,
			{},
			{ modelId: 'us.anthropic.claude-sonnet-5-5', systemPrompt: 'Be terse.' },
			3,
		);
		expect(create()?.body?.model).toEqual({
			bedrockModelConfig: { modelId: 'us.anthropic.claude-sonnet-5-5' },
		});
		expect(create()?.body?.systemPrompt).toEqual([{ text: 'Be terse.' }]);
	});

	it('version 3 never sends an empty prompt on update', async () => {
		// Omitting systemPrompt on UpdateHarness keeps the stored value.
		const staticData = {};
		await execute(fake, staticData, blank, 3);
		fake.reset();
		// A deploy-time change (truncation) forces the update; limits ride along.
		await execute(
			fake,
			staticData,
			{
				...blank,
				additionalOptions: { maxIterations: 20 },
				provisioningOptions: {
					memoryMode: 'disabled',
					truncation: { config: { strategy: 'sliding_window', messagesCount: 8 } },
				},
			},
			3,
		);
		const patch = fake.mutations().find((r) => r.method === 'PATCH');
		expect(patch?.body?.maxIterations).toBe(20);
		expect(patch?.body).not.toHaveProperty('systemPrompt');
	});
});

describe('lifecycle hook events in the output', () => {
	it('reports hookEvent entries from the stream, in order', async () => {
		const fake = new FakeAgentCore();
		fake.extraEvents = [
			{
				type: 'hookEvent',
				payload: {
					hookEventId: 'h1',
					name: 'policy',
					type: 'before_tool_call',
					decision: 'deny',
					reason: 'Over limit.',
				},
			},
			{ type: 'hookEvent', payload: { hookEventId: 'h2', name: 'audit', type: 'after_tool_call' } },
		];
		const out = await execute(fake, {}, {});
		expect(out.hookEvents).toEqual([
			{
				hookEventId: 'h1',
				name: 'policy',
				type: 'before_tool_call',
				decision: 'deny',
				reason: 'Over limit.',
			},
			{ hookEventId: 'h2', name: 'audit', type: 'after_tool_call' },
		]);
	});

	it('omits hookEvents when no hook fired', async () => {
		const out = await execute(new FakeAgentCore(), {}, {});
		expect(out).not.toHaveProperty('hookEvents');
	});
});

describe('lifecycle hooks wiring', () => {
	const LAMBDA = 'arn:aws:lambda:us-west-2:111122223333:function:policy';
	const TOPIC = 'arn:aws:sns:us-west-2:111122223333:events';
	const hooksField = {
		hook: [
			{ event: 'before_tool_call', name: 'policy', targetType: 'lambda', targetArn: LAMBDA },
			{ event: 'after_invocation', name: 'audit', targetType: 'sns', targetArn: TOPIC },
		],
	};
	const withHooks = (lifecycleHooks: unknown) => ({
		provisioningOptions: { memoryMode: 'disabled', lifecycleHooks },
	});
	let fake: FakeAgentCore;
	let staticData: IDataObject;
	beforeEach(() => {
		fake = new FakeAgentCore();
		staticData = {};
	});

	it('sends hooks on CreateHarness, never on InvokeHarness', async () => {
		await execute(fake, staticData, withHooks(hooksField));
		const create = fake.mutations().find((r) => r.method === 'POST' && r.path === '/harnesses');
		expect(create?.body?.hooks).toEqual([
			{
				beforeToolCall: {
					name: 'policy',
					target: { lambda: { arn: LAMBDA, failureMode: 'deny' } },
				},
			},
			{ afterInvocation: { name: 'audit', target: { sns: { arn: TOPIC } } } },
		]);
		expect(fake.invokes()[0].body).not.toHaveProperty('hooks');
	});

	it('makes no harness mutation when hooks are unchanged', async () => {
		await execute(fake, staticData, withHooks(hooksField));
		fake.reset();
		await execute(fake, staticData, withHooks(hooksField));
		expect(fake.mutations()).toEqual([]);
	});

	it('removes hooks it set with hooks: [] when the field is cleared', async () => {
		await execute(fake, staticData, withHooks(hooksField));
		fake.reset();
		await execute(fake, staticData, withHooks({}));
		const patch = fake.mutations().find((r) => r.method === 'PATCH');
		expect(patch?.body?.hooks).toEqual([]);

		// Once cleared, a further unchanged run makes no call and sends nothing.
		fake.reset();
		await execute(fake, staticData, withHooks({}));
		expect(fake.mutations()).toEqual([]);
	});

	it('keeps hooks configured outside n8n on an adopted harness', async () => {
		// A harness that exists in AWS but not in this workflow's static data, e.g.
		// opened in a new workflow. The node adopts it and updates it, but must not
		// send hooks: [] and wipe hooks someone else configured.
		fake.harness = {
			harnessId: HARNESS_ID,
			arn: ARN,
			status: 'READY',
			hooks: [{ beforeInvocation: { name: 'external' } }],
		};
		await execute(fake, staticData, withHooks({}));
		const patch = fake.mutations().find((r) => r.method === 'PATCH');
		expect(patch).toBeDefined();
		expect(patch?.body).not.toHaveProperty('hooks');
	});

	it('rejects an invalid hook before calling AWS', async () => {
		await expect(
			execute(
				fake,
				staticData,
				withHooks({ hook: [{ name: 'p', targetType: 'lambda', targetArn: TOPIC }] }),
			),
		).rejects.toThrow(/not a valid lambda ARN/);
		expect(fake.requests).toEqual([]);
	});
});

describe('GovCloud and defaults', () => {
	it('accepts a GovCloud (aws-us-gov) harness ARN for Invoke Existing', async () => {
		const govArn =
			'arn:aws-us-gov:bedrock-agentcore:us-gov-west-1:111122223333:harness/agent-abc1234567';
		const fake = new FakeAgentCore();
		fake.harness = { harnessId: HARNESS_ID, arn: govArn, status: 'READY' };
		const out = await execute(
			fake,
			{},
			{ harnessArn: govArn, modelId: '', systemPrompt: '', addTools: false },
		);
		expect(out.harnessArn).toBe(govArn);
		expect(fake.invokes()).toHaveLength(1);
	});

	it('still rejects a malformed harness ARN', async () => {
		await expect(
			execute(
				new FakeAgentCore(),
				{},
				{ harnessArn: 'arn:aws:lambda:us-west-2:111122223333:function:x' },
			),
		).rejects.toThrow(/Invalid harness ARN/);
	});

	it('the pre-ticked built-in list plus configured tools is what gets sent', async () => {
		// The UI pre-ticks every current built-in when the option is added.
		const allBuiltIns = [
			'edit',
			'read',
			'retrieve_context',
			'shell',
			'subagent',
			'todo_write',
			'web_fetch',
			'write',
		];
		const fake = new FakeAgentCore();
		await execute(fake, {}, { additionalOptions: { allowedBuiltInTools: allBuiltIns } });
		expect(fake.invokes()[0].body?.allowedTools).toEqual([...allBuiltIns, '@code_interpreter']);
	});
});

describe('named endpoint wiring', () => {
	const endpointRun = (extra: IDataObject = {}) => ({
		provisioningOptions: { memoryMode: 'disabled', endpointName: 'prod', ...extra },
	});

	it('creates the endpoint with the node tags, waits for READY, then invokes', async () => {
		const fake = new FakeAgentCore();
		const out = await execute(fake, {}, endpointRun({ tags: '{"team":"a"}' }));
		const create = fake
			.mutations()
			.find((r) => r.method === 'POST' && r.path.endsWith('/endpoints'));
		expect(create?.body).toMatchObject({ endpointName: 'prod', tags: { team: 'a' } });
		expect((out.endpoint as IDataObject).status).toBe('READY');
		// The endpoint is READY before the invocation that may use it.
		const lastEndpointGet = fake.requests
			.map((r) => r.path)
			.lastIndexOf(`/harnesses/${HARNESS_ID}/endpoints/prod`);
		const invokeIndex = fake.requests.findIndex((r) => r.path === '/harnesses/invoke');
		expect(lastEndpointGet).toBeLessThan(invokeIndex);
	});

	it('does not update an unchanged endpoint on the next run', async () => {
		const fake = new FakeAgentCore();
		const staticData = {};
		await execute(fake, staticData, endpointRun());
		fake.reset();
		await execute(fake, staticData, endpointRun());
		expect(fake.mutations()).toEqual([]);
	});
});

describe('Force Recreate with managed memory', () => {
	const MEMORY_ARN = 'arn:aws:bedrock-agentcore:us-west-2:111122223333:memory/agent-abc1234567-MEM';
	const existingWithManagedMemory = (fake: FakeAgentCore) => {
		fake.harness = {
			harnessId: HARNESS_ID,
			arn: ARN,
			status: 'READY',
			memory: { managedMemoryConfiguration: { arn: MEMORY_ARN } },
		};
	};
	const recreate = (extra: IDataObject = {}) => ({
		provisioningOptions: { forceRecreate: true, ...extra },
	});

	it('stops before deleting anything when the memory would block the rebuild', async () => {
		const fake = new FakeAgentCore();
		existingWithManagedMemory(fake);
		await expect(execute(fake, {}, recreate())).rejects.toThrow(/stopped before deleting anything/);
		expect(fake.mutations()).toEqual([]);
		expect(fake.harness).toBeDefined();
	});

	it('names both ways out, including the memory ARN to keep', async () => {
		const fake = new FakeAgentCore();
		existingWithManagedMemory(fake);
		const error = await execute(fake, {}, recreate()).catch((e) => e);
		expect(String(error.description)).toContain('Delete Managed Memory');
		expect(String(error.description)).toContain(MEMORY_ARN);
	});

	it('deletes the managed memory with the harness when Delete Managed Memory is on, and waits for both', async () => {
		const fake = new FakeAgentCore();
		existingWithManagedMemory(fake);
		await execute(fake, {}, recreate({ deleteManagedMemory: true }));
		const del = fake.requests.find(
			(r) => r.method === 'DELETE' && r.path === `/harnesses/${HARNESS_ID}`,
		);
		expect(del?.query.get('deleteManagedMemory')).toBe('true');
		const memCheck = fake.requests.findIndex((r) => r.path.startsWith('/memories/'));
		const create = fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/harnesses');
		expect(memCheck).toBeGreaterThan(-1);
		expect(memCheck).toBeLessThan(create);
	});

	it('keeps the memory and proceeds when the workflow uses BYO memory', async () => {
		const fake = new FakeAgentCore();
		existingWithManagedMemory(fake);
		await execute(fake, {}, recreate({ memoryMode: 'byoArn', memoryArn: MEMORY_ARN }));
		const del = fake.requests.find(
			(r) => r.method === 'DELETE' && r.path === `/harnesses/${HARNESS_ID}`,
		);
		expect(del?.query.get('deleteManagedMemory')).toBe('false');
		expect(fake.memoryAlive).toBe(true);
		const create = fake.mutations().find((r) => r.method === 'POST' && r.path === '/harnesses');
		expect(create?.body?.memory).toMatchObject({
			agentCoreMemoryConfiguration: { arn: MEMORY_ARN },
		});
	});

	it('proceeds without a memory check when the harness has no managed memory', async () => {
		const fake = new FakeAgentCore();
		fake.harness = { harnessId: HARNESS_ID, arn: ARN, status: 'READY', memory: { disabled: {} } };
		await execute(fake, {}, recreate());
		expect(fake.requests.some((r) => r.path.startsWith('/memories/'))).toBe(false);
		expect(fake.mutations().some((r) => r.method === 'POST' && r.path === '/harnesses')).toBe(true);
	});
});

describe('editor (manual) runs: n8n keeps no static data between them', () => {
	// Manual executions in the n8n editor never save workflow static data, so
	// every run starts with an empty record and adopts the harness by name. The
	// node's state tags must make an unchanged re-run as fast as a production run.
	const fresh = () => ({});
	const prov = (extra: IDataObject = {}) => ({
		provisioningOptions: { memoryMode: 'disabled', ...extra },
	});

	it('an unchanged re-run makes no UpdateHarness and no mutation', async () => {
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), prov({ tags: '{"team":"a"}' }));
		fake.reset();
		await execute(fake, fresh(), prov({ tags: '{"team":"a"}' }));
		expect(fake.mutations()).toEqual([]);
	});

	it('changing only allowed tools or tags never updates the harness', async () => {
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), prov({ tags: '{"team":"a","old":"x"}' }));
		fake.reset();
		await execute(fake, fresh(), {
			...prov({ tags: '{"team":"b"}' }),
			additionalOptions: { allowedBuiltInTools: ['read'] },
		});
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		// The key the node applied earlier is removed even without static data.
		const untag = fake
			.mutations()
			.find((r) => r.method === 'DELETE' && r.path.startsWith('/tags/'));
		expect(untag?.query.getAll('tagKeys')).toEqual(['old']);
		expect(fake.tags).toMatchObject({ team: 'b' });
		expect(fake.tags).not.toHaveProperty('old');
	});

	it('a deploy-time change still updates once, then stays quiet', async () => {
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), prov());
		fake.reset();
		const truncated = prov({
			truncation: { config: { strategy: 'sliding_window', messagesCount: 8 } },
		});
		await execute(fake, fresh(), truncated);
		expect(fake.mutations().filter((r) => r.method === 'PATCH')).toHaveLength(1);
		fake.reset();
		await execute(fake, fresh(), truncated);
		expect(fake.mutations()).toEqual([]);
	});

	it('keeps tags it did not apply when it has no record of them', async () => {
		const fake = new FakeAgentCore();
		fake.harness = { harnessId: HARNESS_ID, arn: ARN, status: 'READY' };
		fake.tags = { owner: 'platform-team' };
		await execute(fake, fresh(), prov({ tags: '{"team":"a"}' }));
		expect(fake.tags).toMatchObject({ owner: 'platform-team', team: 'a' });
	});

	it('falls back to one update when the state tags are missing', async () => {
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), prov());
		fake.tags = {};
		fake.reset();
		await execute(fake, fresh(), prov());
		expect(fake.mutations().filter((r) => r.method === 'PATCH')).toHaveLength(1);
	});

	it('rejects user tags that use the node state prefix', async () => {
		await expect(
			execute(new FakeAgentCore(), fresh(), prov({ tags: '{"n8n-nodes-agentcore:x":"y"}' })),
		).rejects.toThrow(/reserved for the node/);
	});
});

describe('per-invocation overrides: model, system prompt, tools, skills, limits', () => {
	// InvokeHarness accepts these per call and leaves the harness unchanged
	// (verified live), so editing them must never wait for an UpdateHarness.
	const fresh = () => ({});

	it('changing system prompt, model and tools sends them per call with no update', async () => {
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), { additionalOptions: { maxIterations: 20 } });
		fake.reset();
		const tools = {
			tool: [
				{ type: 'agentcore_code_interpreter', name: 'code_interpreter' },
				{ type: 'agentcore_browser', name: 'browser' },
			],
		};
		const out = await execute(fake, fresh(), {
			systemPrompt: 'Be terse.',
			modelId: 'us.anthropic.claude-sonnet-5-5',
			tools,
			additionalOptions: { maxIterations: 5 },
		});
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		const body = fake.invokes()[0].body!;
		expect(body.systemPrompt).toEqual([{ text: 'Be terse.' }]);
		expect(body.model).toEqual({
			bedrockModelConfig: { modelId: 'us.anthropic.claude-sonnet-5-5' },
		});
		expect((body.tools as IDataObject[]).map((t) => t.name)).toEqual([
			'code_interpreter',
			'browser',
		]);
		expect(body.maxIterations).toBe(5);
		// The output reports what this run used, not the older harness default.
		const harness = out.harness as IDataObject;
		expect((harness.model as IDataObject).modelId).toBe('us.anthropic.claude-sonnet-5-5');
		expect(harness.configuredToolCount).toBe(2);
	});

	it('setting a field for the first time or clearing it makes no update', async () => {
		// UpdateHarness cannot clear model, system prompt or limits ("if not
		// specified, the existing value is retained"), so an update would only
		// cost minutes. Setting one needs none: the call carries it.
		const fake = new FakeAgentCore();
		await execute(fake, fresh(), { modelId: '', systemPrompt: '' }, 3);
		fake.reset();
		await execute(
			fake,
			fresh(),
			{ modelId: 'us.anthropic.claude-sonnet-5-5', systemPrompt: 'Be terse.' },
			3,
		);
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		expect(fake.invokes()[0].body?.systemPrompt).toEqual([{ text: 'Be terse.' }]);
		fake.reset();
		await execute(fake, fresh(), { modelId: '', systemPrompt: '' }, 3);
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		expect(fake.invokes()[0].body).not.toHaveProperty('systemPrompt');
		expect(fake.invokes()[0].body).not.toHaveProperty('model');
	});

	it('with a node-managed endpoint every change updates, so versions capture it', async () => {
		const fake = new FakeAgentCore();
		const endpoint = { provisioningOptions: { memoryMode: 'disabled', endpointName: 'prod' } };
		await execute(fake, fresh(), endpoint);
		fake.reset();
		await execute(fake, fresh(), { ...endpoint, systemPrompt: 'Be terse.' });
		expect(fake.mutations().filter((r) => r.method === 'PATCH')).toHaveLength(1);
	});

	it('adopts a harness recorded with the full hash (0.4.x) without an update', async () => {
		const fake = new FakeAgentCore();
		const staticData: IDataObject = {};
		// Endpoint mode records the full hash, the same one 0.4.x wrote.
		await execute(fake, staticData, {
			provisioningOptions: { memoryMode: 'disabled', endpointName: 'prod' },
		});
		fake.reset();
		await execute(fake, staticData, {});
		expect(fake.mutations().some((r) => r.method === 'PATCH')).toBe(false);
		fake.reset();
		await execute(fake, staticData, {});
		expect(fake.mutations()).toEqual([]);
	});
});
