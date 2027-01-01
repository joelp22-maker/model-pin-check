'use strict';
/**
 * model-pin-check — find the AI model ids your repo hardcodes and say, for
 * each one, whether the provider has already shut it down, with the
 * provider's own quoted passage as the evidence.
 *
 * The library half. `cli.js` is the command.
 *
 * Two rules do most of the work here, and both exist because getting them
 * wrong would make the tool lie:
 *
 * 1. **A model id is not unique.** 108 of the 1,137 records we hold share an
 *    id with another record, because the same id is served by several
 *    platforms on different dates: `gpt-4o` is one date on Azure and another
 *    on OpenAI's own API. So a found id resolves to a *set* of records, and
 *    "gone" is only reported when every record for that id says gone. Gone on
 *    some platforms and not others is reported as exactly that.
 * 2. **A bare word is not a pin.** Thirteen real ids are single words with no
 *    digit and no hyphen — `command`, `whisper`, `tts`, `ada`, `davinci`,
 *    `summarize`. Matching those on a token boundary would flag every `git
 *    command` in a comment. They are only reported when the whole string
 *    literal is the id, or the line reads like `model = "command"`.
 *
 * The repair half (`plan`, `apply`, `replacementFor`) is further down, and has
 * its own rules, for the same reason: a rewrite that is wrong edits your code.
 */

const fs = require('fs');
const path = require('path');

const DATA = require('./data.json');

/**
 * Directories never worth walking: not your code, or build output.
 * Every dotted directory that is NOT in here is now walked, because a model
 * id is routinely pinned in `.devcontainer/`, `.streamlit/`, `.cursor/`,
 * `.claude/`, `.chainlit/` and `.gitlab/`. So this list has to name the
 * dotted directories that hold a cache, a build or somebody else's code.
 */
const SKIP_DIRS = new Set([
  // GENERATED from ops/packages/skip-dirs.json by ops/packages/sync_skip_dirs.py.
  // Do not edit here: add the directory to that file and run the program,
  // or ops/package-skip-dirs-selftest.py fails on the copy you missed.
  // not your code
  'node_modules', 'vendor', 'bower_components', 'site-packages', '.git',
  '.svn', '.hg',
  // build and test output
  'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt',
  '.svelte-kit', '.angular', '.dart_tool', '.serverless', '.vercel',
  '.netlify',
  // virtualenvs and installed toolchains
  '.venv', 'venv', 'env', '.direnv', '.conda', '.pyenv', '.nvm',
  '.rustup', '.stack-work',
  // package manager and tool caches
  '__pycache__', '.cache', '.tox', '.nox', '.eggs', '.mypy_cache',
  '.pytest_cache', '.ruff_cache', '.ipynb_checkpoints', '.yarn',
  '.pnpm-store', '.pnpm', '.npm', '.bundle', '.gem', '.cpanm', '.m2',
  '.nuget', '.gradle', '.cargo', '.pub-cache', '.turbo', '.parcel-cache',
  '.sass-cache', '.terraform', '.terragrunt-cache', '.dvc',
  // editor and shell state
  '.idea', '.history', '.local',
]);

/** Where a hardcoded model id actually lives. */
const CODE_EXT = new Set([
  '.py', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.go', '.rb', '.java',
  '.kt', '.kts', '.rs', '.php', '.cs', '.swift', '.scala', '.sh', '.bash',
  '.zsh', '.pl', '.lua', '.r', '.dart', '.ex', '.exs', '.clj', '.c', '.cc',
  '.cpp', '.h', '.hpp', '.ipynb',
  '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties',
  '.env', '.tf', '.tfvars', '.gradle', '.xml', '.plist',
  // single-file components: an app's model id is hardcoded in the component
  '.vue', '.svelte', '.astro',
  // config and build languages that were missing a reader
  '.hcl', '.jsonc', '.json5', '.groovy',
]);
/**
 * Extensionless files that are still config or code, matched without regard
 * to case because a repository may hold `dockerfile` or `makefile`.
 */
