/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
import { ApplicationError, sleep, type IDataObject } from 'n8n-workflow';
import type { ControlClient } from './controlClient';

/**
 * Thin wrappers around the harness versioning + endpoint control-plane APIs.
 * These power the opt-in "Version & Endpoint" actions on the run path, keeping
 * the node's single-operation design intact.
 *
 * TODO(v0.2-question-9): exposed as opt-in toggles rather than a second
 * resource. See docs/v0.2-questions.md.
 */

export async function listHarnessVersions(
	controlClient: ControlClient,
	harnessId: string,
): Promise<IDataObject[]> {
	const versions: IDataObject[] = [];
	let nextToken: string | undefined;
	do {
		const resp = await controlClient.listHarnessVersions(harnessId, {
			maxResults: 100,
			nextToken,
		});
		for (const v of resp.harnessVersions ?? []) {
			versions.push({
				harnessVersion: v.harnessVersion,
				status: v.status,
				createdAt: v.createdAt,
				updatedAt: v.updatedAt,
				failureReason: v.failureReason,
			});
		}
		nextToken = resp.nextToken;
	} while (nextToken);
	return versions;
}

export async function listHarnessEndpoints(
	controlClient: ControlClient,
	harnessId: string,
): Promise<IDataObject[]> {
	const endpoints: IDataObject[] = [];
	let nextToken: string | undefined;
	do {
		const resp = await controlClient.listHarnessEndpoints(harnessId, {
			maxResults: 100,
			nextToken,
		});
		for (const e of resp.endpoints ?? []) {
			endpoints.push(summarizeEndpoint(e));
		}
		nextToken = resp.nextToken;
	} while (nextToken);
	return endpoints;
}

/**
 * Creates a named endpoint, or updates it to a new target version if it already
 * exists, then waits until it is READY. Idempotent so re-running the same
 * workflow doesn't fail on ConflictException.
 *
 * Each endpoint create or update runs its own snapshot build (about 4 minutes on
 * Runtime platform version V2), and the endpoint cannot be invoked until it is
 * READY. So an endpoint that already matches the requested version and
 * description is left alone instead of being updated on every run, and the node
 * waits for READY after a real create or update so an invocation by qualifier in
 * the same run does not hit a building endpoint.
 */
export async function upsertHarnessEndpoint(
	controlClient: ControlClient,
	harnessId: string,
	endpointName: string,
	targetVersion: string | undefined,
	description: string | undefined,
	timeoutMs: number = ENDPOINT_READY_TIMEOUT_MS,
	tags?: Record<string, string>,
): Promise<IDataObject> {
	// Does the endpoint already exist?
	let existing: IDataObject | undefined;
	let lookupError: unknown;
	try {
		const resp = await controlClient.getHarnessEndpoint(harnessId, endpointName);
		existing = (resp.endpoint ?? {}) as IDataObject;
	} catch (error) {
		lookupError = error;
	}
	if (lookupError !== undefined) {
		const message = (lookupError as Error).message ?? '';
		// A genuine "not found" means we should create it; anything else is a real error.
		if (!message.includes('ResourceNotFoundException')) throw lookupError;
	}

	if (existing) {
		const unchanged =
			(!targetVersion || String(existing.targetVersion) === targetVersion) &&
			(!description || existing.description === description);
		if (unchanged) {
			// Nothing to change. Still wait if a previous run left it building.
			return waitForEndpointReady(controlClient, harnessId, endpointName, timeoutMs);
		}
		await controlClient.updateHarnessEndpoint(harnessId, endpointName, {
			...(targetVersion ? { targetVersion } : {}),
			...(description ? { description } : {}),
		});
		return waitForEndpointReady(controlClient, harnessId, endpointName, timeoutMs);
	}

	await controlClient.createHarnessEndpoint(harnessId, {
		endpointName,
		...(targetVersion ? { targetVersion } : {}),
		...(description ? { description } : {}),
		// A harness endpoint does not inherit the harness tags; only tags in this
		// request reach it and its Runtime endpoint.
		...(tags && Object.keys(tags).length > 0 ? { tags } : {}),
	});
	return waitForEndpointReady(controlClient, harnessId, endpointName, timeoutMs);
}

