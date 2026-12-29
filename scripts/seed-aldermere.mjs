// Regenerates src/shell/seed-vault.json from the Aldermere demo vault.
//
//   node scripts/seed-aldermere.mjs [vault-dir] [out-file]
//
// Default vault dir: ../files/aldermere-vault (beside this clone, where the
// synthetic case lives). The seed is the vault's page files as a
// path -> text map, sorted by path so page ids assigned at seed time are
// deterministic. Hidden engine state (.morrow/) is not seeded: the web
// demo starts with no disclosure log, no history, no registry — only the
// case. The case is synthetic and CC BY 4.0 (Team Whoop Whoop); the seed
// JSON carries that marking so the bundle itself says what it contains.
//
// W-04: only the explicit whitelist below may enter the seed. Anything
// else in the source directory — a real client note dropped in, an
// unknown attachment — fails the run non-zero before the output is
// touched, instead of being auto-stamped synthetic + L2 + CC BY into
// the public bundle. Adding a demo file means adding it here, on
// purpose, in the same commit.
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vaultDir = path.resolve(process.argv[2] ?? path.join(here, '../../files/aldermere-vault'));
const outFile = path.resolve(process.argv[3] ?? path.join(here, '../src/shell/seed-vault.json'));

const WHITELIST = [
  "Chronology/2025-02-14 Framework Agreement signed.md",
  "Chronology/2025-03-03 PO-2201 issued 400 units.md",
  "Chronology/2025-03-18 Batch 1 delivered DN-881.md",
  "Chronology/2025-03-20 Invoice INV-1041 issued.md",
  "Chronology/2025-04-08 Impersonation email changes bank account.md",
  "Chronology/2025-04-09 Alleged verification call.md",
  "Chronology/2025-04-10 Internal verification email.md",
  "Chronology/2025-04-15 Payment to impersonator account.md",
  "Chronology/2025-04-19 INV-1041 due date unpaid.md",
  "Chronology/2025-04-28 PO-2202 issued with standard terms.md",
  "Chronology/2025-05-01 Draft Amendment No 1 circulated unsigned.md",
  "Chronology/2025-05-08 Batch 2 acceptance certificate dated.md",
  "Chronology/2025-05-09 Batch 2 delivered DN-904.md",
  "Chronology/2025-05-12 Invoice INV-1077 issued.md",
  "Chronology/2025-05-22 Duplicate invoice INV-1041-R received.md",
  "Chronology/2025-06-11 INV-1077 due date withheld.md",
  "Chronology/2025-09-02 Request for Arbitration filed.md",
  "Chronology/2025-10-14 Response and Counterclaim filed.md",
  "Chronology/2025-12-09 Procedural Order No 1 issued.md",
  "Chronology.md",
  "Disclosure Log.md",
  "Evidence/C-1 Framework Supply Agreement.md",
  "Evidence/C-10 Quantum Summary.md",
  "Evidence/C-2 Purchase Order PO-2201.md",
  "Evidence/C-3 Order Confirmation Emails.md",
  "Evidence/C-4 Invoice INV-1041.md",
  "Evidence/C-5 Invoice INV-1077.md",
  "Evidence/C-6 Delivery Notes and Acceptance Certificates.md",
  "Evidence/C-7 Payment Demand.md",
  "Evidence/Document Index.md",
  "Evidence/Expert Report Outline Priya Nair.md",
  "Evidence/Hearing Transcript Excerpt.md",
  "Evidence/Procedural Order No 1.md",
  "Evidence/R-1 Purchase Order PO-2202 and Standard Terms.md",
  "Evidence/R-2 Email Directing Change of Bank Account.md",
  "Evidence/R-3 Internal Payment Approval.md",
  "Evidence/R-4 Invoice INV-1041-R.md",
  "Evidence/R-5 Internal Verification Email.md",
  "Evidence/R-6 Reply Denying Discharge.md",
  "Evidence/R-7 Draft Amendment No 1 Unsigned.md",
  "Evidence/Request for Arbitration.md",
  "Evidence/Response and Counterclaim.md",
  "Evidence/Witness Statement Eleanor Hartley.md",
  "Evidence/Witness Statement Stefan Keller.md",
  "Evidence/X-1 Email Header Extract.md",
  "Evidence.md",
  "Home.md",
  "Issue-Evidence Map.canvas",
  "Timetable/2026-01-16 AI disclosure log update.md",
  "Timetable/2026-01-16 Joint chronology exchange.md",
  "Timetable/2026-02-27 Witness statements.md",
  "Timetable/2026-03-27 Expert reports.md",
  "Timetable/2026-05-15 Hearing one day London.md",
  "Timetable.md",
];
const allowed = new Set(WHITELIST);

