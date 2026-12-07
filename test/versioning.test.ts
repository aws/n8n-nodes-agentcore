/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { describe, it, expect, vi } from 'vitest';
import {
	deleteHarnessForRecreate,
	upsertHarnessEndpoint,
	waitForEndpointReady,
} from '../nodes/AgentCoreHarness/helpers/versioning';
import type { ControlClient } from '../nodes/AgentCoreHarness/helpers/controlClient';

vi.mock('n8n-workflow', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-workflow')>();
	// No real waiting between polls in tests.
	return { ...actual, sleep: vi.fn(() => Promise.resolve()) };
});

/**
 * A fake control client whose endpoint walks through the given statuses, one
 * per GetHarnessEndpoint call. `existing` seeds an endpoint that already exists.
 */
function fakeClient(opts: {
	existing?: Record<string, unknown>;
	statuses?: string[];
	failureReason?: string;
}) {
	const statuses = [...(opts.statuses ?? ['READY'])];
	let created = !!opts.existing;
	let current: Record<string, unknown> = { ...(opts.existing ?? {}) };
	const client = {
		getHarnessEndpoint: vi.fn(async (_h: string, name: string) => {
			if (!created) {
				throw new Error(`ResourceNotFoundException: endpoint ${name} not found`);
			}
			const status = statuses.length > 1 ? statuses.shift() : statuses[0];
			return {
				endpoint: { ...current, endpointName: name, status, failureReason: opts.failureReason },
			};
		}),
		createHarnessEndpoint: vi.fn(async (_h: string, input: Record<string, unknown>) => {
			created = true;
			current = { ...input };
			return { endpoint: { ...input, status: 'CREATING' } };
		}),
		updateHarnessEndpoint: vi.fn(async (_h: string, _n: string, input: Record<string, unknown>) => {
			current = { ...current, ...input };
			return { endpoint: { ...current, status: 'UPDATING' } };
		}),
	};
	return client as typeof client & ControlClient;
}

describe('upsertHarnessEndpoint', () => {
	it('creates a missing endpoint and waits until it is READY', async () => {
		const c = fakeClient({ statuses: ['CREATING', 'CREATING', 'READY'] });
		const out = await upsertHarnessEndpoint(c, 'h1', 'prod', '2', 'pinned');
		expect(c.createHarnessEndpoint).toHaveBeenCalledWith('h1', {
			endpointName: 'prod',
			targetVersion: '2',
			description: 'pinned',
		});
		expect(out.status).toBe('READY');
		// One lookup to see it is missing, then three polls to READY.
		expect(c.getHarnessEndpoint).toHaveBeenCalledTimes(4);
	});

	it('passes tags on creation, since endpoints do not inherit harness tags', async () => {
		const c = fakeClient({});
		await upsertHarnessEndpoint(c, 'h1', 'prod', undefined, undefined, 1000, { team: 'a' });
		expect(c.createHarnessEndpoint).toHaveBeenCalledWith('h1', {
			endpointName: 'prod',
			tags: { team: 'a' },
		});
	});

	it('leaves an endpoint that already matches alone instead of rebuilding it', async () => {
		// Each endpoint update runs a multi-minute build, so an unchanged endpoint
		// must not be updated on every workflow run.
		const c = fakeClient({ existing: { targetVersion: '2', description: 'pinned' } });
		const out = await upsertHarnessEndpoint(c, 'h1', 'prod', '2', 'pinned');
		expect(c.updateHarnessEndpoint).not.toHaveBeenCalled();
		expect(c.createHarnessEndpoint).not.toHaveBeenCalled();
		expect(out.status).toBe('READY');
	});

	it('treats an unset target version and description as "no change"', async () => {
		const c = fakeClient({ existing: { targetVersion: '3', description: 'x' } });
		await upsertHarnessEndpoint(c, 'h1', 'prod', undefined, undefined);
		expect(c.updateHarnessEndpoint).not.toHaveBeenCalled();
	});

	it('updates when the target version changes, then waits for READY', async () => {
		const c = fakeClient({
			existing: { targetVersion: '2' },
			statuses: ['READY', 'UPDATING', 'READY'],
		});
		const out = await upsertHarnessEndpoint(c, 'h1', 'prod', '3', undefined);
		expect(c.updateHarnessEndpoint).toHaveBeenCalledWith('h1', 'prod', { targetVersion: '3' });
		expect(out.status).toBe('READY');
	});

	it('waits for an endpoint a previous run left building', async () => {
		const c = fakeClient({
			existing: { targetVersion: '2' },
			statuses: ['UPDATING', 'UPDATING', 'READY'],
		});
		const out = await upsertHarnessEndpoint(c, 'h1', 'prod', '2', undefined);
		expect(c.updateHarnessEndpoint).not.toHaveBeenCalled();
		expect(out.status).toBe('READY');
	});

	it('rethrows lookup errors other than not-found', async () => {
		const c = fakeClient({});
		c.getHarnessEndpoint.mockRejectedValueOnce(new Error('AccessDeniedException: no'));
		await expect(upsertHarnessEndpoint(c, 'h1', 'prod', '2', undefined)).rejects.toThrow(
			/AccessDenied/,
		);
		expect(c.createHarnessEndpoint).not.toHaveBeenCalled();
	});
});

