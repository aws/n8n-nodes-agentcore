/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { describe, it, expect } from 'vitest';
import type { INodeProperties, INodePropertyCollection } from 'n8n-workflow';
import { harnessFields } from '../nodes/AgentCoreHarness/descriptions/HarnessFields';
import { toolsField } from '../nodes/AgentCoreHarness/descriptions/Common';
import { AgentCoreApi } from '../credentials/AgentCoreApi.credentials';

/**
 * Structural UX checks on the node and credential fields.
 *
 * The main one guards against a trap found in review: inside a `collection`,
 * a `displayOptions` rule only controls whether an option appears in the
 * "Add Option" list; it never adds the field. An option gated on a sibling
 * option therefore stays invisible until the user adds that sibling too, even
 * when the sibling's default already satisfies the rule (Truncation's window
 * size, and Memory Strategies before 0.5.0). Gating inside a `fixedCollection`
 * is fine: those fields appear automatically.
 */

type Prop = INodeProperties;

function walk(
	props: Prop[],
	visit: (p: Prop, siblings: Prop[], inCollection: boolean) => void,
	inCollection = false,
) {
	for (const p of props) {
		visit(p, props, inCollection);
		if (p.type === 'collection') walk(p.options as Prop[], visit, true);
		if (p.type === 'fixedCollection') {
			for (const group of p.options as INodePropertyCollection[]) walk(group.values, visit, false);
		}
	}
}

const sources: Array<[string, Prop[]]> = [
	['node fields', [...harnessFields, toolsField]],
	['credential', new AgentCoreApi().properties],
];

describe.each(sources)('%s', (_label, props) => {
	it('never gates a collection option on a sibling option', () => {
		const traps: string[] = [];
		walk(props, (p, siblings, inCollection) => {
			if (!inCollection || !p.displayOptions?.show) return;
			for (const key of Object.keys(p.displayOptions.show)) {
				if (siblings.some((s) => s.name === key)) traps.push(`${p.displayName} (gated on ${key})`);
			}
		});
		expect(traps).toEqual([]);
	});

	it('uses defaults that are valid choices', () => {
		const bad: string[] = [];
		walk(props, (p) => {
			const values =
				(p.options as Array<{ value?: unknown }> | undefined)?.map((o) => o.value) ?? [];
			if (p.type === 'options' && !values.includes(p.default))
				bad.push(`${p.displayName}=${String(p.default)}`);
			if (p.type === 'multiOptions') {
				for (const d of p.default as unknown[])
					if (!values.includes(d)) bad.push(`${p.displayName}=${String(d)}`);
			}
		});
		expect(bad).toEqual([]);
	});

	it('only shows fields for values the controlling field can take', () => {
		const bad: string[] = [];
		walk(props, (p, siblings) => {
			for (const [key, wanted] of Object.entries(p.displayOptions?.show ?? {})) {
				const ctrl = siblings.find((s) => s.name === key);
				if (!ctrl || ctrl.type !== 'options' || !Array.isArray(wanted)) continue;
				const values = (ctrl.options as Array<{ value?: unknown }>).map((o) => o.value);
				for (const w of wanted)
					if (!values.includes(w)) bad.push(`${p.displayName} -> ${key}=${String(w)}`);
			}
		});
		expect(bad).toEqual([]);
	});
});
