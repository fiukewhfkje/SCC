# Historical Cloudflare authentication feasibility spike

> Historical certification artifact, completed August 29, 2026. It records an isolated experiment,
> not a current SCC Lite deployment or operator runbook. The disposable Worker, Cron, grants, and
> secrets were cleaned up. Final SCC Lite keeps the SCHOOL Apps Script read bridge; this document
> does not authorize moving providers or changing production authentication.

## Provenance and scope

The evidence came from the independent local repository `scc-cloudflare-auth-spike`, final commit
`1b77f1e989fffaef0d8046103754494c5bb0df9d`. The spike had its own Worker, SQLite Durable Object,
OAuth client, secrets, and default placement. It had no SCC binding and did not modify SCC code,
data, configuration, branches, Sheets, or production resources.

The experiment tested three questions:

1. Can a Cloudflare Worker retain separate encrypted HOME and SCHOOL Google read grants across a
   redeploy?
2. Can it perform bounded Google Drive metadata, Docs, and Sheets reads without broad/write scopes?
3. Can it call Schoology directly with OAuth 1.0 HMAC-SHA1 using GET-only provider requests?

Its OAuth implementation used authorization code plus PKCE S256, random one-time state, hashed
state storage, expiry/replay rejection, separate role keys, and AES-256-GCM encryption for refresh
credentials. Google scopes were limited to `openid`, email, Drive metadata read-only, Docs
read-only, and Sheets read-only. Provider routes were fixed and bounded rather than generic
proxies.

## Live findings

### HOME Google: feasible for the tested account

HOME authorization, exact-scope validation, bounded Drive metadata, one shared/non-owned Doc read,
one bounded Sheet range, refresh-token renewal, and post-redeploy persistence all passed. Three
bounded samples per metric recorded zero failures. Representative medians were 91 ms for refresh
exchange, 461 ms for Drive metadata, 265 ms for Docs, 246 ms for Sheets, and 417 ms for combined
Worker refresh plus Drive. This small sample was feasibility evidence, not a production latency
guarantee.

### SCHOOL Google: blocked by district policy

The intended SCHOOL account reached Google authorization but stopped with
`access_not_configured`: Example School District restricted access and required district approval. No
policy bypass or request-access action was attempted, and no SCHOOL grant was stored. Therefore the
spike did not prove SCHOOL identity, shared-file reads, refresh, or persistence. This was a
Workspace policy result, not evidence that Google APIs or file sharing are generally incompatible.

### Schoology: feasible for the bounded direct path

Two-legged OAuth 1.0 authenticated successfully. Current user, enrolled sections, one representative
assignment, one bounded event, and one scheduled read passed using GET-only calls. Three bounded
samples had zero failures; representative medians were 157 ms for current-user authentication,
276 ms for the representative data read, and 564 ms for total Worker/provider work. No write or
stress test was performed.

### Cloudflare runtime

SQLite Durable Object initialization, encrypted grant storage, readback, refresh after redeploy,
and one intentional scheduled execution passed. Additional callbacks observed while Cron removal
propagated were documented; after credentials were cleared they could not reach providers. This was
a bounded functional test, not a production-scale quota qualification.

## Security and cleanup result

Automated validation passed 20 tests plus TypeScript, lint, secret hygiene, and Wrangler dry-run.
Coverage included encryption tampering, PKCE/state/replay, role isolation, safe failures,
unauthorized routes, Durable Object eviction/reload, token non-exposure, and read-only route shape.

No access token, refresh token, authorization code, encryption key, or client secret was committed
or returned. Temporary grants, Cron, and all six disposable Worker secret names were removed. The
downloaded OAuth client file was removed locally. The isolated Google Cloud OAuth client itself was
not revoked during the recorded cleanup.

## Architectural conclusion

The experiment classified the architecture as **partial: SCHOOL bridge required**. HOME Google and
Schoology were viable Cloudflare-native inputs for the tested bounded paths; direct SCHOOL Google
access remained blocked by institution policy. Final SCC Lite therefore correctly retained the
authenticated SCHOOL Apps Script as a narrow read/permission boundary. Any future provider move is
a separate product and security decision requiring fresh policy approval, scope review, quota
qualification, and production certification.

The original step-by-step post-reset runbook was intentionally not imported. It referenced a
cleaned-up disposable Worker and deleted secrets and would be misleading as a current operational
procedure.