describe('waitForEndpointReady', () => {
	it('throws with the service reason on CREATE_FAILED or UPDATE_FAILED', async () => {
		const c = fakeClient({
			existing: {},
			statuses: ['CREATE_FAILED'],
			failureReason: 'role cannot be assumed',
		});
		await expect(waitForEndpointReady(c, 'h1', 'prod')).rejects.toThrow(
			/reached CREATE_FAILED: role cannot be assumed/,
		);
	});

	it('gives up after the timeout with an actionable message', async () => {
		const c = fakeClient({ existing: {}, statuses: ['CREATING'] });
		await expect(waitForEndpointReady(c, 'h1', 'prod', 0)).rejects.toThrow(
			/did not reach READY .*run the workflow again/,
		);
	});
});

describe('deleteHarnessForRecreate', () => {
	function recreateClient(endpoints: string[], opts: { harnessDeletePolls?: number } = {}) {
		const live = new Set(endpoints);
		let harnessAlive = true;
		let harnessPolls = opts.harnessDeletePolls ?? 1;
		const notFound = () => new Error('ResourceNotFoundException: gone');
		const c = {
			listHarnessEndpoints: vi.fn(async () => ({
				endpoints: [
					{ endpointName: 'DEFAULT' },
					...[...live].map((endpointName) => ({ endpointName })),
				],
			})),
			deleteHarnessEndpoint: vi.fn(async (_h: string, name: string) => {
				live.delete(name);
				return {};
			}),
			getHarnessEndpoint: vi.fn(async (_h: string, name: string) => {
				if (!live.has(name)) throw notFound();
				return { endpoint: { status: 'DELETING' } };
			}),
			deleteHarness: vi.fn(async () => {
				if (live.size > 0) throw new Error('ConflictException: has endpoints');
				return {};
			}),
			getHarness: vi.fn(async () => {
				// The harness stays visible (DELETING) for a few polls after the delete call.
				if (c.deleteHarness.mock.calls.length > 0 && harnessPolls-- <= 0) harnessAlive = false;
				if (!harnessAlive) throw notFound();
				return { harness: { status: 'DELETING' } };
			}),
		};
		return c as typeof c & ControlClient;
	}

	it('deletes the node-managed endpoint first, then the harness, and waits until it is gone', async () => {
		const c = recreateClient(['prod'], { harnessDeletePolls: 2 });
		await deleteHarnessForRecreate(c, 'h1', 'prod', false, 1000, 0);
		expect(c.deleteHarnessEndpoint).toHaveBeenCalledWith('h1', 'prod');
		expect(c.deleteHarness).toHaveBeenCalledWith('h1', false);
		expect(c.deleteHarnessEndpoint.mock.invocationCallOrder[0]).toBeLessThan(
			c.deleteHarness.mock.invocationCallOrder[0],
		);
		// Polled until GetHarness reported not-found.
		expect(c.getHarness.mock.calls.length).toBeGreaterThanOrEqual(3);
	});

	it('refuses to delete endpoints the node does not manage', async () => {
		const c = recreateClient(['prod', 'release_candidate']);
		await expect(deleteHarnessForRecreate(c, 'h1', 'prod', false, 1000, 0)).rejects.toThrow(
			/named endpoints this node does not manage: release_candidate/,
		);
		expect(c.deleteHarnessEndpoint).not.toHaveBeenCalled();
		expect(c.deleteHarness).not.toHaveBeenCalled();
	});

	it('deletes a harness with no named endpoints directly', async () => {
		const c = recreateClient([]);
		await deleteHarnessForRecreate(c, 'h1', undefined, false, 1000, 0);
		expect(c.deleteHarnessEndpoint).not.toHaveBeenCalled();
		expect(c.deleteHarness).toHaveBeenCalledTimes(1);
	});

	it('only waits for a harness that is already deleting', async () => {
		const c = recreateClient([]);
		c.deleteHarness.mockClear();
		// Simulate a delete started by an earlier run.
		c.deleteHarness.mock.calls.push(['h1', false] as never);
		await deleteHarnessForRecreate(c, 'h1', undefined, false, 1000, 0, true);
		expect(c.listHarnessEndpoints).not.toHaveBeenCalled();
	});

	it('surfaces a real delete error instead of swallowing it', async () => {
		const c = recreateClient([]);
		c.deleteHarness.mockRejectedValueOnce(new Error('AccessDeniedException: not allowed'));
		await expect(deleteHarnessForRecreate(c, 'h1', undefined, false, 1000, 0)).rejects.toThrow(
			/AccessDenied/,
		);
	});

	it('waits for a building endpoint before deleting it, since AgentCore rejects that', async () => {
		// Endpoint reports CREATING twice, then READY. A delete issued while it is
		// building fails the way AgentCore does (ConflictException).
		const statuses = ['CREATING', 'CREATING', 'READY'];
		let deleted = false;
		const c = recreateClient([]);
		c.listHarnessEndpoints.mockResolvedValue({ endpoints: [{ endpointName: 'prod' }] });
		c.getHarnessEndpoint.mockImplementation(async () => {
			if (deleted) throw new Error('ResourceNotFoundException: gone');
			return { endpoint: { status: statuses.length > 1 ? statuses.shift() : statuses[0] } };
		});
		c.deleteHarnessEndpoint.mockImplementation(async () => {
			if (statuses[0] !== 'READY')
				throw new Error('ConflictException: Cannot delete endpoint while it is CREATING');
			deleted = true;
			return {};
		});
		await deleteHarnessForRecreate(c, 'h1', 'prod', false, 1000, 0);
		expect(c.deleteHarnessEndpoint).toHaveBeenCalledTimes(1);
		expect(c.deleteHarness).toHaveBeenCalledTimes(1);
	});
});
