#!/usr/bin/env node
/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: MIT
 */
/**
 * Checks a workflow against n8n's template guidelines, calibrated against three
 * templates n8n actually approved (Cognee self-improve, Gmail invoice
 * extraction, RAG customer support).
 *
 * Rules an earlier version of this script enforced and those approved templates
 * break, so they are deliberately NOT checked here:
 *   - "sections must group 2 or more nodes": the invoice template ships two
 *     stickies covering no nodes, the RAG one ships a 1884x2136 SQL reference.
 *   - "sections must be white (7)": the RAG template uses colour 4 on three.
 *   - "main sticky must be 480 wide / under 900 tall": the RAG main sticky is
 *     2160x848. Those two numbers are defaults in n8n's sticky generator, not
 *     review criteria.
 *   - "everything on the 16px grid": the invoice template has an off-grid sticky.
 *
 * What the approved set does agree on, and what this checks: exactly one yellow
 * overview at the top-left with the required headings, content in the 100 to 300
 * word range, and every sticky tall enough for its own text. Clipping is the
 * thing reviewers actually reject.
 */
import { readFileSync } from 'node:fs';

const STICKY = 'n8n-nodes-base.stickyNote';
const NODE = 96;

// Observed in the approved set: 151 and 170 words in a 480px-wide overview,
// with content filling 96 to 104 percent of the box height.
const WORDS_MIN = 100;
const WORDS_MAX = 300;


