// Regenerates src/shell/seed-vault.json from the Aldermere demo vault.
//
//   node scripts/seed-aldermere.mjs [vault-dir]
//
// Default vault dir: ../files/aldermere-vault (beside this clone, where the
// synthetic case lives). The seed is the vault's page files as a
// path -> text map, sorted by path so page ids assigned at seed time are
// deterministic. Hidden engine state (.morrow/) is not seeded: the web
// demo starts with no disclosure log, no history, no registry — only the
// case. The case is synthetic and CC BY 4.0 (Team Whoop Whoop); the seed
// JSON carries that marking so the bundle itself says what it contains.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vaultDir = path.resolve(process.argv[2] ?? path.join(here, '../../files/aldermere-vault'));
const outFile = path.join(here, '../src/shell/seed-vault.json');

function readVault(dir, prefix = '') {
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue; // engine state, not case material
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) Object.assign(out, readVault(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

// Every seeded page carries its own synthetic declaration and L2
// classification in frontmatter: the AI layer releases synthetic
// material page by page (never whole-vault on one page's say-so), and
// L3 never goes to the cloud, so the demo case must say what it is on
// every page. Existing values in the source vault win.
function markSynthetic(text) {
  const lines = text.split('\n');
  if (lines[0] !== '---') return `---\nsynthetic: true\nclassification: L2\n---\n\n${text}`;
  const end = lines.indexOf('---', 1);
  if (end === -1) return text;
  const head = lines.slice(1, end);
  if (!head.some((l) => /^synthetic:/i.test(l))) head.push('synthetic: true');
  if (!head.some((l) => /^classification:/i.test(l))) head.push('classification: L2');
  return ['---', ...head, ...lines.slice(end)].join('\n');
}

const files = Object.fromEntries(
  Object.entries(readVault(vaultDir)).map(([name, text]) => [
    name,
    name.endsWith('.md') ? markSynthetic(text) : text,
  ]),
);
const seed = {
  name: 'Aldermere Components Ltd v Vostrel Automation GmbH',
  synthetic: true,
  license: 'CC BY 4.0',
  note: 'Synthetic demonstration case. No real parties, documents or data.',
  version: 1,
  files,
};
writeFileSync(outFile, `${JSON.stringify(seed, null, 1)}\n`);
const bytes = Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0);
console.log(`seed-vault.json: ${Object.keys(files).length} files, ${bytes} bytes of case text`);