/** Endpoint builds take about 4 minutes; allow 10, matching harness creation. */
export const ENDPOINT_READY_TIMEOUT_MS = 600_000;
const ENDPOINT_POLL_MS = 5_000;

/**
 * Polls GetHarnessEndpoint until READY, and throws on CREATE_FAILED or
 * UPDATE_FAILED with the service failure reason.
 */
export async function waitForEndpointReady(
	controlClient: ControlClient,
	harnessId: string,
	endpointName: string,
	timeoutMs: number = ENDPOINT_READY_TIMEOUT_MS,
	pollMs: number = ENDPOINT_POLL_MS,
): Promise<IDataObject> {
	const startedAt = Date.now();
	for (;;) {
		const resp = await controlClient.getHarnessEndpoint(harnessId, endpointName);
		const endpoint = (resp.endpoint ?? {}) as IDataObject;
		const status = endpoint.status as string | undefined;
		if (status === 'READY') return summarizeEndpoint(endpoint);
		if (status === 'CREATE_FAILED' || status === 'UPDATE_FAILED') {
			throw new ApplicationError(
				`Harness endpoint "${endpointName}" reached ${status}: ${endpoint.failureReason ?? 'no failure reason provided'}`,
			);
		}
		if (Date.now() - startedAt >= timeoutMs) {
			throw new ApplicationError(
				`Harness endpoint "${endpointName}" did not reach READY within ${Math.round(timeoutMs / 1000)} seconds (last status: ${status ?? 'unknown'}). Endpoint builds take several minutes; run the workflow again to continue waiting.`,
			);
		}
		await sleep(pollMs);
	}
}

function summarizeEndpoint(e: IDataObject): IDataObject {
	return {
		endpointName: e.endpointName,
		status: e.status,
		targetVersion: e.targetVersion,
		liveVersion: e.liveVersion,
		arn: e.arn,
		description: e.description,
		failureReason: e.failureReason,
	};
}

/** Deletions take a couple of minutes (about 140 seconds observed for an endpoint). */
export const DELETE_TIMEOUT_MS = 600_000;
const DELETE_POLL_MS = 5_000;

function isNotFound(error: unknown): boolean {
	return ((error as Error)?.message ?? '').includes('ResourceNotFoundException');
}

/**
 * Runs a call and returns its error (or undefined) instead of throwing, so the
 * caller decides outside a catch clause whether the error is fatal. Errors are
 * re-thrown unchanged: they already carry the AWS error type and message.
 */
async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
	try {
		await call();
		return undefined;
	} catch (error) {
		return error;
	}
}

/**
 * Removes a harness so Force Recreate can create it again under the same name.
 *
 * AgentCore refuses to delete a harness that still has named endpoints. The
 * endpoint the node manages (`managedEndpointName`) is deleted first; the node
 * re-creates it after the rebuild. Any other named endpoint was created outside
 * this node, possibly a pinned production endpoint, so it is never deleted:
 * Force Recreate stops with a message naming it. The function then deletes the
 * harness and waits until it is gone, so the following CreateHarness does not
 * collide with a harness that is still deleting.
 */
