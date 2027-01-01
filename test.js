'use strict';
/**
 * node test.js — the package's own test. Builds a small repo in a temp
 * directory, scans it, and checks the three things that can be wrong
 * independently of each other:
 *
 *   1. the scanner finds a pin where a pin is, in the files and at the lines
 *      it says, and does not find one where there is only prose;
 *   2. the verdict across several platforms holding the same id;
 *   3. the exit status, which must be 1 only for an id nothing still serves.
 *
 * Each check prints its own line, so a failure names the rule that broke.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');

const lib = require('./index.js');
const DATA = lib.data;
const CLI = path.join(__dirname, 'cli.js');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok    ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}

/** An id every record of which says gone, and one with a future date. */
function pickId(predicate) {
  for (const { id, recs } of everyId()) {
    if (predicate(id, recs)) return { id, recs };
  }
  return null;
}

/**
 * Every id with every record that holds it, grouped the way the library
 * groups them — case-insensitively, because the lookup index is. Grouping
 * case-sensitively here would split one id into two and ask the verdict about
 * half its records.
 */
function* everyId() {
  const byId = new Map();
  for (const m of DATA.models) {
    const k = m.model_id.toLowerCase();
    if (!byId.has(k)) byId.set(k, { id: m.model_id, recs: [] });
    byId.get(k).recs.push(m);
  }
  for (const v of byId.values()) yield v;
}

/**
 * An id a fixture can really pin: it carries a hyphen or a digit, and it has
 * no whitespace in it. Some of our records are filed under the provider's
 * display name — "Claude Sonnet 4.5" — and nobody writes that in code, so the
 * scanner does not look for it and a fixture built from one proves nothing.
 * (That is what made this file's --strict check fail on 19 December 2026: the
 * first mixed id in the data had become a display name with spaces.)
 */
const looksPinned = (id) => /[-0-9]/.test(id) && !/\s/.test(id);

const goneEverywhere = pickId((id, recs) =>
  recs.every((r) => r.state === 'gone') && looksPinned(id)
  && recs[0].shutdown_date_iso);
const stillServed = pickId((id, recs) =>
  recs.every((r) => r.state === 'on_notice' || r.state === 'dated'
    || r.state === 'live') && looksPinned(id));
const mixed = pickId((id, recs) =>
  recs.length > 1 && recs.some((r) => r.state === 'gone')
  && recs.some((r) => r.state !== 'gone') && looksPinned(id));

assert.ok(goneEverywhere, 'the data holds no id that is gone everywhere');
assert.ok(stillServed, 'the data holds no id that is still served');

// ---------------------------------------------------------------- fixture
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'model-pin-check-'));
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.mkdirSync(path.join(root, 'node_modules', 'someone-else'),
  { recursive: true });
fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });

fs.writeFileSync(path.join(root, 'src', 'app.py'),
  '# a pinned model two ways\n'
  + `MODEL = "${goneEverywhere.id}"\n`
  + `FALLBACK = "${stillServed.id}"\n`);

// Prose and a real pin for the same bare word, in one file. The prose line
// must not be reported and the pin line must be.
fs.writeFileSync(path.join(root, 'src', 'notes.py'),
  '# run the whisper command before you ship, then the tts command\n'
  + 'client.audio(model="whisper")\n');

// Namespaced and region-prefixed forms of the same id.
fs.writeFileSync(path.join(root, 'src', 'routes.ts'),
  `const a = "models/${goneEverywhere.id}";\n`
  + `const b = 'openai/${goneEverywhere.id}';\n`);

// Somebody else's dependency: never our pin.
fs.writeFileSync(
  path.join(root, 'node_modules', 'someone-else', 'index.js'),
  `module.exports = "${goneEverywhere.id}";\n`);

fs.writeFileSync(path.join(root, '.github', 'workflows', 'ci.yml'),
  `jobs:\n  t:\n    env:\n      MODEL: ${stillServed.id}\n`);

fs.writeFileSync(path.join(root, 'README.md'),
  `We used to call ${goneEverywhere.id} here.\n`);

const res = lib.scan([root], {});
const byId = new Map(res.findings.map((f) => [f.id, f]));

check('finds the pin in src/app.py at its line', () => {
  const f = byId.get(goneEverywhere.id);
  assert.ok(f, `${goneEverywhere.id} not found at all`);
  const hit = f.hits.find((h) => h.file.endsWith('app.py'));
  assert.ok(hit, 'no hit in src/app.py');
  assert.strictEqual(hit.line, 2);
});

check('finds the id behind a namespace (models/… and openai/…)', () => {
  const f = byId.get(goneEverywhere.id);
  const lines = f.hits.filter((h) => h.file.endsWith('routes.ts'))
    .map((h) => h.line).sort();
  assert.deepStrictEqual(lines, [1, 2]);
});

check('ignores node_modules', () => {
  const f = byId.get(goneEverywhere.id);
  assert.ok(!f.hits.some((h) => h.file.includes('node_modules')),
    'reported a pin inside node_modules');
});

check('ignores prose unless --include-docs', () => {
  const f = byId.get(goneEverywhere.id);
  assert.ok(!f.hits.some((h) => h.file.endsWith('README.md')),
    'reported a markdown mention as a pin');
  const withDocs = lib.scan([root], { includeDocs: true });
  const g = withDocs.findings.find((x) => x.id === goneEverywhere.id);
  assert.ok(g.hits.some((h) => h.file.endsWith('README.md')),
    '--include-docs did not pick the markdown mention up');
});

check('a bare-word id is a pin in code and not in a comment', () => {
  const f = byId.get('whisper');
  assert.ok(f, 'the model="whisper" pin was not reported at all');
  const lines = f.hits.filter((h) => h.file.endsWith('notes.py'))
    .map((h) => h.line);
  assert.deepStrictEqual(lines, [2],
    `expected the pin on line 2 only, got lines ${lines.join(',')} — the `
    + 'comment on line 1 says "whisper command", which is not a pin');
  assert.ok(!byId.has('tts'),
    '"tts command" in a comment was reported as a pin on the tts model');
});

check('reads a model id out of a GitHub Actions env value', () => {
  const f = byId.get(stillServed.id);
  assert.ok(f && f.hits.some((h) => h.file.endsWith('ci.yml')),
    'missed the unquoted yaml value');
});

