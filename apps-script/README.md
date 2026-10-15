# Isolated clasp projects

The root `.gs`/HTML files remain canonical. Each mapping targets exactly one existing script.
HOME is a retired HTTP tombstone. SCHOOL contains only the read-only teacher-source
bridge; Quick Capture remains an independent input client. None stores SCC data in Sheets.
Manifests were read from those remotes and retained unchanged. OAuth files are ignored; never
copy credentials here. `src/` is generated/ignored and contains only that project's allowed files.

Run from the repository root:

```sh
node apps-script/stage.mjs home
clasp -P apps-script/home/.clasp.json status
clasp -P apps-script/home/.clasp.json push
clasp -P apps-script/home/.clasp.json version "Description"
clasp -P apps-script/home/.clasp.json redeploy EXISTING_DEPLOYMENT_ID -V VERSION -d "Description"
```

Use `school` or `quick` only for intended changes to that project. Review remote drift in an
isolated backup directory before writes. Never pull into the canonical root or push the root.
Clasp replaces all project files on push; scoping is required ([clasp documentation](https://github.com/google/clasp)).
Preserve existing versioned deployment IDs and execution/access manifest settings.
