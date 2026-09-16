# Teacher scheduling acceptance scenario

These are raw teacher rows for September 2026. Semantic interpretation belongs to the model; no backend phrase matching or inferred-deadline storage is introduced.

| Date | Classwork | Homework |
| --- | --- | --- |
| 9/14 | 2-D Kinematics Notes Part 2; Projectile Problems 1 | Projectile Problems 1 |
| 9/15 | Go over Projectile Problems 1; 2-D Kinematics Notes Part 3 | Projectile Problems 1; Projectile Problems 2 |
| 9/16 | Hit or Miss Lab | Projectile Problems 2; Hit or Miss Lab |
| 9/17 | Hit or Miss Lab; Go over Projectile Problems 2; Projectile Problems 3 | Projectile Problems 2; Hit or Miss Lab; Projectile Problems 3 |
| 9/18 | Go over Projectile Problems 3; 2-D Kinematics Review | Projectile Problems 3; 2-D Kinematics Review |

Invalid: “Projectile Problems 2 first appears as homework 9/15, therefore it is due/urgent the night of 9/15.”

Before confirmation: inspect the chronological surrounding rows and ask: “Projectile Problems 2 appears across several days and seems to be reviewed/used in class Thursday 9/17. Should I treat Wednesday 9/16 night as the planning deadline?” Do not persist anything until the user explicitly confirms. Wording differences, continuations, disappearance/reappearance and later explicit deadlines must be considered semantically, not matched by a backend parser.

After confirmation: set the complete note on the exact intended row using its source_ref. Future ordinary planning says “Projectile Problems 2 — due Wednesday night,” without re-explaining inference or re-asking. This user-confirmed note overrides every provider/LMS due date, explicit teacher scheduling evidence, imported course plans, model inference and raw row dates, in that order. Preserve any exact user time; never invent 11:59 PM.

Correction: a later user-confirmed Thursday-night deadline replaces the whole previous note. Removal: set_manual_note with note: null clears the clarification, and ordinary source reasoning resumes. Raw teacher rows, provider deadlines and unrelated completion/equivalence are unchanged.

The live descriptions are tested for these rules and the real MCP/SQLite integration tests exercise create, replacement, correction, clear, replay, stale versions and state isolation. These tests verify the contract and deterministic storage, not guaranteed behavior of any downstream reasoning model or proof of user approval.