/**
 * Every id in the data, pasted into a line as a pin, must come back.
 *
 * This is the check that was missing. The scanner's token pattern decides
 * which characters can be part of an id, and for two months it had no `@`,
 * so the ten Vertex AI ids we hold in that shape (`textembedding-gecko@003`,
 * `imagegeneration@006` — nine of them retired, with a replacement named)
 * were invisible: a repository calling them came back clean. Nothing was red,
 * because the only loop over the data filtered the ids through a copy of the
 * same character class first, so it agreed with the bug.
 *
 * So the exclusions here are by WHAT THE STRING IS, never by which characters
 * the scanner happens to accept: an id with a space or a bracket is a display
 * name as the provider prints it ("Claude Opus 4.5", "Meta Llama 3 (70B)"),
 * and nobody pins that in code. Anything else must be found.
 */
function isDisplayName(id) {
  return /[\s()]/.test(id);
}
check('every id in the data that could be pinned in code is found', () => {
  const missed = [];
  let tried = 0;
  let names = 0;
  for (const { id } of everyId()) {
    if (isDisplayName(id)) { names++; continue; }
    tried++;
    // Both shapes a pin really takes: a quoted literal and a bare value
    // after a key. A bare-word id is only a pin in those positions anyway.
    const quoted = lib.scanLine(`model = "${id}"`, {});
    const bare = lib.scanLine(`  model: ${id}`, {});
    const got = [...quoted, ...bare].map((h) => h.id.toLowerCase());
    if (!got.includes(id.toLowerCase())) missed.push(id);
  }
  assert.deepStrictEqual(missed, [],
    `${missed.length} of ${tried} id(s) cannot be found by the scanner at `
    + `all: ${missed.slice(0, 12).join(', ')} — a repository pinning one of `
    + 'these gets a clean report');
  console.log(`      (${tried} pinnable id(s) all found; ${names} display `
    + 'name(s) with a space or bracket excluded as unpinnable)');
});

check('a Vertex AI id keeps its @version, and an unknown @version falls back '
  + 'to the id', () => {
  const vertex = [...everyId()].map((e) => e.id)
    .filter((id) => id.includes('@'));
  assert.ok(vertex.length >= 10,
    `the data holds ${vertex.length} id(s) with an @ — this check exists for `
    + 'them and cannot run without one');
  for (const id of vertex) {
    const hits = lib.scanLine(`model = "${id}"`, {});
    assert.strictEqual(hits.length, 1, `${id}: expected one hit`);
    assert.strictEqual(hits[0].id, id,
      `${id} was reported as "${hits[0].id}" — the whole id must win over `
      + 'its own stem, or the report names a model the code does not call');
  }
  // The other direction: `ada@001` is not an id any provider publishes, and
  // it resolved to `ada` before the `@` went into the token class. It still
  // must, or adding the character would have cost hits to buy hits.
  assert.ok(lib.lookup('ada'), 'the data no longer holds "ada"');
  const fallback = lib.scanLine('model = "ada@001"', {});
  assert.strictEqual(fallback.length, 1,
    'an id with a version suffix the provider does not publish stopped '
    + 'resolving to the id itself');
  assert.strictEqual(fallback[0].id, 'ada');
  assert.strictEqual(fallback[0].matched, 'ada');
});

check('gone only when every platform holding the id says gone', () => {
  assert.strictEqual(lib.verdict(goneEverywhere.recs), 'gone');
  assert.ok(['on_notice', 'dated', 'live'].includes(
    lib.verdict(stillServed.recs)),
    'an id still served must not be reported as gone');
  const synthetic = [{ state: 'gone' }, { state: 'on_notice' }];
  assert.strictEqual(lib.verdict(synthetic), 'gone_somewhere',
    'an id retired on one platform and serving on another must not be '
    + 'reported as gone');
  if (mixed) {
    assert.strictEqual(lib.verdict(mixed.recs), 'gone_somewhere',
      `${mixed.id} is gone on some platforms and live on others`);
  }
});

// A redirect is the one word in the providers' vocabulary that reads like a
// shutdown without being one. Google: "the endpoint stays active and
// automatically routes API requests to `gemini-3.6-flash`". Databricks: "API
// calls to Gemini 3.6 Flash will be automatically redirected to Gemini 3.8
// Flash. The pricing for both models is identical." Such an id is still a pin
// to repair, so the verdict stays in the gone family and the exit stays 1 —
// a verdict of its own would read as "not gone" to every program already
// written against this one. What 0.11.6 fixed is the sentence: until then the
// report said a working call had stopped working.
check('a routed id is gone for pinning, and says the call still answers', () => {
  const routed = [{ state: 'redirected',
    replacement_model: 'gemini-3.8-flash' }];
  assert.strictEqual(lib.verdict(routed), 'gone',
    'a routed id must still answer "no" to "may I pin this"');
  const r = lib.routing(routed);
  assert.ok(r && r.callsStillSucceed, 'the call still gets an answer');
  assert.strictEqual(r.answeredInsteadBy, 'gemini-3.8-flash');
});

check('one platform that really switched it off withdraws the comfort', () => {
  const mixedOut = [
    { state: 'redirected', replacement_model: 'gemini-3.8-flash' },
    { state: 'gone', replacement_model: '' },
  ];
  assert.strictEqual(lib.routing(mixedOut), null,
    'a call on the platform that switched it off does fail, so the scan must '
    + 'not tell the reader their call still answers');
  assert.strictEqual(lib.verdict(mixedOut), 'gone');
  assert.strictEqual(lib.routing([{ state: 'live' }]), null,
    'nothing is out of service, so there is nothing to say about routing');
});

check('a routed id disagreed on names nothing rather than guessing', () => {
  const two = [
    { state: 'redirected', replacement_model: 'gemini-3.8-flash' },
    { state: 'redirected', replacement_model: 'gemini-4-carbon' },
  ];
  const r = lib.routing(two);
  assert.ok(r && r.callsStillSucceed);
  assert.strictEqual(r.answeredInsteadBy, null,
    'two platforms naming different targets must not be reported as one');
});

