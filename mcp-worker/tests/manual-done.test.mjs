import assert from "node:assert/strict";
import test from "node:test";

import { prepareManualDoneRequest, sourceTaskItemKey } from "../src/manual-done.ts";

test("existing Schoology ManualDone requests pass through unchanged", async () => {
	const request = {
		item_key: "section:1000000005:assignment:12345",
		course_name: "AP Biology",
		title: "Schoology assignment",
	};
	assert.strictEqual(await prepareManualDoneRequest(request), request);
});

test("source-only task identity is stable across harmless title formatting changes", async () => {
	const first = await sourceTaskItemKey({
		section_id: "1000000005",
		title: "EC Introduction Pearson",
		due_date: "2026-08-24",
	});
	const repeatedMention = await sourceTaskItemKey({
		section_id: " 1000000005 ",
		title: "ec introduction—PEARSON!",
		due_date: "2026-08-24",
	});
	assert.equal(first, repeatedMention);
	assert.match(first, /^source:1000000005:task:2026-08-24:[A-Za-z0-9_-]{24}$/);
});

test("one source row's distinct tasks receive distinct identities", async () => {
	const pearson = await sourceTaskItemKey({
		section_id: "1000000005",
		title: "EC Introduction Pearson",
		due_date: "2026-08-24",
	});
	const notebook = await sourceTaskItemKey({
		section_id: "1000000005",
		title: "Get notebook",
		due_date: "2026-08-25",
	});
	assert.notEqual(pearson, notebook);
});

test("same source task in different courses and similar tasks in one course remain separate", async () => {
	const biology = await sourceTaskItemKey({
		section_id: "1000000005",
		title: "Chapter 1 Review",
		due_date: "2026-08-24",
	});
	const physics = await sourceTaskItemKey({
		section_id: "1000000001",
		title: "Chapter 1 Review",
		due_date: "2026-08-24",
	});
	const biologyQuestions = await sourceTaskItemKey({
		section_id: "1000000005",
		title: "Chapter 1 Review Questions",
		due_date: "2026-08-24",
	});
	assert.notEqual(biology, physics);
	assert.notEqual(biology, biologyQuestions);
});

test("Unicode normalization is stable without merging distinct words", async () => {
	const composed = await sourceTaskItemKey({
		section_id: "section",
		title: "Café — résumé",
	});
	const decomposed = await sourceTaskItemKey({
		section_id: "section",
		title: "Cafe\u0301 / RE\u0301SUME\u0301!",
	});
	const different = await sourceTaskItemKey({
		section_id: "section",
		title: "Café résumé questions",
	});
	assert.equal(composed, decomposed);
	assert.notEqual(composed, different);
});

test("impossible source due dates and ambiguous key inputs are rejected", async () => {
	await assert.rejects(
		sourceTaskItemKey({ section_id: "section", title: "Task", due_date: "2026-02-29" }),
		/valid YYYY-MM-DD/,
	);
	await assert.doesNotReject(
		sourceTaskItemKey({ section_id: "section", title: "Task", due_date: "2028-02-29" }),
	);
	await assert.rejects(
		prepareManualDoneRequest({
			item_key: "section:one:assignment:two",
			source_task: { section_id: "section", title: "Task" },
		}),
		/not both/,
	);
});

test("source identity normalization remains deterministic across a small adversarial corpus", async () => {
	const distinct = new Set();
	for (let index = 0; index < 50; index += 1) {
		const canonical = await sourceTaskItemKey({
			section_id: "section-a",
			title: `Task ${index} Review`,
			due_date: "2026-08-24",
		});
		const noisy = await sourceTaskItemKey({
			section_id: " section-a ",
			title: `  TASK\t${index} — review!!!  `,
			due_date: "2026-08-24",
		});
		assert.equal(canonical, noisy);
		distinct.add(canonical);
	}
	assert.equal(distinct.size, 50);
	await assert.doesNotReject(
		sourceTaskItemKey({ section_id: "section-a", title: "Malformed \uD800 Unicode task" }),
	);
});

test("source-only requests become ordinary ManualDone upserts with useful metadata", async () => {
	const request = await prepareManualDoneRequest({
		source_task: {
			section_id: "1000000005",
			title: "EC Introduction Pearson",
			due_date: "2026-08-24",
		},
		course_name: "AP Biology",
	});
	assert.equal(request.course_name, "AP Biology");
	assert.equal(request.title, "EC Introduction Pearson");
	assert.match(request.item_key, /^source:1000000005:task:2026-08-24:/);
	assert.equal(request.source_task, undefined);
});

test("explicit raw-source relationships use deterministic keys without rewriting canonical identity", async () => {
	const canonical = "schoology:assignment:csa:42";
	const source = {
		section_id: "csa",
		title: "Turn and Talk #2 is due at the BEGINNING of Class.",
	};
	const prepared = await prepareManualDoneRequest({
		item_key: canonical,
		linked_source_tasks: [source],
	});
	assert.equal(prepared.item_key, canonical);
	assert.deepEqual(prepared.linked_item_keys, [await sourceTaskItemKey(source)]);
	assert.equal(prepared.linked_source_tasks, undefined);
	assert.equal(prepared.equivalence_titles[await sourceTaskItemKey(source)], source.title);
});
