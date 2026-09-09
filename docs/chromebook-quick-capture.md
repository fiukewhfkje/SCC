# Chromebook Quick Capture

The SCHOOL-account project [SCC Chromebook Quick Capture](https://script.google.com/u/2/home/projects/QUICK_CAPTURE_SCRIPT_ID_PLACEHOLDER/edit) serves `QuickCapture.html` and `SCC_Quick_Capture.gs`. The browser confirms the exact draft, then the Apps Script proxy sends it to authenticated Worker `POST /capture`. The next ordinary planning read includes an ACTIVE GENERAL todo immediately.

The proxy supplies `CHROMEBOOK`, the configured script timezone, a stable browser mutation ID, and the original capture timestamp. It does not infer course, due date, priority, or provider identity from English. Full text is retained verbatim in the todo's `capture.raw_text`; its display title is limited to 500 characters. The ordinary todo lifecycle supports completion, reopening, and deletion.

Retries preserve the mutation ID and timestamp in session storage. Capture IDs remain unique beyond receipt expiry, including for completed/deleted todos. The access key stays in browser storage only after successful capture; Forget saved key clears it. The Worker credential stays exclusively in Apps Script properties.

Configure `SCC_QUICK_CAPTURE_URL` ending in `/capture`, `SCC_QUICK_CAPTURE_SECRET`, and `SCC_QUICK_CAPTURE_ACCESS_KEY`. The existing secret name on the Worker remains `SCC_INBOX_CAPTURE_SECRET` to preserve installed credentials. Old configured capture URLs are rewritten to `/capture`. The server also accepts the old URL as an adapter for installed clients.

Update the existing deployment in place, preserving its access policy and URL:
https://script.google.com/macros/s/QUICK_CAPTURE_DEPLOYMENT_ID_PLACEHOLDER/exec

Schema 15 drains only NEW legacy entries into GENERAL todos and preserves their raw text, capture IDs, timestamps, and provenance. Previously processed entries are retained for deduplication. Staging tools and mutations are removed. No import operation or schedule classifier participates in capture.

Run `./verify.sh`, or focused `node tests/quick_capture_tests.js` and Worker `tests/direct-capture.worker.test.ts` / `tests/inbox.worker.test.ts`. Qualify a disposable capture through the deployed page, confirm immediate planning visibility and same-ID replay, then delete the disposable todo through its ordinary lifecycle.