const wordCount = (s) =>
	s
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/[#*`[\]()>|-]/g, ' ')
		.split(/\s+/)
		.filter(Boolean).length;

/**
 * Rendered height of sticky markdown, in canvas px. Every constant was measured
 * off a rendered n8n 2.x sticky rather than derived from CSS: the CSS-derived
 * version under-measured by ~110px on a 900px sticky, which is how clipped
 * content reached review twice. A 480px sticky wraps its text at 384px.
 */
export function contentHeight(content, boxWidth) {
	const usable = boxWidth - 96;
	const GLYPH = 0.5;
	const wrap = (text, px) => {
		const words = text.split(/\s+/).filter(Boolean);
		if (!words.length) return 1;
		let lines = 1;
		let cur = 0;
		for (const w of words) {
			const ww = w.length * px * GLYPH;
			if (cur === 0) cur = ww;
			else if (cur + px * GLYPH + ww <= usable) cur += px * GLYPH + ww;
			else {
				lines++;
				cur = ww;
			}
		}
		return lines;
	};

	let total = 22; // first baseline sits ~22px down
	let inFence = false;
	let fenceLines = 0;
	let prevBlank = false;

	for (const raw of content.split('\n')) {
		const line = raw.trimEnd();
		if (line.trim().startsWith('```')) {
			if (inFence) {
				total += fenceLines * 20 + 48;
				inFence = false;
				fenceLines = 0;
			} else inFence = true;
			continue;
		}
		if (inFence) {
			fenceLines++;
			continue;
		}
		if (!line.trim()) {
			prevBlank = true;
			continue;
		}
		const h12 = /^#{1,2}\s/.test(line);
		const h3 = /^#{3,6}\s/.test(line);
		const li = /^\s*([-*+]|\d+\.)\s/.test(line);
		const txt = line
			.replace(/^#{1,6}\s*/, '')
			.replace(/^\s*([-*+]|\d+\.)\s*/, '')
			.replace(/\*\*(.+?)\*\*/g, '$1')
			.replace(/`([^`]*)`/g, '$1')
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

		if (h3) total += 48;
		else if (h12) total += wrap(txt, 24) * 22 + 12;
		else if (li) total += 28 + (wrap(txt, 14) - 1) * 18;
		else total += wrap(txt, 14) * 25 + (prevBlank ? 3 : 0);
		prevBlank = false;
	}
	if (inFence && fenceLines) total += fenceLines * 20 + 48;
	return Math.ceil(total + 32);
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-template-guidelines.mjs');
const files = isMain ? process.argv.slice(2) : [];
if (isMain && !files.length) {
	console.error('usage: node scripts/check-template-guidelines.mjs <workflow.json> [...]');
	process.exit(2);
}

let problems = 0;
for (const file of files) {
	console.log(`\n=== ${file.split('/').pop()}`);
	const wf = JSON.parse(readFileSync(file, 'utf8'));
	const stickies = wf.nodes.filter((n) => n.type === STICKY);
	const nodes = wf.nodes.filter((n) => n.type !== STICKY);
	const mains = stickies.filter((s) => s.parameters.color === undefined);
	const fail = (m) => {
		console.log(`  FAIL  ${m}`);
		problems++;
	};

	if (mains.length !== 1) fail(`${mains.length} yellow overview stickies, must be exactly 1`);

	for (const m of mains) {
		const c = m.parameters.content;
		const w = wordCount(c);
		if (stickies.some((s) => s.position[0] < m.position[0])) fail('overview is not left-most');
		if (stickies.some((s) => s.position[1] < m.position[1])) fail('overview is not top-most');
		if (w < WORDS_MIN || w > WORDS_MAX) fail(`overview is ${w} words, must be ${WORDS_MIN} to ${WORDS_MAX}`);
		if (!c.includes('### How it works')) fail("overview has no '### How it works'");
		// n8n's own generator emits '### Setup steps', and both approved templates
		// use that exact heading. '### Setup' alone is not what they publish.
		if (!c.includes('### Setup steps')) fail("overview has no '### Setup steps'");

		// The generator sets the overview h2 to the workflow name verbatim
		// (formatMainOverview: '## ' + workflowName). Both approved templates match.
		const h2 = (c.split('\n')[0] || '').replace(/^##\s*/, '').trim();
		if (wf.name && h2 !== wf.name) fail(`overview h2 "${h2}" is not the workflow name "${wf.name}"`);

		// Setup steps are '-' bullets in the generator and in both approved
		// templates. A numbered list there is our own invention.
		const setup = c.split('### Setup steps')[1] || '';
		const setupBody = setup.split(/\n### /)[0];
		if (/^\s*\d+\.\s/m.test(setupBody)) fail('setup steps are numbered; the approved pattern uses "-" bullets');
		if (!/^\s*-\s/m.test(setupBody)) fail('setup steps are not "-" bullets');

		// How it works is a prose paragraph in both approved templates, not a list.
		const hiw = (c.split('### How it works')[1] || '').split(/\n### /)[0];
		if (/^\s*\d+\.\s/m.test(hiw)) fail('how it works is a numbered list; the approved pattern uses prose');
	}

	// Section sticky titles: the generator asks for 3 to 6 words in sentence case,
	// and the approved templates are verb-led ("Ingest and evaluate skill").
	for (const s of stickies) {
		if (s.parameters.color === undefined) continue;
		const first = s.parameters.content.split('\n')[0];
		if (!first.startsWith('## ')) continue; // '### Try it' style reference stickies
		const title = first.replace(/^#+\s*/, '').trim();
		const n = title.split(/\s+/).length;
		if (n < 3 || n > 6) fail(`section title "${title}" is ${n} words, the generator asks for 3 to 6`);
		const rest = title.split(/\s+/).slice(1);
		if (rest.some((w) => /^[A-Z][a-z]/.test(w) && !/^(AWS|AI|API|ARN|ID|Slack|Amazon|Bedrock|AgentCore|Actor|Python|Code|Simple|Memory)$/.test(w))) {
			fail(`section title "${title}" is not sentence case`);
		}
	}

	// The rule that matters: nothing clips.
	for (const s of stickies) {
		const { width, height, content } = s.parameters;
		const need = contentHeight(content, width);
		const head = content.split('\n')[0].slice(0, 34);
		// Cognee, an approved template, measures at 102% of its box, so the model
		// has a few percent of error in this direction. Fail only past that.
		if (need / height > 1.05) fail(`"${head}" clips: needs ~${need}px in ${height}px`);
	}

	// A node sitting on top of sticky text is the other thing reviewers see.
	for (const s of stickies) {
		const [sx, sy] = s.position;
		const { width, content } = s.parameters;
		const textBottom = sy + contentHeight(content, width);
		for (const n of nodes) {
			const [nx, ny] = n.position;
			const overlapsX = nx < sx + width && nx + NODE > sx;
			// The approved Cognee template has a node 6px inside the measured text
			// band, so allow a small margin: this model is accurate to a few px,
			// not exact.
			if (overlapsX && ny + 12 < textBottom && ny + NODE > sy) {
				fail(`node "${n.name}" covers text of "${content.split('\n')[0].slice(0, 26)}"`);
			}
		}
	}

	// Sticky-on-sticky overlap, ignoring deliberate nesting.
	for (let i = 0; i < stickies.length; i++) {
		for (let j = i + 1; j < stickies.length; j++) {
			const a = stickies[i];
			const b = stickies[j];
			const ar = { x: a.position[0], y: a.position[1], x2: a.position[0] + a.parameters.width, y2: a.position[1] + a.parameters.height };
			const br = { x: b.position[0], y: b.position[1], x2: b.position[0] + b.parameters.width, y2: b.position[1] + b.parameters.height };
			const nested = (ar.x <= br.x && ar.y <= br.y && ar.x2 >= br.x2 && ar.y2 >= br.y2) || (br.x <= ar.x && br.y <= ar.y && br.x2 >= ar.x2 && br.y2 >= ar.y2);
			if (!nested && ar.x < br.x2 && ar.x2 > br.x && ar.y < br.y2 && ar.y2 > br.y) {
				fail(`stickies "${a.parameters.content.slice(3, 22)}" and "${b.parameters.content.slice(3, 22)}" overlap`);
			}
		}
	}
}

if (isMain) {
	console.log(problems ? `\nRESULT: ${problems} problem(s).` : '\nRESULT: matches the approved-template pattern.');
	process.exit(problems ? 1 : 0);
}
