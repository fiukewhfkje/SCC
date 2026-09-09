# SCC Lite planning payload reduction — 2026-09-09

## Result

Ordinary planning falls from **184,823 to 108,972 bytes: 75,851 bytes / 41.0398% smaller**
on the identical captured input. Every golden field reconstructs exactly. Detailed stays
917,294 bytes. The 75 KB and 50 KB aspirations were **not reached**; this pass does not
claim a mathematical minimum or remove evidence to hit a byte target.

Golden implementation: `8f41ee2ce640fffad12e66ddc6714de914810184`.
Optimized implementation: `735d19e4ee20a2667d649a86aafd2b8026473533`.
Starting repository HEAD: `3c6185055af6aac0f8d8a0b5df3c654eb3d6fb02` (the golden release's
final documentation commit). SQLite schema remains 15. MCP envelope remains 2.0, with
an explicit `factored-college-v1` planning representation marker and documented schema
fields. Canonical storage, identity, completion authority and source selection are unchanged.

## Measured contributors

Values below are serialized section values, excluding their parent property names and
separators. Nested rows overlap their enclosing category; do not add overlapping levels.
The JSON profiles include ranked sections and a disjoint wire-value/key accounting.

| Contributor | Before bytes | After bytes |
|---|---:|---:|
| College work, including inline evidence before | 137,053 | 36,819 |
| College evidence table | 0 | 23,206 |
| College source templates | 0 | 939 |
| College work defaults | 0 | 111 |
| Teacher sources, all current/history/documents | 27,327 | 27,327 |
| Completion references | 7,036 | 7,036 |
| Schoology assignments | 4,405 | 4,405 |
| Retained canonical SCHOOL work | 3,641 | 3,641 |
| Events | 2,327 | 2,327 |
| Source policy | 380 | 380 |
| Course names / section IDs / course IDs | 108 / 60 / 79 | unchanged |
| Historical teacher rows (subset of teacher sources) | 1,049 | 1,049 |
| General todos in this live capture | empty | empty |
| MCP envelope outside planning data | 264 | 264 |

College provenance—not teacher rows—was the largest measured redundancy. Its original
89,567-byte `source_evidence` values contained 140 evidence records: 24,132 bytes of
evidence IDs, 16,751 of source anchors, 14,055 of provider item IDs, 5,355 of source IDs,
3,640 of observed deadlines, 3,506 of titles, 2,247 of source types, 1,034 of source text,
and 560 of active flags, plus JSON keys/containers. All remain reconstructible.
Primary college work IDs alone still occupy 17,159 bytes and remain directly copyable.

Teacher-specific breakdown: columns 6,175; structure 6,166; raw text 3,747; source references
2,396; completion effects 2,027; anchor dates 792; source authority 609; manual notes 482;
document IDs 158 bytes. Human content values comprise 5,020 bytes of column-cell strings,
3,050 structured-cell strings, 3,747 raw row strings and 72 paragraph-string bytes.
Headers account for 1,008 column-header and 718 cell-header string bytes. These figures
measure representation components, not distinct English words. Existing exact flattened-
text elimination and course/source grouping already compact these rows. No teacher
transformation or historical text removal was justified by the profile in this pass.

`baseline-profile.json` and `optimized-profile.json` include timestamps, URLs, recursive
metadata fields, repeated string values, null/empty/false values, containers, keys and
envelopes. Repeated-value counts are diagnostic overlap, not a license to remove facts.
Raw provider/source metadata objects absent from planning are reported as zero; their
forensic forms remain in detailed mode.

## Transformations and deterministic justification

1. **Shared provenance defaults and literal ID prefixes:** source IDs/types/flags and
   repeated provenance-ID prefixes appear once per course source template. Explicit
   overrides preserve exceptions; original primary `work_id` strings remain literal.
2. **Parent-field inheritance and structured anchors:** omit a matching observed title or
   deadline only when it equals the owning work field exactly. Conflicting values stay
   explicit. Canonically serialized JSON anchors share exact scalar defaults; original
   key order is recorded. Noncanonical strings, changed key layouts and arbitrary raw
   strings remain literal, including whitespace.
