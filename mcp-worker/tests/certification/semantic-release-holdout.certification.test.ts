// Fresh release holdout, authored after the continuation development failures were
// repaired. Once executed this is frozen regression evidence, not an untouched set.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject } from "../../src/scc-sqlite.ts";
import { planningContext } from "../../src/planning-context.ts";
import { fastPlanningContext } from "../../src/fast-context.ts";

it("new winter agenda preserves five local-night deadlines and one completed state through repeated projection", async () => {
	const stub = env.SCC_SQLITE.getByName("release-holdout-winter");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject) => {
		const r = object.repository,
			now = "2026-12-20T12:00:00Z";
		r.insertCourse({
			course_id: "winter",
			course_name: "Winter seminar",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: now,
			updated_at: now,
		});
		for (let n = 0; n < 5; n++)
			r.insertWorkItem({
				work_id: `winter-${n}`,
				course_id: "winter",
				title: `Reflection ${n}`,
				due_at: "2026-12-21T04:59:00Z",
				canonical_status: "ACTIVE",
				notes: `Include citation ${n}`,
				created_at: now,
				updated_at: now,
			});
		r.setManualState({
			work_id: "winter-2",
			status: "DONE",
			status_set_at: now,
			updated_at: now,
			updated_by: "holdout",
		});
		const raw = r.phase4Context("2026-12-20", "2026-12-20", "2026-12-20").context as any;
		expect(raw.college.work_items).toHaveLength(5);
		const result = fastPlanningContext(await planningContext(await planningContext(raw)));
		const course = result.planning_evidence.courses.find(
			(c: any) => c.course_id === "winter",
		) as any;
		expect(course.college_work.map((w: any) => w.work_id).sort()).toEqual([
			"winter-0",
			"winter-1",
			"winter-3",
			"winter-4",
		]);
		expect(course.completed_reference.map((w: any) => w.work_id)).toEqual(["winter-2"]);
		expect(
			course.college_work.every((w: any) => w.due_at === "2026-12-20T23:59:00-05:00"),
		).toBe(true);
		for (const n of [0, 1, 3, 4])
			expect(JSON.stringify(course)).toContain(`Include citation ${n}`);
	});
});

it("new real coursework retains 25 provider instructions despite synthetic/test-fixture vocabulary", async () => {
	const stub = env.SCC_SQLITE.getByName("release-holdout-instructions");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject) => {
		const r = object.repository,
			now = "2026-09-09T12:00:00Z";
		r.insertCourse({
			course_id: "lab",
			course_name: "Lab",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertSource({
			source_id: "lab-provider",
			course_id: "lab",
			source_type: "BLACKBOARD_ICS",
			owner: "COLLEGE",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertWorkItem({
			work_id: "real-lab",
			course_id: "lab",
			title: "Synthetic material test fixture",
			due_at: "2026-09-09T18:00:00Z",
			canonical_status: "ACTIVE",
			created_at: now,
			updated_at: now,
		});
		for (let n = 0; n < 25; n++)
			r.insertWorkEvidence({
				evidence_id: `new-evidence-${n}`,
				work_id: "real-lab",
				course_id: "lab",
				source_id: "lab-provider",
				source_item_id: `real-provider-${n}`,
				observed_title: "Synthetic material test fixture",
				observed_due_at: "2026-09-09T18:00:00Z",
				source_text: `Safety instruction ${n}`,
				observed_at: now,
				active: true,
			});
		const raw = r.phase4Context("2026-09-09", "2026-09-09", "2026-09-09").context as any;
		const result = fastPlanningContext(await planningContext(raw));
		const work = (
			result.planning_evidence.courses.find((c: any) => c.course_id === "lab") as any
		).college_work[0];
		expect(work.work_id).toBe("real-lab");
		expect(work.source_evidence).toHaveLength(25);
		for (let n = 0; n < 25; n++)
			expect(
				work.source_evidence.some((e: any) => e.source_text === `Safety instruction ${n}`),
			).toBe(true);
	});
});
