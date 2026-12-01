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
if (!fs.lstatSync(directory).isDirectory()) throw Error('Project path must be a directory');
const files = { 'Code.js': path.join(root, projects[project]), 'appsscript.json': path.join(directory, 'appsscript.json') };
if (project === 'quick') files['QuickCapture.html'] = path.join(root, 'QuickCapture.html');

const existing = fs.lstatSync(destination, { throwIfNoEntry: false });
if (existing) {
  if (!existing.isDirectory()) throw Error('Staging destination must be a directory');
  for (const name of fs.readdirSync(destination)) {
    if (!Object.hasOwn(files, name)) throw Error(`Unexpected staged file: ${name}`);
    if (!fs.lstatSync(path.join(destination, name)).isFile()) throw Error(`Invalid staged file: ${name}`);
  }
}

const temp = fs.mkdtempSync(path.join(directory, '.stage-'));
const next = path.join(temp, 'next');
const previous = path.join(temp, 'previous');
let keepBackup = false;
try {
  fs.mkdirSync(next);
  for (const [name, source] of Object.entries(files)) {
    fs.copyFileSync(source, path.join(next, name), fs.constants.COPYFILE_EXCL);
  }
  // A rename cannot replace a nonempty directory. Preserve the old snapshot for rollback.
  if (existing) fs.renameSync(destination, previous);
  try {
    fs.renameSync(next, destination);
  } catch (error) {
    if (existing) {
      keepBackup = true;
      fs.renameSync(previous, destination);
      keepBackup = false;
    }
    throw error;
  }
} finally {
  if (!keepBackup) fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`Staged ${project}: ${Object.keys(files).join(', ')}`);