const NAMED_LOWER = new Set([
  'dockerfile', 'makefile', '.env', 'procfile', 'containerfile',
  'jenkinsfile', 'justfile', 'rakefile', 'vagrantfile', 'brewfile',
]);
/**
 * A file whose name begins with one of these and then a suffix:
 * `Dockerfile.prod`, `Containerfile.dev`, `Jenkinsfile.release`. Its
 * extension is `.prod`, so the extension list can never catch it.
 */
const NAMED_PREFIX = ['dockerfile.', 'containerfile.', 'jenkinsfile.',
  'makefile.'];

/** Is this file worth opening, by its name alone? */
function namedFile(name) {
  const low = name.toLowerCase();
  if (NAMED_LOWER.has(low)) return true;
  if (low.startsWith('.env')) return true;
  return NAMED_PREFIX.some((p) => low.startsWith(p));
}
/** Added by --include-docs: prose mentions a model id without pinning it. */
const DOC_EXT = new Set(['.md', '.mdx', '.markdown', '.rst', '.txt', '.adoc']);

const MAX_BYTES = 1024 * 1024;

/** An id that needs the strict context test: one word, no digit, no dash. */
function isBareWord(id) {
  return !/[0-9]/.test(id) && !/[-._/:]/.test(id) && !/\s/.test(id);
}

/**
 * model_id -> records, keyed lowercase because providers vary the case.
 *
 * A record also answers under every other id its provider's own row names
 * (`also_ids`): OpenAI's row reads `gpt-5`, `gpt-5-2025-08-07` and we file it
 * under the dated id, so without this a file pinning `gpt-5` passed five days
 * before OpenAI switches it off.
 */
function buildIndex(models) {
  const byId = new Map();
  const add = (k, m) => {
    if (!byId.has(k)) byId.set(k, []);
    if (!byId.get(k).includes(m)) byId.get(k).push(m);
  };
  for (const m of models) add(m.model_id.toLowerCase(), m);
  for (const m of models) {
    for (const id of m.also_ids || []) add(String(id).toLowerCase(), m);
  }
  return byId;
}

const INDEX = buildIndex(DATA.models);

/**
 * The ways one token in a file might be carrying a model id.
 * `us.anthropic.claude-3-5-sonnet-20240620-v1:0` is a cross-region Bedrock
 * alias of a Bedrock id; `models/gemini-2.5-flash` and `openai/gpt-4o` are the
 * same id behind a namespace. Bedrock's own ids contain dots and a `:0` tail,
 * so the whole token is always tried first and never stripped away.
 *
 * Vertex AI writes its own version into the id with an `@`:
 * `textembedding-gecko@003`, `imagegeneration@006`. Those are whole ids we
 * hold, so they are tried whole, and only if nothing matches is the `@003`
 * tail dropped — because `ada@001` on somebody's line is a pin of `ada` with
 * a version the provider does not publish, and `ada` is an id we hold. Whole
 * forms first, truncated forms last, so a real Vertex id is never reported as
 * its own stem.
 */
function candidates(token) {
  const out = [token];
  if (token.includes('/')) {
    const parts = token.split('/');
    out.push(parts[parts.length - 1]);
    for (const p of parts) if (p) out.push(p);
  }
  const region = token.match(/^(?:us|eu|apac|us-gov)\.(.+)$/);
  if (region) out.push(region[1]);
  for (const cand of [...out]) {
    const at = cand.lastIndexOf('@');
    if (at > 0) out.push(cand.slice(0, at));
  }
  return out;
}

