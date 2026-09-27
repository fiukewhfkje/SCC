// Deterministic project isolation: clasp can only see this project's staged source.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projects = { home: 'SCC_Lite_Main.gs', school: 'SCC_Lite_Bridge.gs', quick: 'SCC_Quick_Capture.gs' };
const project = process.argv[2];
if (!Object.hasOwn(projects, project)) throw Error('Specify home, school or quick');
const directory = path.join(root, 'apps-script', project);
const destination = path.join(directory, 'src');
fs.mkdirSync(destination, { recursive: true });
const files = { 'Code.js': path.join(root, projects[project]), 'appsscript.json': path.join(directory, 'appsscript.json') };
if (project === 'quick') files['QuickCapture.html'] = path.join(root, 'QuickCapture.html');
for (const existing of fs.readdirSync(destination))
  if (!Object.hasOwn(files, existing)) throw Error(`Unexpected staged file: ${existing}`);
for (const [name, source] of Object.entries(files)) fs.copyFileSync(source, path.join(destination, name));
console.log(`Staged ${project}: ${Object.keys(files).join(', ')}`);
