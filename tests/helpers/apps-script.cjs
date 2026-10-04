const fs = require('node:fs');
const vm = require('node:vm');

// Every load gets a fresh sandbox. Service fakes remain explicit in each suite.
function loadAppsScript(file, overrides = {}) {
  const context = vm.createContext({console, ...overrides});
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, {filename: file});
  return context;
}

function formatDate(date, timeZone, pattern) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  if (pattern === 'yyyy') return parts.year;
  if (pattern === 'M') return String(Number(parts.month));
  if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  if (pattern === "yyyy-MM-dd'T'HH:mm:ss'Z'") {
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
  }
  throw new Error(`Unsupported test format: ${pattern}`);
}

module.exports = {loadAppsScript, formatDate};
