# Legacy School Command Center reconstruction archive

> Historical provenance pointer. This is not the current SCC Lite architecture, source tree,
> schema, deployment guide, or recovery procedure.

`SCC-Git-Reconstruction` is a separate reconstruction of the earlier School Command Center Apps
Script application. Its private Git remote is `<private-legacy-repo>`; local main and
remote main were both `726e3d5b0d08bf95529d36d6f9abe330457c1e45` at the final SCC Lite documentation
consolidation.

The archive preserves 29 historical source checkpoints from V1 through the V3.4 rescued final,
with `reconstructed/*` tags, a machine-readable reconstruction manifest, source-tree hashes,
chronology/provenance evidence, explicit audit-failing intermediate states, and documented
limitations. It also records why an incomplete V3.4 R9 candidate was omitted rather than repaired
with invented content.

The reconstructed application is materially different from SCC Lite: it contains the legacy UI,
planning, Calendar, Drive, archive, upload, Lumina, and Apps Script service layers. Its source and
tags are valuable historical evidence but must not be copied into SCC Lite or treated as current
production behavior.

The standalone repository is intentionally retained because its unique code history, tags, and
manifest are not reducible to this pointer. Its own `README.md`, `docs/INVESTIGATION_REPORT.md`, and
`docs/RECONSTRUCTION_MANIFEST.json` remain the authoritative reconstruction record.
