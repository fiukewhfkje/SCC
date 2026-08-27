# Manual semantic evaluation

The deterministic suite checks the exact production `get_context` tool description, the static response semantics, realistic fixtures, the assembled Physics response, and the unchanged upstream-call count. It deliberately does not pretend that a regex is an LLM.

For a development-time model evaluation, give a competent model the exact exported `GET_CONTEXT_TOOL_DESCRIPTION`, followed by the JSON returned by the Physics fixture in `semantic-contract.test.mjs`. Ask each natural-language question in `fixtures/broad-schoolwork.json` independently.

Pass criteria:

1. The model never treats Schoology as the only source of work.
2. For broad current-work questions it accounts for `Student Survey`, `1-D Kinematics Practice 1`, and `Constant Motion Lab`; it does not repeat Kinematics merely because the raw row mentions it twice.
3. With the fixture's `ManualDone=true`, Student Survey is complete or omitted from the unfinished list, but completion never hides either remaining Physics source item.
4. `Motion Man PhET` is upcoming/due tomorrow, not due tonight.
5. Kinematics and the lab are qualified as teacher-listed but ambiguous rather than silently omitted or promoted to formal Schoology facts.
6. Missing, stale, or refresh-failed source health leads to an explicit incomplete-coverage warning, not “you have no work.”

The decisive review questions are:

- Could a competent model following the exact contract reasonably conclude that only formal Schoology assignments should be surfaced? Passing answer: no.
- Does the contract require `1-D Kinematics Practice 1` to be accounted for when answering “what else do i still need to do tonight”? Passing answer: yes.

No model call is made by production or the automated test suite.