check('every routed record in the data names what it routes to', () => {
  const rs = DATA.models.filter((r) => r.state === 'redirected');
  assert.ok(rs.length, 'the data holds at least one routed record');
  for (const r of rs) {
    assert.ok((r.replacement_model || '').trim(),
      `${r.model_id} on ${r.provider} is called redirected and names no `
      + 'target — a redirect with nowhere to go is a shutdown in a kinder word');
  }
});

check('a routed pin is repaired like any other dead pin', () => {
  const both = [
    { state: 'redirected', replacement_model: 'gemini-3.8-flash',
      model_id: 'gemini-3.7-flash' },
    { state: 'redirected', replacement_model: 'gemini-3.8-flash',
      model_id: 'gemini-3.7-flash' },
  ];
  const d = lib.replacementFor(both, 'gemini-3.7-flash');
  assert.strictEqual(d.write, true, d.why);
  assert.strictEqual(d.to, 'gemini-3.8-flash');
});

// -------------------------------------------------------------- exit codes
function run(args, expected) {
  let status = 0;
  let out = '';
  try {
    out = execFileSync(process.execPath, [CLI].concat(args),
      { encoding: 'utf8' });
  } catch (e) {
    status = e.status;
    out = (e.stdout || '') + (e.stderr || '');
  }
  assert.strictEqual(status, expected,
    `${args.join(' ')} exited ${status}, expected ${expected}\n${out}`);
  return out;
}

check('exit 1 for an id nothing serves any more', () => {
  run(['--model', goneEverywhere.id], 1);
});

check('exit 0 for an id still being served, deprecated or not', () => {
  run(['--model', stillServed.id], 0);
});

check('exit 0 for an id we hold no record of, and it says so', () => {
  const out = run(['--model', 'no-such-model-9999'], 0);
  assert.ok(/no record/.test(out) && /not evidence/.test(out),
    'a miss must say absence is not evidence of support');
});

check('a scan containing a shut-down pin exits 1', () => {
  run([root], 1);
});

check('a scan of only served pins exits 0, and --strict changes that '
  + 'only for a partly-retired id', () => {
  const clean = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-clean-'));
  fs.writeFileSync(path.join(clean, 'a.py'), `M = "${stillServed.id}"\n`);
  run([clean], 0);
  if (mixed) {
    fs.writeFileSync(path.join(clean, 'b.py'), `N = "${mixed.id}"\n`);
    run([clean], 0);
    run(['--strict', clean], 1);
  }
});

check('--json carries the quote, the source and the record page', () => {
  const out = run(['--json', root], 1);
  const parsed = JSON.parse(out);
  const f = parsed.findings.find((x) => x.id === goneEverywhere.id);
  assert.ok(f, 'the finding is missing from --json');
  for (const r of f.records) {
    assert.ok(r.source_quote && r.source, 'a record with no quote or source');
    assert.ok(/^https:\/\/referencesource\.org\//.test(r.page),
      'a record with no page to check it on');
  }
});

// ====================================================================
// Where a pin lives: the places the scanner must open.
//
// Until 2026-11-16 the walker skipped every directory whose name began with a
// dot except `.github`, matched an extensionless file name case-sensitively
// against five exact names, and had no reader for a single-file component.
// Measured on the fixture below: 16 files state a shut-down id and the
// scanner as committed found 2. Each location here is somewhere a model id is
// really written, not somewhere one could be.
// ====================================================================

/** A repo that pins the same dead id in every place a pin is really written. */
function placesRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-places-'));
  const id = goneEverywhere.id;
  const write = (rel, body) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  };
  // dotted directories that hold a project's own config
  write('.devcontainer/devcontainer.json',
    `{"name":"dev","containerEnv":{"MODEL":"${id}"}}\n`);
  write('.streamlit/secrets.toml', `model = "${id}"\n`);
  write('.cursor/mcp.json', `{"env":{"MODEL":"${id}"}}\n`);
  write('.claude/settings.json', `{"model":"${id}"}\n`);
  write('.chainlit/config.toml', `model = "${id}"\n`);
  write('.gitlab/ci.yml', `variables:\n  MODEL: "${id}"\n`);
  // an extensionless or suffixed name the extension list cannot catch
  write('Dockerfile.prod', `ENV MODEL=${id}\n`);
  write('Jenkinsfile', `pipeline { environment { MODEL = "${id}" } }\n`);
  write('build.groovy', `def m = "${id}"\n`);
  // single-file components and config languages with no reader before
  write('src/App.vue', `const m = "${id}"\n`);
  write('src/App.svelte', `const m = "${id}"\n`);
  write('src/page.astro', `const m = "${id}"\n`);
  write('main.hcl', `variable "model" { default = "${id}" }\n`);
  write('tsconfig.jsonc', `{"model":"${id}"}\n`);
  // controls: the two kinds of place it always read
  write('app.py', `m = "${id}"\n`);
  write('.env', `MODEL=${id}\n`);
  // a control that must stay unread: somebody else's code, and a cache
  write('node_modules/other/index.js', `module.exports = "${id}";\n`);
  write('.yarn/cache/thing.js', `module.exports = "${id}";\n`);
  return dir;
}

/** Every file in a tree that states the id, by path relative to the root. */
function statesId(dir, id) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()
               && fs.readFileSync(full, 'utf8').includes(id)) {
        out.push(path.relative(dir, full));
      }
    }
  }
  return out.sort();
}

const PLACES_UNREAD = ['node_modules/other/index.js', '.yarn/cache/thing.js'];

check('every place a model id is really pinned is opened, and only those',
  () => {
    const dir = placesRepo();
    const id = goneEverywhere.id;
    const stated = statesId(dir, id);
    const wanted = stated.filter((p) => !PLACES_UNREAD.includes(p));
    assert.strictEqual(wanted.length, 16,
      'the fixture should state the id in 16 places worth reading, not '
      + wanted.length);
    const res = lib.scan([dir], {});
    const f = res.findings.find((x) => x.id === id);
    assert.ok(f, 'the dead pin was not found at all');
    const found = f.hits
      .map((h) => path.relative(dir, h.file))
      .sort();
    const missed = wanted.filter((p) => !found.includes(p));
    assert.deepStrictEqual(missed, [],
      `these places were never opened: ${missed.join(', ')}`);
    const wrong = found.filter((p) => PLACES_UNREAD.includes(p));
    assert.deepStrictEqual(wrong, [],
      `these must stay unread: ${wrong.join(', ')}`);
  });