/** Is this match in a position where a pin lives, rather than in prose? */
function looksPinned(line, id, start) {
  const before = line.slice(0, start);
  const after = line.slice(start + id.length);
  const quoted = /['"`]$/.test(before) && /^['"`]/.test(after);
  if (quoted) return true;                       // the whole literal is the id
  // model: command / model = command / "model": command (yaml, env, flags)
  if (/(model|model_id|model_name|modelid|deployment|engine)\s*[:=]\s*$/i
      .test(before.replace(/['"`]\s*$/, ''))) return true;
  if (/--model(?:-id|-name)?[= ]$/i.test(before)) return true;
  return false;
}

/** One line of one file: every model id it carries, with its position. */
function scanLine(line, opts) {
  const hits = [];
  // `@` is in the class because Vertex AI puts the version inside the id
  // (`textembedding-gecko@003`). Without it the token stopped at the `@` and
  // all ten ids we hold in that shape were invisible to this scanner.
  const tokenRe = /[A-Za-z0-9][A-Za-z0-9._:/@-]{1,90}/g;
  let m;
  while ((m = tokenRe.exec(line)) !== null) {
    const token = m[0];
    for (const cand of candidates(token)) {
      const recs = INDEX.get(cand.toLowerCase());
      if (!recs) continue;
      const at = line.toLowerCase().indexOf(cand.toLowerCase(), m.index);
      if (isBareWord(recs[0].model_id) && !looksPinned(line, cand, at)) {
        continue;
      }
      hits.push({ matched: cand, id: recs[0].model_id, records: recs,
                  column: at + 1, token, tokenStart: m.index });
      break;                     // one id per token; the longest form wins
    }
  }
  return hits;
}

/** Walk a directory, yielding the files worth reading. */
function* walk(root, opts) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name.toLowerCase())
            || SKIP_DIRS.has(e.name)) continue;
        stack.push(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        const ok = CODE_EXT.has(ext) || namedFile(e.name)
          || (opts.includeDocs && DOC_EXT.has(ext));
        if (!ok) continue;
        let st;
        try { st = fs.statSync(full); } catch (err) { continue; }
        if (st.size > (opts.maxBytes || MAX_BYTES)) continue;
        yield full;
      }
    }
  }
}

/**
 * What the records say about one id, taken across every platform that holds
 * it. `gone` only when nowhere still serves it.
 */
function verdict(records) {
  // `redirected` counts in the gone family here, and the two fields below say
  // why that is not the whole truth. The verdict answers "may I pin this id",
  // and the answer for a routed id is no: the provider is serving something
  // else behind it, and on some ids the routing changes the API's behaviour.
  // A verdict of its own would read as "not gone" to every program already
  // written against this one — the same call the line owning our agent-facing
  // tools made on 2026-12-30 (functions/mcp/models.js), and for the same
  // reason: letting a rerouted id through as healthy is a wrong answer in the
  // dangerous direction. What was wrong until 0.11.6 was the sentence, not the
  // verdict: a routed call has not stopped working, and `callsStillSucceed`
  // below is how a reader and a program are both told so.
  const gone = records.filter(
    (r) => r.state === 'gone' || r.state === 'redirected');
  if (gone.length === records.length) return 'gone';
  if (gone.length) return 'gone_somewhere';
  // "Deprecated" and "Legacy" are the provider's own notice. A model still
  // marked GA or Active, with a retirement date in the future, is not on
  // notice and must not be described as if it were.
  if (records.some((r) => r.state === 'on_notice')) return 'on_notice';
  if (records.some((r) => r.state === 'dated')) return 'dated';
  return 'live';
}

/** Today in ISO, UTC, so a machine west of Greenwich does not read yesterday. */
function todayIso(now) {
  return new Date(now == null ? Date.now() : now).toISOString().slice(0, 10);
}

function daysBetween(iso, today) {
  const a = iso.split('-'), b = today.split('-');
  return Math.round((Date.UTC(+a[0], a[1] - 1, +a[2])
    - Date.UTC(+b[0], b[1] - 1, +b[2])) / 864e5);
}

/**
 * WHICH OF THE TWO READINGS OF AN AMBIGUOUS DATE THIS USES, AND WHY IT IS THE
 * OPPOSITE CHOICE TO `dateLine`.
 *
 * A date a provider prints as "05/01/2027" reads as either 2027-01-05 or
 * 2027-05-01. Everywhere this package *declares a model dead* it takes the
 * later reading, so it never calls a model gone early. A deadline warning is
 * the other way round: the error that costs the user something is being told
 * too LATE, because the whole point is to arrive before the model stops
 * answering. So the window takes the EARLIER reading and says it is doing so.
 * Both choices are the same principle — be wrong in the direction that cannot
 * break the user's build without warning — and it points opposite ways for
 * "is it already dead" and "how long have I got".
 */