3. **College work defaults:** only fields present in every item qualify for scalar
   defaults; explicit item values override them. Identity, title, notes and main deadline
   stay beside each item. Missing versus null values remain distinct.
4. **Labeled evidence table:** factor repeated provenance keys into column headers.
   Each work item references zero-based rows inside the SAME response. Sparse additional
   fields remain in the final labeled object column. Evidence order and ownership survive;
   there is no evidence dedupe, hidden page, second call or selection cap.
5. **Exact provenance suffix aliases:** when two provenance ID suffixes are identical
   throughout a template, record that literal relationship once; expand the original
   distinct prefixes separately. This does not merge canonical identities.

Measured sequential planning sizes were 147,522, 131,927, 121,048, 114,831 and 108,924
bytes after these families. The explicit format marker adds 48 bytes, giving 108,972.
Each family passed focused reliability and exact reconstruction checks before combination.
The inverse is shipped for deterministic testing and programmatic consumers. ChatGPT
receives schema descriptions explaining defaults, table ownership and provenance prefixes.
Agenda items precede supporting provenance; SCHOOL/GENERAL organization is unchanged.

An offline primary-work-ID prefix experiment measured 99,300 bytes before the format
marker, a further 9,624-byte saving. It was not adopted: completion commands would require
reconstructing primary mutation IDs. No candidate was rejected for a product preservation
failure. No arbitrary caps, lookback filters, fuzzy NLP, provider calls, SQL joins or caches
were introduced. No existing semantic expectation was weakened to improve byte metrics.

## Correctness and fresh holdout

- Exact whole-object equality after expansion against the immutable golden implementation
  on the identical live detailed capture: **PASS**. The script extracts golden source from
  Git, rather than treating the current implementation as its own historical reference.
- Existing 1,080 generated cases: **1,080/1,080**, including **720 historical cases**;
  all 100,440 cell-value obligations and 33,480 row identities/authorities still pass.
- New reversible-representation regression runs all 1,080 generated contexts and all
  permanent curated/semantic fixture inputs. Original expected obligations are unchanged.
- The 25 curated scenarios and all 19 previously repaired paths remain covered by the
  permanent Node/Worker/certification tests, including 2,501 rows and 251 documents.
- Stored semantic regressions: **92/92**, 100% structured precision/recall, zero observed
  resurrection, ambiguity errors or source-policy violations. Rescoring stored answers is
  not a new automated model run; exact input-fact equivalence is checked separately.
- New final replacement holdout: **8 questions / 4 input variants**, **8/8** Astra-session
  selections, 100% precision/recall; seven explicit item/text obligations plus whole-object
  reconstruction per case pass. It covers DST midnight/tomorrow, optional/required work,
  conflicts, overdue work, separate manual authority, degraded coverage, completion and
  an instruction appearing only in supplementary evidence. It passed on first use.

The first new holdout had one fixture error: an individual raw teacher-cell fragment was
labeled with a generated task key the golden projection does not expose. It preserves
that fragment as raw row evidence. The fixture now uses the actual stable source reference
and still requires the independent unfinished text. The preservation checker additionally
recognizes raw source-reference identities. The initial set was retired into regression
coverage; the separate replacement set above supplied the final fresh qualification.
No product change followed that error. Semantic trials remain bounded, self-authored and
same-session, not independent blind model evaluations.

## Repository and performance verification

Full `bash verify.sh`: **294 Node tests, 137 Worker tests across 22 files, 17 certification
checks (15 Worker + 2 rotation)** pass. Benchmark self-test, Apps Script pure/LMS/Quick
Capture/syntax checks, TypeScript, lint and Wrangler build pass. Lint exits zero with
warnings; not warning-free. MCP in-memory schemas and the optimized live-input output
schema pass. `git diff --check` passes. The entire gate was rerun successfully on exact commit `735d19e`, including the
read-only candidate-routing option in the existing benchmark transport.