check('a dotted directory that holds a cache or another VCS is not walked',
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-dotskip-'));
    const id = goneEverywhere.id;
    for (const d of ['.git', '.venv', '.svn', '.ruff_cache', '.pnpm-store',
      '.ipynb_checkpoints', '.terraform', '.direnv']) {
      fs.mkdirSync(path.join(dir, d), { recursive: true });
      fs.writeFileSync(path.join(dir, d, 'x.py'), `M = "${id}"\n`);
    }
    const res = lib.scan([dir], {});
    assert.strictEqual(res.findings.length, 0,
      'a cache directory was read as if it were the project');
  });

check('an extensionless config file is matched without regard to case', () => {
  const id = goneEverywhere.id;
  for (const name of ['dockerfile', 'DOCKERFILE', 'Makefile', 'makefile',
    'Procfile', 'jenkinsfile', 'Containerfile']) {
    // one directory per name: this machine's filesystem ignores case, so two
    // spellings in one directory would be one file.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-case-'));
    fs.writeFileSync(path.join(dir, name), `ENV MODEL=${id}\n`);
    const res = lib.scan([dir], {});
    assert.strictEqual(res.findings.length, 1,
      `${name} was never opened`);
  }
});

// ====================================================================
// --fix / --write: the repair.
//
// Every check here is about a way the repair could be wrong, because a wrong
// repair edits somebody's source file. The three the item was built around:
// a replacement is only written where every platform holding the dead id names
// the same one, never where several are named, and never where our own records
// say the named replacement has since been retired too.
// ====================================================================

function verdictOf(recs) { return lib.verdict(recs); }
function repOf(recs) { return (recs[0].replacement_model || '').trim(); }
/**
 * Some real model_ids in the data are display names with spaces ("Claude Opus
 * 4.5", as GitHub Copilot prints them). Those can never appear in a fixture
 * file as a pin, so the checks that write one to disk pick from the ids that
 * can. The shape is written out here rather than borrowed from the library,
 * so a library that loosened it would not loosen the test with it.
 */
function pinnable(id) {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id) && /[-0-9]/.test(id);
}

const HAS_FIX = ['replacementFor', 'plan', 'apply', 'spanRewritable']
  .every((n) => typeof lib[n] === 'function');
check('the library exposes the repair: replacementFor, plan, apply, '
  + 'spanRewritable', () => {
  for (const n of ['replacementFor', 'plan', 'apply', 'spanRewritable']) {
    assert.strictEqual(typeof lib[n], 'function', `lib.${n} is missing — this `
      + 'version of the package can report a dead pin but not repair one');
  }
});
if (!HAS_FIX) {
  console.log(`\n${failures} check(s) failed — the repair is not in this `
    + 'build, so none of the checks that constrain it could run');
  process.exitCode = 1;
  return;
}

/** A dead id with one agreed, writable, still-served replacement. */
const fixable = pickId((id, recs) => {
  if (!pinnable(id) || id.includes('/') || id.includes('.')) return false;
  const d = lib.replacementFor(recs, id);
  return d.write && d.replacementVerdict !== null;
});
/** A dead id whose record names several replacements. */
const severalNamed = pickId((id, recs) =>
  pinnable(id) && verdictOf(recs) === 'gone'
  && lib.replacementFor(recs, id).reason === 'several_named');
/** A dead id whose named replacement our records say is dead too. */
const deadReplacement = pickId((id, recs) =>
  pinnable(id)
  && lib.replacementFor(recs, id).reason === 'replacement_also_gone');
/** A dead id naming a display name rather than an id. */
const displayName = pickId((id, recs) =>
  verdictOf(recs) === 'gone'
  && lib.replacementFor(recs, id).reason === 'not_an_id');
/** A dead id no provider names a replacement for. */
const noReplacement = pickId((id, recs) =>
  lib.replacementFor(recs, id).reason === 'no_replacement');

// The real records must still contain each shape these rules are about,
// otherwise the checks below would be testing the rules against nothing. This
// is its own check rather than a bare assert so that a missing shape is a
// named failure and not a crash that stops the rest.
check('the records still hold a case of each shape the rules decide', () => {
  assert.ok(fixable, 'no dead id with one safe replacement');
  assert.ok(severalNamed, 'no dead id naming several replacements');
  assert.ok(deadReplacement, 'no dead id whose named replacement is dead too');
});
if (!fixable) {
  console.log(`\n${failures} check(s) failed — without a repairable id in the `
    + 'data the rewrite cannot be exercised');
  process.exitCode = 1;
  return;
}

check('a dead id with one agreed replacement is offered for rewriting', () => {
  const d = lib.replacementFor(fixable.recs, fixable.id);
  assert.strictEqual(d.write, true);
  assert.strictEqual(d.to, repOf(fixable.recs));
  assert.ok(lib.ID_SHAPE.test(d.to), `${d.to} is not an id-shaped string`);
});

check('declines when the record names several replacements', () => {
  // Synthetic first, so the rule is tested and not just today's data: the
  // exact shape the work item named.
  for (const named of [
    'gemini-3.8-flash or gemini-3.5-flash-lite or gemini-3.1-flash-lite',
    'gpt-image-2, gpt-image-1, or gpt-image-1-mini',
    'Cohere-rerank-v4.0-pro, Cohere-rerank-v4.0-fast',
    'gpt-5 or gpt-4.1*',
  ]) {
    const d = lib.replacementFor([{ state: 'gone',
      replacement_model: named }], 'some-dead-id-1');
    assert.strictEqual(d.write, false,
      `"${named}" names more than one model and must never be written`);
  }
  if (!severalNamed) return;
  const d = lib.replacementFor(severalNamed.recs, severalNamed.id);
  assert.strictEqual(d.write, false);
  assert.strictEqual(d.reason, 'several_named');
  assert.ok(/will not make/.test(d.why), 'the reason must be in words');
});