function earliestIso(r) {
  const a = r.shutdown_date_iso, b = r.shutdown_date_iso_latest;
  if (a && b) return a < b ? a : b;
  return a || b || null;
}

/**
 * Who makes a model, read off its id, for one purpose: breaking a tie in
 * soonest(). `gpt-4o` stops on 14 January 2027 on OpenAI's API and, for its
 * oldest version, on Azure the same day; up to 0.10.0 the summary line named
 * whichever record came first, which was Azure, to people calling OpenAI.
 * An id this list does not know keeps the old behaviour (the first record).
 */
const MAKERS = [
  [/^(gpt-|chatgpt-|o[134](-|$)|tts-|whisper-|dall-e|text-embedding-|sora-|codex-|davinci|babbage)/, 'OpenAI'],
  [/^claude-/, 'Anthropic'],
  [/^gemini-/, 'Google'],
  [/^(mistral-|open-mistral|codestral|pixtral|ministral|magistral|devstral)/, 'Mistral'],
  [/^grok-/, 'xAI'],
  [/^(command|embed-|rerank-)/, 'Cohere'],
  [/^deepseek-/, 'DeepSeek'],
  [/^(kimi-|moonshot-)/, 'Moonshot'],
];

/** True when the record's provider is the company that makes the model. */
function isMakersOwn(r) {
  const id = String(r.model_id || '').toLowerCase();
  const provider = String(r.provider || '');
  for (const [re, maker] of MAKERS) {
    if (re.test(id)) return provider.startsWith(maker);
  }
  return false;
}

/**
 * The nearest shutdown date still ahead of `today`, across every platform that
 * holds this id, ignoring platforms where it has already gone. When two
 * platforms share the nearest date, the model's own maker is the one named.
 *
 * Returns null when no record carries a fixed future date — which is a real
 * answer, not a missing one: a provider that has published no date has not
 * given anybody a deadline, and inventing one would be the worst thing this
 * package could do.
 */
function soonest(records, today) {
  let best = null;
  let bestOwn = false;
  for (const r of records) {
    if (r.state === 'gone') continue;
    const iso = earliestIso(r);
    if (!iso || iso < today) continue;
    const days = daysBetween(iso, today);
    const own = isMakersOwn(r);
    if (!best || days < best.days_left
        || (days === best.days_left && own && !bestOwn)) {
      bestOwn = own;
      best = {
        shutdown: iso,
        days_left: days,
        ambiguous: !!r.shutdown_date_ambiguous,
        printed: r.shutdown_date || null,
        provider: r.provider || null,
        platform_scope: r.platform_scope || null,
        state: r.state,
        source: r.source || null,
        page: r.page || null,
      };
    }
  }
  return best;
}

/** Where the soonest date applies, as a phrase: "OpenAI" / "OpenAI (Azure)". */
function soonestWhere(s) {
  if (!s) return null;
  return (s.provider || 'a provider we could not name')
    + (s.platform_scope ? ` (${s.platform_scope})` : '');
}

/**
 * One path or many, and a string is one path.
 *
 * This function exists because of a measured defect, and the defect is worth
 * stating because the shape of it is easy to write again. `scan` took a
 * *list* of paths and iterated it. In JavaScript a string is also iterable,
 * character by character, so `scan('/srv/app')` did not scan `/srv/app`: it
 * scanned `'/'`, then `'s'`, then `'r'`. `'/'` stats as a directory, so the
 * walk started at the filesystem root and the call never came back —
 * measured 2026-11-16: no return in 180 seconds, three times, against 2 ms
 * for `scan(['/srv/app'])` on the same one-file directory. A relative string
 * failed differently and just as confusingly: `scan('src')` threw
 * `cannot read s`.
 *
 * A CI step that never finishes is worse than a wrong answer, because nobody
 * reads it as a defect in this package. So:
 *
 * - a string is taken as the single path it plainly means;
 * - an array must hold non-empty strings, and anything else is refused by
 *   name and position rather than iterated into nonsense;
 * - nothing else is accepted, because every other iterable that reaches here
 *   is a mistake at the call site, and silently walking the disk is not a
 *   reasonable reading of a mistake.
 */