Measured local medians, 30 samples after warmup on the same capture:

| Operation | Golden ms | Optimized ms |
|---|---:|---:|
| Projection | 1.8985 | 3.9410 |
| JSON serialization | 0.4552 | 0.3023 |

Compaction adds roughly 2 ms of local projection work while reducing serialization cost
and context bytes. It is not presented as a CPU-speed optimization. Baseline live planning
latency median over five requests is **313.95 ms**; final live measurements appear below.
The reference detailed response reports **16 SQLite queries, 3,100 rows read, 1,220 rows
returned, zero rows written**. The compactor performs zero I/O and changes none of the
underlying query paths. Wire/MCP data is measured in bytes; bytes/4 would only be a rough
token heuristic, so no actual token-count or model-latency claim is made.

## Production qualification and recommendation

The existing SCHOOL authentication/source-access gate passed while candidate
`0fb21ade-b313-48c0-a3e7-74b3b8d00088` remained at zero traffic. Initial qualification
found the SCHOOL bridge returning HTML instead of JSON on both the golden production
version and candidate. Integrity and last-known-good evidence stayed intact; promotion
was withheld. After the scheduled collector recovered, the candidate passed HEALTHY,
COMPLETE coverage, schema, exact fact equality and integrity checks at
`2026-09-09T20:55:35.268Z`. No source-health state was manually cleared or bypassed.

That exact candidate was promoted to **100% traffic**. Final ordinary, non-override live
qualification at **2026-09-09T20:56:41.313Z** returned the expected version UUID and Git
commit, HEALTHY diagnostics, clean integrity, COMPLETE coverage, 16/16 advertised output
schemas and five valid live responses. All 104 item checks and 69 teacher/document checks
pass: **61/61 current teacher rows, five historical rows, three documents**. The decoded
planning response equals the reference projection of live detailed evidence in full.
Schoology, SCHOOL Google bridge, HOME Google and Blackboard are HEALTHY; Canvas is
EXPECTED_DISABLED. The immediate first post-promotion diagnostic reported the older
version identity while subsequent calls reached the new one; that initial failed identity
check is retained in `production-initial-routing.json`, and the final check passes.

Live data changed during the elapsed hours, so final serialized sizes are **109,425 bytes
planning / 109,689 bytes including the MCP envelope**, and **921,367 bytes detailed**.
Replaying BOTH implementations on this final detailed capture yields **185,276 → 109,425
bytes**, still **75,851 bytes saved (40.9395%)**, with exact reconstruction. The detailed
increase is changing input data, not a detailed-view code change. The fixed original
capture comparison remains **184,823 → 108,972 (41.0398%)**.

Final live median planning latency is **443.28 ms** over five requests, compared with
**313.95 ms** before. These are small, unpaired network samples taken hours apart; they
show no demonstrated end-to-end latency improvement and do not isolate a regression.
Local same-input serialization improves, while compaction costs additional CPU as reported
above. Final query metrics remain **16 queries**, with **3,106 rows read / 1,224 returned /
zero written** as the data changes; no extra query or provider call was introduced.

**FREEZE recommended for the accepted bounded corpus and deployed representation.**
No known loss, resurrection, false suppression, identity, date/scope or source-policy
regression remains from this pass. The previous reliability suite remains the shipping
gate. This is not a universal English-reasoning or unlimited-context guarantee.

Remaining major contributors are college agenda records (36,819 bytes on the fixed
capture, including literal primary IDs), teacher/source evidence (27,327), and provenance
table rows (23,206). Further reduction is possible in principle, but reaching 75 KB or
50 KB would require materially more aggressive representation changes and fresh semantic
validation. Primary-ID encoding already demonstrated only about 9.6 KB additional saving
with a usability tradeoff. Removing historical text saves at most a small measured category
and lacks a deterministic proof of irrelevance. Additional complexity is not justified
as part of this focused pass; the achieved 41% saving preserves all golden facts and keeps
primary agenda items and mutation IDs readable.