check('declines when the platforms name different replacements', () => {
  const syn = [
    { state: 'gone', replacement_model: 'gpt-5.6-sol' },
    { state: 'gone', replacement_model: 'gpt-5.6-terra' },
  ];
  const d = lib.replacementFor(syn, 'gpt-old');
  assert.strictEqual(d.write, false);
  assert.strictEqual(d.reason, 'platforms_disagree');
  assert.ok(d.named.length === 2, 'both named replacements must be reported');
  // one platform naming one and the other naming none is also a disagreement
  const half = [
    { state: 'gone', replacement_model: 'gpt-5.6-sol' },
    { state: 'gone', replacement_model: '' },
  ];
  assert.strictEqual(
    lib.replacementFor(half, 'gpt-old').reason,
    'only_some_platforms_name_one');
});

check('declines a replacement our own records say is also shut down', () => {
  // Synthetic: a provider naming, as the way forward, an id this same data
  // says is already dead. Writing it would swap one dead pin for another.
  const syn = lib.replacementFor([{ state: 'gone',
    replacement_model: goneEverywhere.id }], 'some-dead-id-2');
  assert.strictEqual(syn.write, false,
    `${goneEverywhere.id} is gone in our own records and must not be `
    + 'written into anybody\'s source');
  assert.strictEqual(syn.reason, 'replacement_also_gone');
  assert.ok(/dead pin for another/.test(syn.why));
  if (!deadReplacement) return;
  const d = lib.replacementFor(deadReplacement.recs, deadReplacement.id);
  assert.strictEqual(d.write, false);
  assert.strictEqual(d.reason, 'replacement_also_gone');
  const to = repOf(deadReplacement.recs);
  const target = lib.lookup(to);
  assert.ok(target && ['gone', 'gone_somewhere'].includes(target.verdict),
    `${to} should be gone in our records for this check to mean anything`);
});

check('declines a display name or a bare product word', () => {
  if (displayName) {
    const d = lib.replacementFor(displayName.recs, displayName.id);
    assert.strictEqual(d.reason, 'not_an_id');
  }
  assert.strictEqual(
    lib.replacementFor([{ state: 'gone',
      replacement_model: 'Claude Opus 5' }], 'claude-old').write, false,
    '"Claude Opus 5" is a name, not a string you can pin');
  assert.strictEqual(
    lib.replacementFor([{ state: 'gone',
      replacement_model: 'SambaStack' }], 'allam-7b').reason, 'not_an_id',
    'a single bare word we hold no record for is a product, not an id');
});

check('declines an id that is only gone on some platforms', () => {
  const syn = [{ state: 'gone', replacement_model: 'gpt-5.6-sol' },
    { state: 'on_notice', replacement_model: 'gpt-5.6-sol' }];
  const d = lib.replacementFor(syn, 'gpt-4o');
  assert.strictEqual(d.write, false);
  assert.strictEqual(d.reason, 'not_gone');
  assert.ok(/still works/.test(d.why));
});

check('declines when no provider names a replacement', () => {
  if (!noReplacement) return;        // would be odd, but not a failure
  assert.strictEqual(
    lib.replacementFor(noReplacement.recs, noReplacement.id).reason,
    'no_replacement');
});

// ------------------------------------------------------- the rewrite itself
function fixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-fix-'));
  fs.writeFileSync(path.join(dir, 'llm.py'),
    `MODEL = "${fixable.id}"  # pinned\n`
    + `BOTH = ["${fixable.id}", "${fixable.id}"]\n`);
  fs.writeFileSync(path.join(dir, 'crlf.js'),
    `const m = "${fixable.id}";\r\nconst n = 1;`);   // CRLF, no final newline
  fs.writeFileSync(path.join(dir, 'ns.ts'),
    `const a = "models/${fixable.id}";\n`);
  fs.writeFileSync(path.join(dir, 'HISTORY.md'),
    `We used to call ${fixable.id} here.\n`);
  return dir;
}

check('--fix changes nothing on disk', () => {
  const dir = fixtureRepo();
  const before = fs.readFileSync(path.join(dir, 'llm.py'), 'utf8');
  const out = run(['--fix', dir], 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'llm.py'), 'utf8'),
    before, '--fix wrote to a file; its whole point is that it does not');
  assert.ok(out.includes(fixable.id) && out.includes(repOf(fixable.recs)),
    'the dry run must name the id and what it would become');
  assert.ok(/Nothing has been changed/.test(out),
    'the dry run must say it changed nothing');
});

check('--write rewrites the dead pin to the named replacement, and only '
  + 'that', () => {
  const dir = fixtureRepo();
  const to = repOf(fixable.recs);
  run(['--write', dir], 0);
  const py = fs.readFileSync(path.join(dir, 'llm.py'), 'utf8');
  assert.strictEqual(py, `MODEL = "${to}"  # pinned\n`
    + `BOTH = ["${to}", "${to}"]\n`,
    'the rewrite must replace every pin on a line and nothing else');
  assert.ok(!py.includes(fixable.id), 'the dead id is still in the file');
});

check('--write keeps CRLF and a missing final newline', () => {
  const dir = fixtureRepo();
  const to = repOf(fixable.recs);
  run(['--write', dir], 0);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'crlf.js'), 'utf8'),
    `const m = "${to}";\r\nconst n = 1;`,
    'the rewrite changed the line endings or added a newline');
});

check('--write swaps the id behind a namespace and leaves the namespace',
  () => {
    const dir = fixtureRepo();
    const to = repOf(fixable.recs);
    run(['--write', dir], 0);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'ns.ts'), 'utf8'),
      `const a = "models/${to}";\n`);
  });

check('--write never rewrites prose, even with --include-docs', () => {
  const dir = fixtureRepo();
  const before = fs.readFileSync(path.join(dir, 'HISTORY.md'), 'utf8');
  run(['--write', '--include-docs', dir], 0);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'HISTORY.md'), 'utf8'),
    before, 'rewrote a markdown sentence about the past into a false one');
});

check('a region-prefixed id is not part-rewritten', () => {
  const d = lib.spanRewritable({ matched: 'anthropic.claude-x',
    token: 'us.anthropic.claude-x', tokenStart: 0, column: 4 });
  assert.strictEqual(d.ok, false);
  assert.strictEqual(d.reason, 'prefixed_token');
  const ns = lib.spanRewritable({ matched: 'gemini-x',
    token: 'models/gemini-x', tokenStart: 0, column: 8 });
  assert.strictEqual(ns.ok, true, 'a namespace path must stay rewritable');
});