function pathList(paths) {
  if (typeof paths === 'string') {
    if (!paths) throw new TypeError('scan() was given an empty path string');
    return [paths];
  }
  if (!Array.isArray(paths)) {
    const what = paths === null ? 'null' : typeof paths;
    throw new TypeError(
      `scan() takes a path string or an array of path strings, not ${what}`
      + ' (a bare string is fine; anything else iterable is not, because'
      + ' iterating it a character at a time would scan the wrong thing)');
  }
  paths.forEach((p, i) => {
    if (typeof p !== 'string' || !p) {
      const what = p === null ? 'null' : (p === '' ? 'an empty string' : typeof p);
      throw new TypeError(
        `scan() was given ${what} at position ${i} of its path array;`
        + ' every path must be a non-empty string');
    }
  });
  return paths;
}

/**
 * Scan one or more paths. Returns findings grouped by model id.
 * `paths` is a path string or an array of path strings — see `pathList`.
 */
function scan(paths, opts) {
  opts = opts || {};
  const found = new Map();      // id -> { id, records, verdict, hits: [] }
  const files = [];
  for (const p of pathList(paths)) {
    let st;
    try { st = fs.statSync(p); } catch (e) {
      throw new Error(`cannot read ${p}`);
    }
    if (st.isDirectory()) for (const f of walk(p, opts)) files.push(f);
    else files.push(p);
  }
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    if (text.indexOf('\u0000') !== -1) continue;        // binary
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 4000) continue;             // minified bundle
      for (const hit of scanLine(lines[i], opts)) {
        if (!found.has(hit.id)) {
          const s = soonest(hit.records, opts.today || todayIso());
          const routed = routing(hit.records);
          found.set(hit.id, {
            id: hit.id,
            records: hit.records,
            verdict: verdict(hit.records),
            ...(routed ? { calls_still_succeed: true,
              answered_instead_by: routed.answeredInsteadBy } : {}),
            soonest: s,
            days_left: s ? s.days_left : null,
            soonest_where: soonestWhere(s),
            hits: [],
          });
        }
        found.get(hit.id).hits.push({
          file: f, line: i + 1, column: hit.column, matched: hit.matched,
          token: hit.token, tokenStart: hit.tokenStart,
          text: lines[i].trim().slice(0, 200),
        });
      }
    }
  }
  // `dated` was missing from this map, so `order.dated` was undefined and
  // every comparison touching a dated finding returned NaN — falsy, so the
  // sort silently fell through to the id compare and dated ids landed among
  // the live ones in an order that depended on the input. Now that a date is
  // the point of --within, the state has a rank, and within the dated ones the
  // nearest deadline comes first.
  const order = { gone: 0, gone_somewhere: 1, on_notice: 2, dated: 3, live: 4 };
  return {
    filesScanned: files.length,
    findings: [...found.values()].sort(
      (a, b) => (order[a.verdict] - order[b.verdict])
        || ((a.days_left == null ? 1 : 0) - (b.days_left == null ? 1 : 0))
        || (a.days_left != null && b.days_left != null
          && a.days_left !== b.days_left ? a.days_left - b.days_left : 0)
        || a.id.localeCompare(b.id)),
  };
}

/**
 * Does a call on this id still get an answer, and from what?
 *
 * Only where every record that took the id out of service did so by routing it
 * somewhere: one platform that really switched it off is enough for the call
 * to fail there, so the comfort does not apply. `answeredInsteadBy` is the
 * model the provider names as the one replying; null where the records agree
 * the id is routed but disagree on, or do not name, the target. Mirrors
 * `calls_still_succeed` / `answered_instead_by` on our agent-facing tool, so
 * the two give the same answer to the same question.
 */
function routing(records) {
  const out = records.filter(
    (r) => r.state === 'gone' || r.state === 'redirected');
  if (!out.length || out.some((r) => r.state !== 'redirected')) return null;
  const named = [...new Set(out
    .map((r) => String(r.replacement_model || '').trim())
    .filter(Boolean))];
  return { callsStillSucceed: true,
    answeredInsteadBy: named.length === 1 ? named[0] : null };
}