export async function deleteHarnessForRecreate(
	controlClient: ControlClient,
	harnessId: string,
	managedEndpointName: string | undefined,
	deleteManagedMemory = false,
	timeoutMs: number = DELETE_TIMEOUT_MS,
	pollMs: number = DELETE_POLL_MS,
	alreadyDeleting = false,
	managedMemoryId?: string,
): Promise<void> {
	if (alreadyDeleting) {
		// A previous run already started the delete; only wait for it to finish.
		await waitUntilGone(
			() => controlClient.getHarness(harnessId),
			`Harness ${harnessId}`,
			timeoutMs,
			pollMs,
		);
		return;
	}
	const endpoints = await listHarnessEndpoints(controlClient, harnessId);
	const named = endpoints
		.map((e) => e.endpointName as string)
		.filter((name) => !!name && name !== 'DEFAULT');
	const foreign = named.filter((name) => name !== managedEndpointName);
	if (foreign.length > 0) {
		throw new ApplicationError(
			`Force Recreate cannot delete harness ${harnessId} because it has named endpoints this node does not manage: ${foreign.join(', ')}. ` +
				`Delete them first if they are no longer needed, for example: aws bedrock-agentcore-control delete-harness-endpoint --harness-id ${harnessId} --endpoint-name ${foreign[0]}`,
		);
	}

	for (const name of named) {
		// AgentCore rejects deleting an endpoint while it is CREATING or UPDATING,
		// so let a build finish first (a failed build can be deleted directly).
		await waitWhileBuilding(controlClient, harnessId, name, timeoutMs, pollMs);
		const deleteError = await errorOf(() => controlClient.deleteHarnessEndpoint(harnessId, name));
		if (deleteError !== undefined && !isNotFound(deleteError)) throw deleteError;
		await waitUntilGone(
			() => controlClient.getHarnessEndpoint(harnessId, name),
			`Harness endpoint "${name}"`,
			timeoutMs,
			pollMs,
		);
	}

	const deleteError = await errorOf(() =>
		controlClient.deleteHarness(harnessId, deleteManagedMemory),
	);
	if (deleteError !== undefined && !isNotFound(deleteError)) throw deleteError;
	await waitUntilGone(
		() => controlClient.getHarness(harnessId),
		`Harness ${harnessId}`,
		timeoutMs,
		pollMs,
	);
	// A deleted managed memory store must be gone too, or the new harness's
	// memory (which reuses its name) collides with it.
	if (deleteManagedMemory && managedMemoryId) {
		await waitUntilGone(
			() => controlClient.getMemory(managedMemoryId),
			`Managed memory ${managedMemoryId}`,
			timeoutMs,
			pollMs,
		);
	}
}

async function waitWhileBuilding(
	controlClient: ControlClient,
	harnessId: string,
	endpointName: string,
	timeoutMs: number,
	pollMs: number,
): Promise<void> {
	const startedAt = Date.now();
	for (;;) {
		let status: string | undefined;
		const lookupError = await errorOf(async () => {
			const resp = await controlClient.getHarnessEndpoint(harnessId, endpointName);
			status = (resp.endpoint ?? {}).status as string | undefined;
		});
		if (lookupError !== undefined) {
			if (isNotFound(lookupError)) return;
			throw lookupError;
		}
		if (status !== 'CREATING' && status !== 'UPDATING') return;
		if (Date.now() - startedAt >= timeoutMs) {
			throw new ApplicationError(
				`Harness endpoint "${endpointName}" was still ${status} after ${Math.round(timeoutMs / 1000)} seconds, so Force Recreate could not delete it. Run the workflow again once the endpoint build finishes.`,
			);
		}
		await sleep(pollMs);
	}
}

async function waitUntilGone(
	get: () => Promise<unknown>,
	label: string,
	timeoutMs: number,
	pollMs: number,
): Promise<void> {
	const startedAt = Date.now();
	for (;;) {
		const lookupError = await errorOf(get);
		if (lookupError !== undefined) {
			if (isNotFound(lookupError)) return;
			throw lookupError;
		}
		if (Date.now() - startedAt >= timeoutMs) {
			throw new ApplicationError(
				`${label} was still deleting after ${Math.round(timeoutMs / 1000)} seconds. Run the workflow again (without Force Recreate) once it is gone.`,
			);
		}
		await sleep(pollMs);
	}
}