check('--write exits 1 while a dead pin it declined is still in the code',
  () => {
    const left = severalNamed || deadReplacement;
    if (!left) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-left-'));
    fs.writeFileSync(path.join(dir, 'a.py'),
      `A = "${fixable.id}"\nB = "${left.id}"\n`);
    const out = run(['--write', dir], 1);
    const body = fs.readFileSync(path.join(dir, 'a.py'), 'utf8');
    assert.ok(body.includes(repOf(fixable.recs)),
      'the repairable pin was not repaired');
    assert.ok(body.includes(left.id),
      'the pin with no decidable replacement was rewritten anyway');
    assert.ok(/NOT repaired/.test(out),
      'the one left behind must be named as left behind');
    // and a second run, now that only the undecidable one is left, still 1
    run(['--write', dir], 1);
  });

check('--write is idempotent: a second run has nothing to do and exits 0',
  () => {
    const dir = fixtureRepo();
    run(['--write', dir], 0);
    const after = fs.readFileSync(path.join(dir, 'llm.py'), 'utf8');
    run(['--write', dir], 0);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'llm.py'), 'utf8'),
      after, 'the second run changed the file again');
  });

check('--fix with --model is refused rather than half-understood', () => {
  run(['--fix', '--model', fixable.id], 2);
});

check('--json --fix carries the plan, the reasons and the pages', () => {
  const left = deadReplacement || severalNamed;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-json-'));
  fs.writeFileSync(path.join(dir, 'a.py'),
    `A = "${fixable.id}"\n` + (left ? `B = "${left.id}"\n` : ''));
  const parsed = JSON.parse(run(['--json', '--fix', dir], 1));
  assert.strictEqual(parsed.fix.applied, false);
  const r = parsed.fix.repairs.find((x) => x.id === fixable.id);
  assert.ok(r && r.to === repOf(fixable.recs), 'the repair is missing');
  assert.ok(r.places.length === 1 && r.places[0].line === 1);
  if (left) {
    const d = parsed.fix.declined.find((x) => x.id === left.id);
    assert.ok(d, 'the declined pin is missing from --json');
    assert.ok(d.reason && d.why.length > 20,
      'a program gets the reason code, a person gets the words');
  }
  const f = parsed.findings.find((x) => x.id === fixable.id);
  assert.ok(f.records.every((x) => x.source && x.source_quote),
    'a repair must still carry the page and sentence it rests on');
});

check('nothing is offered for rewriting that the report calls still served',
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-live-'));
    fs.writeFileSync(path.join(dir, 'a.py'), `M = "${stillServed.id}"\n`);
    const before = fs.readFileSync(path.join(dir, 'a.py'), 'utf8');
    const out = run(['--write', dir], 0);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'a.py'), 'utf8'),
      before, 'rewrote a pin that still works');
    assert.ok(/Nothing to repair/.test(out));
  });

check('every repair the data allows names a replacement we do not call dead',
  () => {
    let offered = 0;
    for (const { id, recs } of everyId()) {
      const d = lib.replacementFor(recs, id);
      if (!d.write) continue;
      offered++;
      const t = lib.lookup(d.to);
      assert.ok(!t || !['gone', 'gone_somewhere'].includes(t.verdict),
        `${id} would be rewritten to ${d.to}, which our records call `
        + `${t && t.verdict}`);
      assert.ok(!/\s/.test(d.to), `${id} -> "${d.to}" is not one token`);
      assert.notStrictEqual(d.to.toLowerCase(), id.toLowerCase());
    }
    assert.ok(offered > 100,
      `only ${offered} ids have a safe replacement; the rules have gone `
      + 'too tight to be worth shipping');
    console.log(`      (${offered} of the data's ids can be repaired this `
      + 'way)');
  });

// ------------------------------------------------- the deadline window
// These derive their fixture from the data rather than naming an id, because
// a shutdown date passes: an id that is 9 days away today is `gone` in a
// fortnight, and a test that hardcoded it would start failing for a reason
// that is not a defect.

check('soonest() takes the nearest date still ahead and ignores dead platforms',
  () => {
    const recs = [
      { state: 'gone', shutdown_date_iso: '2026-01-01', provider: 'A' },
      { state: 'dated', shutdown_date_iso: '2027-06-01', provider: 'B' },
      { state: 'dated', shutdown_date_iso: '2026-12-20', provider: 'C' },
      { state: 'live', provider: 'D' },
    ];
    const s = lib.soonest(recs, '2026-12-06');
    assert.strictEqual(s.shutdown, '2026-12-20');
    assert.strictEqual(s.days_left, 14);
    assert.strictEqual(s.provider, 'C');
  });

check('on a tie soonest() names the model\'s own maker, wherever its record sits',
  () => {
    const azure = { state: 'dated', model_id: 'gpt-4o', shutdown_date_iso: '2027-01-14',
      provider: 'Microsoft Azure / Foundry', platform_scope: 'Azure / Microsoft Foundry' };
    const openai = { state: 'dated', model_id: 'gpt-4o', shutdown_date_iso: '2027-01-14',
      provider: 'OpenAI', platform_scope: '' };
    for (const recs of [[azure, openai], [openai, azure]]) {
      assert.strictEqual(lib.soonest(recs, '2026-12-08').provider, 'OpenAI');
    }
    // A tie is the only thing it breaks: an earlier date elsewhere still wins.
    const sooner = Object.assign({}, azure, { shutdown_date_iso: '2027-01-10' });
    assert.strictEqual(lib.soonest([openai, sooner], '2026-12-08').provider,
      'Microsoft Azure / Foundry');
    // An id whose maker we do not know keeps the first record.
    const a = { state: 'dated', model_id: 'some-model', shutdown_date_iso: '2027-01-14', provider: 'A' };
    const b = Object.assign({}, a, { provider: 'B' });
    assert.strictEqual(lib.soonest([a, b], '2026-12-08').provider, 'A');
    // And the shipped data: gpt-4o's line names OpenAI.
    const hit = lib.lookup('gpt-4o');
    const s = lib.soonest(hit.records || hit, lib.todayIso());
    if (s && s.shutdown === '2027-01-14') assert.strictEqual(s.provider, 'OpenAI');
  });