/** Look one id up without scanning anything. */
function lookup(id, opts) {
  const recs = INDEX.get(String(id || '').toLowerCase());
  if (!recs) return null;
  const s = soonest(recs, (opts && opts.today) || todayIso());
  const routed = routing(recs);
  return {
    id: recs[0].model_id, records: recs, verdict: verdict(recs),
    ...(routed ? { calls_still_succeed: true,
      answered_instead_by: routed.answeredInsteadBy } : {}),
    soonest: s,
    days_left: s ? s.days_left : null,
    soonest_where: soonestWhere(s),
  };
}

// ===================================================================
// The repair half: rewriting a dead pin to the replacement the provider
// itself names.
//
// 634 of the 1,137 records carry a `replacement_model` the provider printed on
// its own deprecation page, which is the only reason this can be done at all —
// the tool never chooses a successor, it copies the one named in the sentence
// it quotes. Everything below exists to refuse the cases where copying it
// would be wrong, because an edit made on a bad reading is worse than no edit:
//
//   * **Gone everywhere, or no edit.** An id retired on Azure but still served
//     by OpenAI's own API is a working pin for somebody; rewriting it would
//     break code that runs today.
//   * **Every platform must name the same successor.** Where two records for
//     one id name different ones, the tool has no basis for picking.
//   * **One id, not a list and not a sentence.** 24 gone ids name several
//     ("gemini-3.8-flash or gemini-3.5-flash-lite or gemini-3.1-flash-lite")
//     and 103 name a display name or prose ("Claude Opus 5", "Comparable
//     model on the same offering, like Llama 3.2, 3.3, or 4 model of similar
//     size"). Neither is a string you can paste into code.
//   * **Never write a pin our own records say is also dead.** 63 gone ids name
//     a successor that has itself since been retired or retired somewhere.
//     Swapping one dead pin for another is the failure mode that would make
//     this worse than useless.
//   * **Prose is not a pin.** With --include-docs a markdown line may say "we
//     used to call gpt-4-32k here". Rewriting that turns a true sentence into
//     a false one, so a write never touches a doc file.
//
// Of the 1,020 ids in the data, 810 are gone everywhere and 280 of those pass
// every rule above. The rest are reported with the reason, in words, so the
// person reading knows what is left for them.
// ===================================================================

/**
 * A string you could paste into code as a model id: one token, no spaces.
 * `@` is allowed because a Vertex AI id carries its version that way, so
 * `textembedding-gecko@003` is as pasteable as `gpt-4o`; refusing it would
 * refuse to write a replacement the provider itself names.
 */
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;

/** Does this replacement field read as a list of alternatives? */
function namesSeveral(s) {
  return /(\bor\b|,|;|\band\b|\|)/i.test(s);
}

