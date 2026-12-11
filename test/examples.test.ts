/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IDataObject } from 'n8n-workflow';
import { buildToolsArray } from '../nodes/AgentCoreHarness/helpers/tools';
import { buildModelConfig, type ModelProvider } from '../nodes/AgentCoreHarness/helpers/model';
import { buildSkillsArray } from '../nodes/AgentCoreHarness/helpers/skills';
import {
	buildHooks,
	buildTruncation,
	parseTags,
} from '../nodes/AgentCoreHarness/helpers/harnessOptions';
import { harnessFields } from '../nodes/AgentCoreHarness/descriptions/HarnessFields';
import { toolsField } from '../nodes/AgentCoreHarness/descriptions/Common';

/**
 * Every importable example and template must still build with the current
 * node. Field renames are the failure this catches: a workflow saved with an
 * old parameter name (for example the pre-0.5.0 Gateway OAuth provider *name*)
 * keeps importing fine and only fails when someone runs it.
 */

const NODE_TYPE = '@aws/n8n-nodes-agentcore.agentCoreHarness';
const ROOTS = ['examples', 'examples/templates'];

const files = ROOTS.flatMap((dir) =>
	readdirSync(dir)
		.filter((f) => f.endsWith('.json'))
		.map((f) => join(dir, f)),
);

const isExpression = (v: unknown) => typeof v === 'string' && v.startsWith('=');

/** Top-level parameter names the node defines. */
const knownTopLevel = new Set(harnessFields.map((f) => f.name).concat('tools', 'authentication'));

/** Parameter names allowed inside each tool entry. */
const knownToolKeys = new Set(
	(toolsField.options?.[0] as { values: Array<{ name: string }> }).values.map((v) => v.name),
);

const agentNodes = files.flatMap((file) => {
	const wf = JSON.parse(readFileSync(file, 'utf8'));
	return (wf.nodes as IDataObject[])
		.filter((n) => n.type === NODE_TYPE)
		.map((n) => ({ file, node: n }));
});

describe('example and template workflows', () => {
	it('finds AgentCore nodes to check', () => {
		expect(agentNodes.length).toBeGreaterThan(10);
	});

	for (const { file, node } of agentNodes) {
		const p = node.parameters as IDataObject;
		describe(`${file} / ${node.name}`, () => {
			it('uses a supported node version', () => {
				expect([2, 3]).toContain(node.typeVersion);
			});

			it('uses only parameters the node defines', () => {
				const unknown = Object.keys(p).filter((k) => !knownTopLevel.has(k));
				expect(unknown).toEqual([]);
				for (const tool of ((p.tools as IDataObject)?.tool as IDataObject[]) ?? []) {
					expect(Object.keys(tool).filter((k) => !knownToolKeys.has(k))).toEqual([]);
				}
			});

			it('builds tools, skills, model, and provisioning options', () => {
				if (p.tools && !isExpression(p.tools)) {
					expect(() => buildToolsArray(p.tools as IDataObject)).not.toThrow();
				}
				if (p.skills && !isExpression(p.skills)) {
					expect(() => buildSkillsArray(p.skills as IDataObject)).not.toThrow();
				}
				const modelId = p.modelId as string | undefined;
				if (modelId && !isExpression(modelId)) {
					expect(() =>
						buildModelConfig({
							provider: ((p.modelProvider as ModelProvider) || 'bedrock') as ModelProvider,
							modelId,
							options: (p.modelOptions as IDataObject) || {},
						}),
					).not.toThrow();
				}
				const prov = (p.provisioningOptions as IDataObject) || {};
				expect(() => buildHooks(prov.lifecycleHooks as IDataObject)).not.toThrow();
				expect(() => buildTruncation(prov.truncation as IDataObject)).not.toThrow();
				if (!isExpression(prov.tags)) expect(() => parseTags(prov.tags)).not.toThrow();
			});
		});
	}
});