check('soonest() is null when no record carries a fixed future date', () => {
  assert.strictEqual(lib.soonest(
    [{ state: 'live', provider: 'A' },
      { state: 'gone', shutdown_date_iso: '2020-01-01', provider: 'B' }],
    '2026-12-06'), null);
});

check('a date that reads two ways warns on the EARLIER of them', () => {
  // The opposite of the rule for calling a model dead, and deliberately so:
  // a warning that arrives after the shutdown has failed at its one job.
  assert.strictEqual(lib.earliestIso(
    { shutdown_date_iso: '2027-01-05',
      shutdown_date_iso_latest: '2027-05-01' }), '2027-01-05');
  const s = lib.soonest([{ state: 'dated', provider: 'A',
    shutdown_date_ambiguous: true,
    shutdown_date_iso: '2027-01-05',
    shutdown_date_iso_latest: '2027-05-01' }], '2026-12-06');
  assert.strictEqual(s.shutdown, '2027-01-05');
  assert.strictEqual(s.ambiguous, true);
});

/** An id with a future shutdown date on some platform, and the days left. */
const dueSoon = (() => {
  const today = lib.todayIso();
  let best = null;
  for (const { id, recs } of everyId()) {
    if (!/[-0-9]/.test(id)) continue;          // a bare word is not a pin
    if (recs.every((r) => r.state === 'gone')) continue;
    const s = lib.soonest(recs, today);
    // An id due today cannot be tested "one day short of its deadline": on
    // 8 Dec 2026 `gpt-chat-latest` was due that day and two checks below
    // failed for that reason alone.
    if (!s || s.days_left < 1) continue;
    if (!best || s.days_left < best.days) best = { id, days: s.days_left };
  }
  return best;
})();

check('a pin with a shutdown date ahead of it exits 0 with no window', () => {
  assert.ok(dueSoon, 'the data holds no id with a future shutdown date');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-within-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
  // This is the hole --within exists to fill: without a window, a model that
  // stops answering next week is a green build.
  run([dir, '--quiet'], 0);
  console.log(`      (${dueSoon.id} is ${dueSoon.days} day(s) from shutdown `
    + 'and exits 0 unasked)');
});

check('--within covering that deadline exits 1 and names the id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-within1-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
  const out = run([dir, '--within', String(dueSoon.days), '--quiet'], 1);
  assert.ok(out.includes(dueSoon.id), `output does not name ${dueSoon.id}`);
  assert.ok(/stops answering/.test(out),
    'output does not say when it stops answering');
});

check('--within short of the deadline exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-within0-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
  // One day short of the nearest deadline in the whole dataset, so nothing
  // anywhere can be due.
  run([dir, '--within', String(Math.max(0, dueSoon.days - 1)), '--quiet'], 0);
});

check('--within with no number, or a word, is refused and not read as "none"',
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-withinbad-'));
    fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
    // `--within $DAYS` with DAYS unset must not pass silently for ever.
    run([dir, '--within'], 2);
    run([dir, '--within', 'banana'], 2);
    run([dir, '--within', '-5'], 2);
    run([dir, '--within', '3.5'], 2);
  });

check('--json carries the window, the count and a checkable page per due id',
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-withinjson-'));
    fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
    const out = run([dir, '--within', String(dueSoon.days), '--json'], 1);
    const j = JSON.parse(out);
    assert.strictEqual(j.within, dueSoon.days);
    assert.ok(j.counts.due_within >= 1, 'due_within is not counted');
    const row = j.due.find((d) => d.id === dueSoon.id);
    assert.ok(row, `${dueSoon.id} is missing from due[]`);
    assert.strictEqual(row.days_left, dueSoon.days);
    assert.ok(row.where, 'a due row does not say which platform');
    assert.ok(/^https:\/\//.test(row.the_provider_page),
      'a due row carries no provider page, so the answer cannot be checked');
    assert.ok(row.places.length >= 1, 'a due row names no place in the code');
  });

check('no window means no due list and no window fields at all', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-withinnone-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `M = "${dueSoon.id}"\n`);
  const j = JSON.parse(run([dir, '--json'], 0));
  assert.strictEqual(j.within, undefined);
  assert.strictEqual(j.due, undefined);
  assert.strictEqual(j.counts.due_within, undefined);
});

check('an id gone everywhere is not also reported as due', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-withingone-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `M = "${goneEverywhere.id}"\n`);
  // It exits 1 either way; the point is that it is counted once, as dead,
  // not a second time as a deadline that has not arrived.
  const j = JSON.parse(run([dir, '--within', '3650', '--json'], 1));
  assert.ok(!j.due.some((d) => d.id === goneEverywhere.id),
    `${goneEverywhere.id} is gone everywhere and must not be listed as due`);
});

check('--model honours the window too', () => {
  run(['--model', dueSoon.id, '--within', String(dueSoon.days)], 1);
  run(['--model', dueSoon.id,
    '--within', String(Math.max(0, dueSoon.days - 1))], 0);
});

check('a dated finding sorts ahead of a live one and nearest deadline first',
  () => {
    // `order` had no `dated` key, so every comparison touching a dated
    // finding returned NaN and the sort fell through to the id compare.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-withinsort-'));
    const live = pickId((id, recs) =>
      recs.every((r) => r.state === 'live') && /[-0-9]/.test(id));
    if (!live) { console.log('      (no all-live id in the data to sort)');
      return; }
    fs.writeFileSync(path.join(dir, 'app.py'),
      `A = "${live.id}"\nB = "${dueSoon.id}"\n`);
    const j = JSON.parse(run([dir, '--json'], 0));
    const names = j.findings.map((f) => f.id);
    assert.ok(names.indexOf(dueSoon.id) < names.indexOf(live.id),
      `${dueSoon.id} has a deadline and must sort ahead of ${live.id}, `
      + `got ${names.join(', ')}`);
  });

// ------------------------------------------------------- the watch address
// A scan is true on the day it runs and the dates move afterwards. The last
// thing it prints is one address on the site that holds the ids it found, so
// the reader is told about the next change without running anything again.
const liveMod = require('./live.js');