/** Collapse whitespace; the records keep the provider's spacing. */
function tidy(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/**
 * What, if anything, may be written in place of this id.
 *
 * Returns `{ write: true, to, named, agreedBy, replacementVerdict }` or
 * `{ write: false, reason, why, named }`, where `why` is a sentence for a
 * person and `reason` is a code for a program.
 */
function replacementFor(records, id) {
  const v = verdict(records);
  if (v !== 'gone') {
    return { write: false, reason: 'not_gone', named: [],
      why: v === 'gone_somewhere'
        ? 'this id is retired on some platforms and still served on others, '
          + 'so rewriting it would break the code that still works'
        : 'the provider has not shut this id down, so there is nothing to '
          + 'repair' };
  }
  const named = records.map((r) => tidy(r.replacement_model));
  const some = named.filter(Boolean);
  if (!some.length) {
    return { write: false, reason: 'no_replacement', named: [],
      why: 'no record for this id names a replacement — the provider\'s page '
        + 'does not say what to move to' };
  }
  if (some.length !== named.length) {
    return { write: false, reason: 'only_some_platforms_name_one',
      named: some,
      why: `${some.length} of the ${named.length} platforms holding this id `
        + `name a replacement (${some.join(' / ')}) and the rest name none, `
        + 'so there is no answer that is right for every caller' };
  }
  const distinct = [...new Set(some)];
  if (distinct.length > 1) {
    return { write: false, reason: 'platforms_disagree', named: distinct,
      why: 'the platforms holding this id name different replacements ('
        + distinct.join(' / ') + ') — choosing between them is not something '
        + 'this tool can do for you' };
  }
  const to = distinct[0];
  if (namesSeveral(to) || !ID_SHAPE.test(to)) {
    return { write: false,
      reason: namesSeveral(to) ? 'several_named' : 'not_an_id', named: [to],
      why: namesSeveral(to)
        ? `the record names several replacements ("${to}") and picking one of `
          + 'them is a judgement this tool will not make for you'
        : `the record names "${to}", which is a model's name rather than an `
          + 'id you can paste into code' };
  }
  // The scanner's own rule, turned round: a single word with no digit and no
  // separator is not treated as a pin when found in code, so it is not
  // treated as a writable id either unless we hold it as one. This is what
  // keeps "SambaStack" and "Codestral" — a platform and a family, named in the
  // replacement column — out of your source.
  if (isBareWord(to) && !INDEX.has(to.toLowerCase())) {
    return { write: false, reason: 'not_an_id', named: [to],
      why: `the record names "${to}", a single bare word we hold no model `
        + 'record for, which reads as a product or family name rather than an '
        + 'id' };
  }
  if (to.toLowerCase() === String(id || '').toLowerCase()) {
    return { write: false, reason: 'same_id', named: [to],
      why: 'the record names this same id as its own replacement' };
  }
  const target = INDEX.get(to.toLowerCase());
  const tv = target ? verdict(target) : null;
  if (tv === 'gone' || tv === 'gone_somewhere') {
    return { write: false, reason: 'replacement_also_gone', named: [to],
      why: `the provider names ${to}, and our own records say ${to} has `
        + (tv === 'gone' ? 'since been shut down too'
          : 'since been shut down on some platforms')
        + ' — writing it would swap one dead pin for another' };
  }
  return { write: true, to, named: [to], agreedBy: records.length,
    replacementVerdict: tv,
    why: records.length > 1
      ? `all ${records.length} platforms holding this id name ${to}`
      : `the provider names ${to} on the page this record quotes` };
}

/**
 * Can the matched span be rewritten on its own, without touching the rest of
 * the token it sits in?
 *
 * Yes when the match reaches the end of the token and what comes before it is
 * either nothing or a namespace path: `models/gemini-x` and `openai/gpt-4o`
 * address a provider and then an id, so swapping the last segment is right.
 * No for a region prefix like `us.anthropic.claude-…`, where the replacement
 * the provider names may not carry the same dotted shape — writing
 * `us.` + a bare id there would produce an id nobody serves.
 */
function spanRewritable(hit) {
  const token = hit.token;
  if (token == null || hit.tokenStart == null) {
    return { ok: false, reason: 'no_token_position',
      why: 'this finding carries no record of where the id sits in its token, '
        + 'so the span cannot be replaced safely' };
  }
  const at = (hit.column - 1) - hit.tokenStart;
  if (at < 0 || at + hit.matched.length > token.length) {
    return { ok: false, reason: 'no_token_position',
      why: `the recorded position of ${hit.matched} does not line up with the `
        + `token "${token}" it was found in` };
  }
  const head = token.slice(0, at);
  const tail = token.slice(at + hit.matched.length);
  if (tail !== '') {
    return { ok: false, reason: 'inside_a_token',
      why: `the id sits inside "${token}" with "${tail}" after it, and `
        + 'rewriting part of a token is not something this tool does blind' };
  }
  if (head !== '' && !/\/$/.test(head)) {
    return { ok: false, reason: 'prefixed_token',
      why: `the id is prefixed with "${head}" in "${token}", which is not a `
        + 'namespace path, so the replacement may not be addressable the same '
        + 'way' };
  }
  return { ok: true };
}

function isDocFile(file) {
  return DOC_EXT.has(path.extname(file).toLowerCase());
}

/**
 * Turn a scan result into a list of edits, and a list of the dead pins that
 * were left alone with the reason why. Reads nothing and writes nothing.
 */
function plan(result) {
  const files = new Map();        // file -> [edit]
  const fixable = [];
  const declined = [];
  for (const f of result.findings) {
    const d = replacementFor(f.records, f.id);
    if (!d.write) {
      // Only a dead pin is a repair this declined to make. A live or
      // deprecated id is already in the report above and is not a repair
      // anybody asked for.
      if (f.verdict === 'gone') {
        declined.push({ id: f.id, hits: f.hits, decision: d,
          verdict: f.verdict });
      }
      continue;
    }
    const edits = [];
    const skipped = [];
    for (const h of f.hits) {
      if (isDocFile(h.file)) {
        skipped.push({ hit: h, reason: 'prose_not_a_pin',
          why: 'this is a doc file, where the id is being talked about rather '
            + 'than called; rewriting it would make the sentence untrue' });
        continue;
      }
      const sp = spanRewritable(h);
      if (!sp.ok) { skipped.push({ hit: h, reason: sp.reason, why: sp.why });
        continue; }
      const e = { file: h.file, line: h.line, column: h.column,
        from: h.matched, to: d.to, id: f.id };
      edits.push(e);
      if (!files.has(h.file)) files.set(h.file, []);
      files.get(h.file).push(e);
    }
    fixable.push({ id: f.id, to: d.to, decision: d, edits, skipped,
      records: f.records });
    if (skipped.length && !edits.length) {
      // Every place it was found was one we will not touch: that pin is still
      // in the code, so say so rather than counting it as repaired.
      declined.push({ id: f.id, hits: f.hits, verdict: f.verdict,
        decision: { write: false, reason: skipped[0].reason,
          named: [d.to], why: skipped[0].why } });
    }
  }
  return {
    fixable, declined,
    byFile: [...files.entries()].map(([file, edits]) => ({ file, edits })),
    editCount: [...files.values()].reduce((n, e) => n + e.length, 0),
  };
}

/**
 * Apply a plan. Re-reads every file and checks the exact span still holds the
 * id before replacing it, so a file that changed under us is skipped rather
 * than corrupted. Edits on one line are applied right to left so the earlier
 * columns stay true. Line endings and a missing final newline are preserved.
 */
function apply(thePlan, opts) {
  opts = opts || {};
  const written = [];
  const failed = [];
  for (const { file, edits } of thePlan.byFile) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      failed.push({ file, why: `cannot read ${file}` }); continue;
    }
    const parts = text.split(/(\r\n|\n|\r)/);   // even: lines, odd: endings
    let applied = 0;
    const ordered = edits.slice().sort((a, b) => (b.line - a.line)
      || (b.column - a.column));
    for (const e of ordered) {
      const idx = (e.line - 1) * 2;
      const line = parts[idx];
      if (line == null) {
        failed.push({ file, edit: e, why: `line ${e.line} is gone` });
        continue;
      }
      const start = e.column - 1;
      const span = line.slice(start, start + e.from.length);
      if (span.toLowerCase() !== e.from.toLowerCase()) {
        failed.push({ file, edit: e,
          why: `${file}:${e.line}:${e.column} no longer holds ${e.from}` });
        continue;
      }
      parts[idx] = line.slice(0, start) + e.to
        + line.slice(start + e.from.length);
      applied++;
    }
    if (!applied) continue;
    const out = parts.join('');
    if (out === text) continue;
    try {
      fs.writeFileSync(file, out, 'utf8');
    } catch (err) {
      failed.push({ file, why: `cannot write ${file}: ${err.message}` });
      continue;
    }
    written.push({ file, edits: applied });
  }
  return { written, failed,
    editsApplied: written.reduce((n, w) => n + w.edits, 0) };
}

module.exports = {
  scan, pathList, lookup, verdict, routing, soonest, soonestWhere, earliestIso,
  todayIso, daysBetween,
  isBareWord, scanLine, candidates, looksPinned,
  replacementFor, spanRewritable, plan, apply, namesSeveral, ID_SHAPE,
  data: DATA, SKIP_DIRS, CODE_EXT, DOC_EXT,
};