function listVault(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue; // engine state, not case material, never seeded
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(full);
    // a whitelisted name that is a symlink would stamp vault-external
    // content synthetic into the public bundle; refuse any link
    if (stat.isSymbolicLink()) throw new Error(`seed-aldermere: symlink refused: ${rel}`);
    if (stat.isDirectory()) out.push(...listVault(full, rel));
    // wave5: refuse FIFO/socket/device before any read — an unknown
    // FIFO used to hang the seed forever, read before whitelist check
    else if (!stat.isFile()) throw new Error(`seed-aldermere: not a regular file, refusing: ${rel}`);
    else out.push(rel);
  }
  return out;
}

// Every seeded page carries its own synthetic declaration and L2
// classification in frontmatter: the AI layer releases synthetic
// material only from a wholly synthetic vault (W-03), and L3 never
// goes to the cloud, so the demo case must say what it is on every
// page. Existing values in the source vault win — in particular an
// existing classification: L3 is never overwritten or shadowed by a
// second L2 stamp, CRLF line endings included (seed P2-3: splitting
// on '\n' alone left '---\r' unrecognised, so the real frontmatter
// became body text under a fresh synthetic L2 header).
function markSynthetic(text, name) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  // wave6: opener forms YAML reads as frontmatter but the line scan
  // does not (--- # comment, %YAML directive, double BOM, CR-only
  // line breaks) must refuse, not stamp a fresh header over real FM
  if (body.startsWith('\uFEFF') || body.startsWith('%') || /^---[ \t#]/.test(body) ||
      (body.includes('\r') && !body.includes('\n')))
    throw new Error(`${name}: ambiguous frontmatter opener — refusing to stamp synthetic over it`);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  if (/^---\s+$/.test(lines[0] ?? ''))
    throw new Error(`${name}: ambiguous frontmatter opener — refusing to stamp synthetic over it`);
  if (lines[0] !== '---')
    return `${bom}---${eol}synthetic: true${eol}classification: L2${eol}---${eol}${eol}${body}`;
  const end = lines.indexOf('---', 1);
  if (end === -1)
    throw new Error(`${name}: unclosed frontmatter — refusing to stamp synthetic over it`);
  const head = lines.slice(1, end);
  // key variants the app/seed parse differently (quoted, spaced,
  // capitalised, duplicated) could shadow an explicit L3 with our L2
  for (const key of ['synthetic', 'classification']) {
    // wave5: any line mentioning the key in a spelling the app YAML
    // parser would read as that key ('key':, !!str key:, ? key,
    // "key\x74":) but we cannot see as a bare key could shadow an
    // explicit L3/false under our appended stamp (duplicate keys,
    // last wins) — refuse unless it is the one bare spelling
    const unescaped = (l) =>
      l.replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\U([0-9a-fA-F]{8})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
    const hits = head.filter((l) => new RegExp(key, 'i').test(unescaped(l)));
    if (hits.length > 1 || hits.some((l) => !new RegExp(`^${key}:`).test(l)))
      throw new Error(`${name}: ambiguous ${key} key — refusing to stamp synthetic over it`);
  }
  // wave6: !!binary keys / explicit ? keys / anchors can encode the
  // stamp keys past the line scan; and a half-stamp declaring
  // synthetic:false or classification other than L2 is real material
  // declaring itself — refuse to publish it as synthetic demo data
  if (head.some((l) => /!!|\?\s|&\w|\*\w/.test(l)))
    throw new Error(`${name}: tagged/anchored frontmatter — refusing to stamp synthetic over it`);
  const syn = head.find((l) => /^synthetic:/.test(l));
  if (syn && !/^synthetic:\s*true\s*$/.test(syn))
    throw new Error(`${name}: declares non-synthetic — refusing to seed it as demo data`);
  const cls = head.find((l) => /^classification:/.test(l));
  if (cls && !/^classification:\s*L2\s*$/.test(cls))
    throw new Error(`${name}: classification is not L2 — refusing to seed it as demo data`);
  if (!head.some((l) => /^synthetic:/.test(l))) head.push('synthetic: true');
  if (!head.some((l) => /^classification:/.test(l))) head.push('classification: L2');
  return bom + ['---', ...head, ...lines.slice(end)].join(eol);
}

let listed;
try {
  listed = listVault(vaultDir);
} catch (error) {
  console.error(String(error?.message ?? error));
  console.error('seed-aldermere: output not written.');
  process.exit(1);
}
const unknown = listed.filter((name) => !allowed.has(name));
const missing = WHITELIST.filter((name) => !listed.includes(name));
if (unknown.length || missing.length) {
  for (const name of unknown) console.error(`seed-aldermere: not on the whitelist, refusing to seed: ${name}`);
  for (const name of missing) console.error(`seed-aldermere: whitelisted file missing from vault: ${name}`);
  console.error('seed-aldermere: output not written. Add demo files to WHITELIST deliberately, or remove them from the vault.');
  process.exit(1);
}
// contents are read only after the whitelist passes (wave5)
const found = Object.fromEntries(
  WHITELIST.map((name) => [name, readFileSync(path.join(vaultDir, name), 'utf8')]),
);

const files = Object.fromEntries(
  WHITELIST.map((name) => [name, name.endsWith('.md') ? markSynthetic(found[name], name) : found[name]]),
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