check('a scan ends with one watch address naming every id it found that still'
  + ' answers somewhere', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-watch-'));
  fs.writeFileSync(path.join(dir, 'app.py'),
    `A = "${stillServed.id}"\nB = "${goneEverywhere.id}"\n`);
  const text = run([dir], 1);
  const line = text.split('\n').find((l) => l.includes('/models/watch/?ids='));
  assert.ok(line, 'no watch address in the default output');
  const ids = decodeURIComponent(line.split('?ids=')[1].trim()).split(',');
  assert.deepStrictEqual(ids, [stillServed.id],
    `the address should hold the one id still served, got ${ids.join(', ')}`);
  const j = JSON.parse(run([dir, '--json'], 1));
  assert.strictEqual(j.watch_these.page, line.slice(line.indexOf('https://')));
  assert.strictEqual(j.watch_these.ids, 1);
  assert.ok(j.watch_these.json.includes('/models/watch.json?ids='));
  assert.ok(j.watch_these.feed.includes('/models/watch.xml?ids='));
});

check('--quiet prints no watch address, and a scan that found only dead ids'
  + ' has none to give', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-watch-q-'));
  fs.writeFileSync(path.join(dir, 'app.py'), `A = "${stillServed.id}"\n`);
  assert.ok(!run([dir, '--quiet'], 0).includes('/models/watch/'));
  const dead = fs.mkdtempSync(path.join(os.tmpdir(), 'mpc-watch-d-'));
  fs.writeFileSync(path.join(dead, 'app.py'), `A = "${goneEverywhere.id}"\n`);
  assert.ok(!run([dead], 1).includes('/models/watch/'));
  assert.strictEqual(JSON.parse(run([dead, '--json'], 1)).watch_these,
    undefined);
});

check('the watch address encodes ids that hold a slash or a colon, drops'
  + ' repeats and stops at the site\'s limit', () => {
  const w = liveMod.watchUrls(['openai/gpt-oss-120b',
    'anthropic.claude-opus-4-5-20251101-v1:0', 'openai/gpt-oss-120b']);
  assert.strictEqual(w.ids, 2);
  assert.ok(w.page.endsWith('?ids=openai%2Fgpt-oss-120b,'
    + 'anthropic.claude-opus-4-5-20251101-v1%3A0'), w.page);
  const many = [];
  for (let i = 0; i < liveMod.WATCH_MAX + 5; i++) many.push(`model-${i}`);
  const cut = liveMod.watchUrls(many);
  assert.strictEqual(cut.ids, liveMod.WATCH_MAX);
  assert.strictEqual(cut.of, liveMod.WATCH_MAX + 5);
  assert.strictEqual(liveMod.watchUrls([]), null);
});

// ===================================================================
// Ids handed in as data, not found in a file. A pinned model list often
// lives in a database, a sheet or a workflow variable, and before 0.12.0
// piping one in scanned the current directory instead and exited 0 — a
// confident answer about something the caller had not asked about.

function runIn(args, expected, input) {
  let status = 0;
  let out = '';
  try {
    out = execFileSync(process.execPath, [CLI].concat(args),
      { encoding: 'utf8', input: input == null ? '' : input });
  } catch (e) {
    status = e.status;
    out = (e.stdout || '') + (e.stderr || '');
  }
  assert.strictEqual(status, expected,
    `${args.join(' ')} exited ${status}, expected ${expected}\n${out}`);
  return out;
}

check('a price table on stdin is read by its keys, and its numbers are not'
  + ' mistaken for ids', () => {
  const table = JSON.stringify({ [goneEverywhere.id]: { in: 2.5, out: 10 } });
  const d = JSON.parse(runIn(['--stdin', '--json'], 1, table));
  assert.strictEqual(d.ids_given, 1);
  assert.strictEqual(d.counts.gone, 1);
  assert.strictEqual(d.counts.total, 1);
  assert.strictEqual(d.findings[0].id, goneEverywhere.id);
  // No file was opened, and the output says so rather than implying a scan.
  assert.ok(/no files read/.test(d.checked), d.checked);
  assert.strictEqual(d.files_scanned, undefined);
});

check('every list shape gives the same answer: lines, commas, a JSON array,'
  + ' and a JSON array of rows', () => {
  const id = goneEverywhere.id;
  const shapes = [
    `${id}\n`,
    `${id}, ${id}`,
    JSON.stringify([id]),
    JSON.stringify([{ model_id: id, in: 1.25 }]),
  ];
  for (const s of shapes) {
    const d = JSON.parse(runIn(['--stdin', '--json'], 1, s));
    // The repeat in the comma shape collapses: one id asked about once.
    assert.strictEqual(d.ids_given, 1, s);
    assert.strictEqual(d.findings.length, 1, s);
    assert.strictEqual(d.findings[0].id, id, s);
  }
});

check('an id we hold no record for is listed back, never dropped, and is not'
  + ' called supported', () => {
  const made = 'totally-made-up-model-x';
  const d = JSON.parse(runIn(['--ids', `${goneEverywhere.id},${made}`,
    '--json'], 1));
  assert.strictEqual(d.ids_given, 2);
  assert.strictEqual(d.counts.no_record, 1);
  assert.deepStrictEqual(d.no_record_for, [made]);
  assert.ok(/NOT "still \w+ supported"|NOT "still supported"/
    .test(d.no_record_note), d.no_record_note);
  // Unknown ids alone must not fail a build: not knowing is not a verdict.
  const only = JSON.parse(runIn(['--ids', made, '--json'], 0));
  assert.strictEqual(only.counts.no_record, 1);
  assert.strictEqual(only.counts.total, 0);
});

check('a list refuses the three ways it could answer about the wrong thing',
  () => {
  // A path as well as a list: which one was the question?
  assert.ok(/cannot be combined with a path/
    .test(runIn(['--ids', goneEverywhere.id, 'src'], 2)));
  // --fix rewrites files, and a list has none.
  assert.ok(/no file to rewrite/.test(runIn(['--stdin', '--fix'], 2, '')));
  // Empty stdin must not quietly become "nothing is wrong".
  assert.ok(/no model id arrived on stdin/.test(runIn(['--stdin'], 2, '')));
  // --model and --ids are two different questions.
  assert.ok(/pass the one id in the list/.test(
    runIn(['--stdin', '--model', goneEverywhere.id], 2, goneEverywhere.id)));
});

console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}`
  + ` — ${DATA.models.length} records, built ${DATA.built}`);
process.exitCode = failures ? 1 : 0;
