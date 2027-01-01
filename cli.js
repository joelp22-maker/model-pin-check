#!/usr/bin/env node
'use strict';
/**
 * model-pin-check [paths...] — the command.
 *
 * Exit 1 means at least one model id in your code has been shut down by every
 * provider we hold a record for: that call will not come back. Deprecated with
 * a date still in the future exits 0 and is listed, because a deprecated model
 * still answers and breaking a build over one would be wrong. --strict also
 * exits 1 when an id is gone on some platforms and not others.
 *
 * --within <days> is the warning BEFORE the outage rather than after it. By
 * the time a pin is SHUT DOWN the call has already started failing in
 * production; the build that would have been useful is the one a month
 * earlier. On the data built 2026-12-05 there were 140 records carrying a
 * future shutdown date, 13 of them inside 30 days — `gpt-chat-latest` on
 * Azure Foundry had 2 days left and `whisper` 9 — and every one of them
 * printed as "still served, with a retirement date" and exited 0. So
 * `--within 30` exits 1 when a pinned id stops answering somewhere inside the
 * next 30 days, and the deadline is the point of the run.
 *
 * --fix prints the repair: the replacement the provider itself names, where
 * every record agrees on one id. It changes nothing. --write applies it, and
 * then exit 0 means every dead pin was repaired and exit 1 means one is still
 * in your code with the reason printed beside it.
 */

const { scan, lookup, data, plan, apply, todayIso, daysBetween,
  verdict, soonest, soonestWhere } = require('./index.js');
const live = require('./live.js');
const pkg = require('./package.json');

const HELP = `model-pin-check — find the AI model ids your repo pins and say
whether the provider has already shut them down.

  npx model-pin-check                 scan the current directory
  npx model-pin-check src lib         scan these paths
  npx model-pin-check --model gpt-4o  look one id up, scan nothing
  npx model-pin-check --ids a,b,c     look up a list you hand it, scan nothing
  cat price_table.json | npx model-pin-check --stdin --json

  npx model-pin-check --within 30     fail if a pin dies in the next 30 days
  npx model-pin-check --live          read today's dates, not this copy's
  npx model-pin-check --fix           show the repair, change nothing
  npx model-pin-check --write         apply it

  --within <days>   exit 1 when a pinned id is scheduled to shut down on some
                    platform within this many days — the warning before the
                    outage, not after it. 0 means "only once it is due today"
  --fix             print what --write would rewrite, and change nothing
  --write           apply the repair (implies --fix). Exit 1 if a dead pin
                    is still in the code afterwards, with the reason
  --json            machine-readable output (for CI and agents)
  --model <id>      look up one id and exit
  --ids <a,b,c>     look up ids you hand it and exit, scanning no files. For
                    a pinned model list that lives in a database, a sheet or
                    a workflow variable rather than in a file
  --stdin           read those ids from standard input: one per line, comma
                    separated, a JSON array, or a JSON object keyed by model
                    id (a price table is already that shape). Ids we hold no
                    record for are listed back to you, never dropped
  --include-docs    also scan .md/.rst/.txt (prose mentions, not pins)
  --strict          exit 1 when an id is gone on some platforms, not all
  --quiet           only print ids that are gone or on notice
  --full-quote      print the whole quoted sentence, not the first 240 chars
  -h, --help        this
  -v, --version     version and the date the data was built

A repair only happens where the provider's own page names one replacement,
every platform holding the dead id names that same one, and our records do not
say the replacement has since been retired too. Anything else is printed with
the reason it was left for you.

Every answer carries the provider's own quoted passage and the page it came from.
Data: ${data.models.length} records, ${data.providers.length} providers, built ${data.built}.
${data.asset_page}`;

const STATE_WORD = {
  gone: 'SHUT DOWN',
  gone_somewhere: 'shut down on some platforms',
  on_notice: 'on notice — the provider has deprecated it',
  dated: 'still served, with a retirement date',
  live: 'still listed',
};

/**
 * The sentence for an id the provider took out of service by routing it rather
 * than switching it off. `SHUT DOWN` on its own would be read as "this call has
 * stopped working", and it has not: Google says the endpoint stays active, and
 * Databricks that the price is the same. Still a pin to repair — the caller is
 * not getting the model they asked for — but not an outage to go hunting for.
 */
function routedLine(f) {
  return 'your call to this id still gets an answer: the provider has not '
    + 'switched the endpoint off, it routes the request to '
    + (f.answered_instead_by
      ? `${f.answered_instead_by} instead`
      : 'another model instead')
    + '. You are no longer getting the model you pinned.';
}

/** How long is left, where, and whether the date is the provider's or a reading of it. */
function deadlineLine(f) {
  const s = f.soonest;
  const n = s.days_left;
  const when = n === 0 ? 'stops answering TODAY'
    : n === 1 ? 'stops answering TOMORROW'
      : `stops answering in ${n} days`;
  return `${when} on ${f.soonest_where} — ${s.shutdown}`
    + (s.ambiguous
      ? ` (the provider prints this as ${JSON.stringify(s.printed)}, which`
        + ' reads two ways; the window uses the earlier one so the warning'
        + ' cannot arrive after the shutdown)'
      : '');
}

/**
 * A forward-looking gate on stale data is worse than no gate, because it goes
 * green for a date published after this copy was built. Said once, loudly,
 * only when a window is actually in use.
 */
function stalenessNote(built, today) {
  if (!built) return null;
  let age;
  try { age = daysBetween(today, built); } catch (e) { return null; }
  if (age < 21) return null;
  return `NOTE: this copy's data was built ${built}, ${age} days ago. A`
    + ' shutdown date published since then is not in it. Re-run with'
    + ' `--live` to read today\'s dates from the registry, or with'
    + ' `npx model-pin-check@latest` to read against the current records.';
}

/**
 * The one address a reader can go back to without this package.
 *
 * Printed for every id the scan names, live mode or not, because the most
 * useful thing this tool can leave behind is somewhere to re-read the date
 * after the run: a page for a person, a JSON document for a script, a badge
 * for the README of the repository that pins the id. Until this line existed,
 * every address the tool printed went to the per-record page, which is one
 * platform's record, and nothing told the reader that one address answers for
 * the id across every platform and counts the days today.
 */
/**
 * The last thing a scan prints: where to keep watching what it found.
 * Two lines, skipped under --quiet and when every id found is already gone.
 */
function watchLines(w) {
  if (!w) return [];
  const which = w.of > w.ids ? `the first ${w.ids} of these ${w.of} ids`
    : (w.ids === 1 ? 'this id' : `these ${w.ids} ids`);
  return [
    `Dates move after a scan. One address for ${which}: ${w.page}`,
    '  The list is in the address, with no sign-up. The same list is there as '
      + 'watch.json for a build step and watch.xml for a feed reader.',
  ];
}

function registryLine(id) {
  return `today's date for this id: ${live.pageUrl(id)}`
    + `  (json: ${live.jsonUrl(id)}, badge: ${live.badgeUrl(id)})`;
}

function dateLine(r) {
  if (!r.shutdown_date) return 'no shutdown date in the record';
  let s = r.shutdown_date;
  if (r.shutdown_date_ambiguous) {
    s += ` (printed this way it reads as either ${r.shutdown_date_iso}`
      + ` or ${r.shutdown_date_iso_latest}; this tool uses the later one, so`
      + ` it never calls a model gone early)`;
  } else if (!r.shutdown_date_iso) {
    s += ' (not a fixed date)';
  }
  return s;
}

function printRecord(r, opts) {
  const where = [r.provider, r.platform_scope].filter(Boolean).join(' — ');
  console.log(`    ${where || 'provider not stated'}`);
  console.log(`      status: ${r.lifecycle_status || 'not stated'}`
    + `   shutdown: ${dateLine(r)}`);
  if (r.replacement_model) {
    console.log(`      the provider names as replacement: `
      + `${r.replacement_model}`);
  }
  const q = (r.source_quote || '').replace(/\s+/g, ' ');
  const shown = opts.fullQuote || q.length <= 240 ? q : q.slice(0, 240) + '…';
  if (shown) {
    console.log(`      "${shown}"`);
    // `date_in_quote_unknown` is set by live mode for a record it could not
    // pair with a bundled one. The registry's document carries no such flag,
    // and printing the caveat on a quote that does print the date would be as
    // wrong as leaving it off one that does not, so unknown says neither.
    if (!r.date_in_quote && r.shutdown_date && !r.date_in_quote_unknown) {
      console.log('      (the date is not printed in this sentence — the '
        + 'record page shows where it comes from)');
    }
  }
  // A VALUE PRINTED ABOVE THAT ONE OF OUR OWN LATER READINGS CONTRADICTS.
  //
  // Printed here, in the default output, and not only in `--json`. The hold of
  // 2026-11-19 that put this notice on the website said in as many words that
  // "the error travelled into npm and PyPI where readers pin it, and only the
  // HTML page ever told the truth". A key in the data file that the command
  // never prints would repeat exactly that: the record page stops saying
  // "verified" while the person who typed `npx model-pin-check` still reads
  // the value, the quote above it, and nothing else.
  //
  // `under_review` is ABSENT, never an empty array, when nothing contradicts
  // the record — an empty array would read as "we checked and there is no
  // reported change", which this data cannot promise. So an absent key prints
  // nothing and claims nothing. See data.json's `under_review_note`.
  for (const u of (Array.isArray(r.under_review) ? r.under_review : [])) {
    console.log(`      A REPORTED CHANGE IS UNDER REVIEW — ${u.field}: we `
      + `print ${JSON.stringify(u.published)} above; on `
      + `${u.reported_on || 'an unrecorded date'} a re-reading of the same `
      + `page stated ${JSON.stringify(u.reported)}. We have not adopted that `
      + `yet and we are not calling either value verified until we have `
      + `re-read the page.`);
    const uq = (u.source_quote || '').replace(/\s+/g, ' ');
    if (uq) {
      // The passage does not always state the reported value — measured over
      // our own register, more often than not it does not — and presenting it
      // as though it did would be the same error one step along. The flag is
      // in the data; this prints what it says.
      console.log(`        ${u.reported_in_quote
        ? 'the passage that states it'
        : 'context from the same page, which does not itself state that value'}`
        + `: "${opts.fullQuote || uq.length <= 240 ? uq
          : uq.slice(0, 240) + '…'}"`);
    }
  }
  if (r.under_review_live) {
    // Live mode: the registry document says only that a later reading of ours
    // disagrees, not what it said. Print that much and no more.
    console.log('      A REPORTED CHANGE IS UNDER REVIEW — a later reading of '
      + "ours of the provider's page disagrees with the value above and we "
      + 'have not settled it. The record page says which value and when; '
      + "check the provider's page before relying on this one.");
  }
  if (r.readings_from_bundle) {
    console.log('      (the provider prints this date in a form that reads '
      + 'two ways, so the registry publishes no single date for it; the two '
      + 'readings above come from the copy bundled with this release)');
  }
  console.log(`      ${r.source}`);
  if (r.id_note) console.log(`      note: ${r.id_note}`);
  if (r.from_live) {
    console.log(`      our record: ${r.page}  source last checked `
      + `${r.last_checked} (read live just now)`);
  } else {
    console.log(`      our record: ${r.page}  last checked ${r.last_checked}`);
  }
}

/**
 * Ids handed to us as data rather than found in a file.
 *
 * The shapes people actually hold a pinned model list in: a JSON object keyed
 * by model id (a price table is exactly that), a JSON array, one id per line,
 * or a comma-separated line. All four are accepted because the caller should
 * not have to reshape their own table to ask a question about it.
 *
 * Values are never read, only keys: a price table's numbers are the caller's
 * business and some of them would parse as ids.
 */
function parseIdList(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return [];
  if (raw[0] === '{' || raw[0] === '[') {
    try {
      const doc = JSON.parse(raw);
      if (Array.isArray(doc)) {
        return doc.map((v) => (v && typeof v === 'object'
          // [{ model_id: 'gpt-4o', ... }] — a row per model, the shape a
          // database or a sheet export arrives in.
          ? (v.model_id || v.model || v.id || '') : v))
          .map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
      }
      if (doc && typeof doc === 'object') {
        return Object.keys(doc).map((k) => k.trim()).filter(Boolean);
      }
    } catch (e) {
      // Not JSON after all; fall through and read it as a plain list rather
      // than refuse it. A half-written file is still worth answering.
    }
  }
  return raw.split(/[\s,;]+/).map((s) => s.replace(/^["'`]|["'`,]+$/g, '').trim())
    .filter(Boolean);
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { buf += d; });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', reject);
  });
}

async function main(argv) {
  const opts = { json: false, includeDocs: false, strict: false,
    quiet: false, fullQuote: false, fix: false, write: false, live: false };
  const paths = [];
  let one = null;
  let givenIds = [];
  let fromStdin = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(HELP); return 0; }
    if (a === '-v' || a === '--version') {
      console.log(`${pkg.name} ${pkg.version}, data built ${data.built}`
        + ` (${data.models.length} records)`);
      return 0;
    }
    if (a === '--json') opts.json = true;
    else if (a === '--include-docs') opts.includeDocs = true;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--full-quote') opts.fullQuote = true;
    else if (a === '--live') opts.live = true;
    // The default; accepted so a CI step can say it means to stay offline.
    else if (a === '--offline') opts.live = false;
    else if (a === '--fix') opts.fix = true;
    else if (a === '--write') { opts.fix = true; opts.write = true; }
    else if (a === '--model') one = argv[++i];
    else if (a.startsWith('--model=')) one = a.slice(8);
    else if (a === '--stdin') fromStdin = true;
    else if (a === '--ids' || a.startsWith('--ids=')) {
      const raw = a === '--ids' ? argv[++i] : a.slice(6);
      if (raw == null || !String(raw).trim()) {
        console.error('--ids needs at least one model id, as in '
          + '--ids gpt-4o,claude-3-5-sonnet-20240620');
        return 2;
      }
      givenIds = givenIds.concat(parseIdList(String(raw)));
    }
    else if (a === '--within' || a.startsWith('--within=')) {
      const raw = a === '--within' ? argv[++i] : a.slice(9);
      // A bad window must not quietly become "no window": a CI step written as
      // `--within $DAYS` with DAYS unset would then pass for ever and nobody
      // would look at it again.
      if (raw == null || !/^\d+$/.test(String(raw).trim())) {
        console.error('--within needs a whole number of days, as in '
          + `--within 30${raw == null ? '' : ` (got ${JSON.stringify(raw)})`}`);
        return 2;
      }
      opts.within = parseInt(String(raw).trim(), 10);
    } else if (a.startsWith('-')) {
      console.error(`unknown option ${a} — try --help`);
      return 2;
    } else paths.push(a);
  }

  if (one && opts.fix) {
    console.error('--fix and --write rewrite files, so they need paths to '
      + 'scan; --model looks one id up and reads nothing');
    return 2;
  }

  const today = todayIso();

  if (fromStdin) {
    givenIds = givenIds.concat(parseIdList(await readStdin()));
  }

  if (givenIds.length || fromStdin) {
    // These three refusals all guard the same mistake: answering confidently
    // about something other than what the caller asked about.
    if (paths.length) {
      console.error('--ids/--stdin checks a list and reads no files, so it '
        + `cannot be combined with a path to scan (got ${paths.join(', ')}). `
        + 'Run it twice if you want both.');
      return 2;
    }
    if (one) {
      console.error('--model looks one id up and --ids/--stdin looks a list '
        + 'up; pass the one id in the list instead.');
      return 2;
    }
    if (opts.fix) {
      console.error('--fix and --write rewrite files, and a list handed in on '
        + 'stdin has no file to rewrite. Point --fix at the paths that hold '
        + 'these ids instead.');
      return 2;
    }
    if (!givenIds.length) {
      console.error('no model id arrived on stdin. Expected one id per line, '
        + 'a comma-separated line, a JSON array, or a JSON object keyed by '
        + 'model id.');
      return 2;
    }
    // Asked-for order is kept and duplicates collapse, because a price table
    // can name the same id twice under two aliases.
    const seen = new Set();
    const asked = givenIds.filter((id) => {
      const k = id.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    const findings = [];
    const unknown = [];
    for (const id of asked) {
      const hit = lookup(id, { today });
      if (hit) findings.push(Object.assign({ asked_as: id, hits: [] }, hit));
      else unknown.push(id);
    }
    let liveReport = null;
    if (opts.live && findings.length) {
      liveReport = live.applyTo(findings,
        await live.fetchMany(findings.map((f) => f.id)), today,
        { verdict, soonest, soonestWhere });
    }
    const gone = findings.filter((f) => f.verdict === 'gone');
    const partial = findings.filter((f) => f.verdict === 'gone_somewhere');
    const notice = findings.filter((f) => f.verdict === 'on_notice');
    const dated = findings.filter((f) => f.verdict === 'dated');
    const due = opts.within == null ? [] : findings.filter(
      (f) => f.verdict !== 'gone' && f.days_left != null
        && f.days_left <= opts.within);
    const everythingLive = !!liveReport && !liveReport.kept_bundled.length;
    const stale = everythingLive ? null : stalenessNote(data.built, today);
    const watch = live.watchUrls(findings
      .filter((f) => f.verdict !== 'gone').map((f) => f.id));
    // An id we hold nothing for is the answer the caller most needs stated,
    // not omitted: they handed it to us, so silence would read as "fine".
    const unknownNote = unknown.length
      ? `${unknown.length} of the ${asked.length} id(s) you gave matched no `
        + `record in ${data.asset} (${data.models.length} records, built `
        + `${data.built}). That is "not in our records", NOT "still `
        + 'supported" — check the provider\'s own page for these.'
      : null;

    if (opts.json) {
      console.log(JSON.stringify({
        tool: pkg.name, version: pkg.version, data_built: data.built,
        checked: 'a list handed in, no files read',
        ids_given: asked.length,
        dates_from: everythingLive ? 'live'
          : (liveReport ? 'live and bundled' : 'bundled'),
        live: liveReport || undefined,
        within: opts.within == null ? undefined : opts.within,
        data_stale_note: stale || undefined,
        counts: { gone: gone.length, gone_on_some_platforms: partial.length,
          gone_but_still_answering:
            findings.filter((f) => f.calls_still_succeed).length,
          on_notice: notice.length, dated: dated.length,
          due_within: opts.within == null ? undefined : due.length,
          no_record: unknown.length, total: findings.length },
        due: opts.within == null ? undefined : due.map((f) => ({
          id: f.id, shutdown: f.soonest.shutdown, days_left: f.days_left,
          where: f.soonest_where,
          date_reads_two_ways: f.soonest.ambiguous || undefined,
          our_record: f.soonest.page, the_provider_page: f.soonest.source,
          todays_date_for_this_id: live.pageUrl(f.id),
          as_json: live.jsonUrl(f.id),
        })),
        findings,
        no_record_for: unknown,
        no_record_note: unknownNote || undefined,
        watch_these: watch || undefined,
        asset_page: data.asset_page,
      }, null, 1));
    } else {
      const show = opts.quiet
        ? findings.filter((f) => f.verdict !== 'live') : findings;
      for (const f of show) {
        console.log('');
        const isDue = due.indexOf(f) >= 0;
        console.log(`${f.id} — ${isDue ? 'DUE' : STATE_WORD[f.verdict]}`
          + (f.asked_as !== f.id ? `  (you gave ${f.asked_as})` : '')
          + (f.records.length > 1
            ? ` (${f.records.length} platforms hold this id)` : ''));
        if (f.calls_still_succeed) console.log(`  ${routedLine(f)}`);
        if (f.soonest) console.log(`  ${deadlineLine(f)}`);
        console.log(`  ${registryLine(f.id)}`);
        f.records.forEach((r) => printRecord(r, opts));
      }
      console.log('');
      console.log(`${asked.length} id(s) given, no files read: `
        + `${gone.length} shut down, ${partial.length} shut down on some `
        + `platforms, ${notice.length} deprecated, ${dated.length} dated but `
        + `still served, ${unknown.length} with no record.`);
      if (unknownNote) {
        console.log(unknownNote);
        console.log(`  ${unknown.join(', ')}`);
      }
      if (opts.within != null) {
        console.log(due.length
          ? `${due.length} of them stop answering somewhere within `
            + `${opts.within} days: `
            + due.map((f) => `${f.id} (${f.days_left}d)`).join(', ') + '.'
          : `None of them has a shutdown date inside the next ${opts.within} `
            + 'days, on any platform we hold a record for.');
      }
      if (liveReport) {
        live.summaryLines(liveReport, data.built).forEach((l) => console.log(l));
      }
      if (stale) console.log(stale);
    }
    if (due.length) return 1;
    if (gone.length) return 1;
    if (opts.strict && partial.length) return 1;
    return 0;
  }

  if (one) {
    let hit = lookup(one);
    let liveReport = null;
    let got = null;
    if (opts.live) {
      got = await live.fetchOne(one);
      if (!hit && got.ok) {
        // The registry holds a record this release does not. Printing "no
        // record" because our frozen copy predates it would be the exact
        // failure --live exists to fix.
        hit = { id: got.doc.id || one, records: [], verdict: 'live',
          soonest: null, days_left: null, soonest_where: null };
      }
      if (hit) {
        const m = {}; m[hit.id] = got; m[one] = got;
        liveReport = live.applyTo([hit], m, today,
          { verdict, soonest, soonestWhere });
      }
    }
    if (!hit) {
      let note = 'no record for this id in '
        + `${data.asset} (${data.models.length} records, built `
        + `${data.built}) — absence here is not evidence it is supported`;
      if (opts.live) {
        note += ` — and the registry at ${live.ORIGIN}/models/ was asked as `
          + `well: ${(got && got.error) || 'no record'}`;
      }
      const out = { model: one, found: false, note };
      console.log(opts.json ? JSON.stringify(out, null, 1) : out.note);
      return 0;
    }
    const dueNow = opts.within != null && hit.days_left != null
      && hit.days_left <= opts.within && hit.verdict !== 'gone';
    if (opts.json) {
      console.log(JSON.stringify(
        Object.assign({}, hit, opts.within != null
          ? { within: opts.within, due: dueNow } : {},
        liveReport ? { live: liveReport } : {}), null, 1));
      return dueNow ? 1 : (hit.verdict === 'gone' ? 1 : 0);
    }
    console.log(`${hit.id} — ${STATE_WORD[hit.verdict]}`);
    if (hit.calls_still_succeed) console.log(`  ${routedLine(hit)}`);
    if (hit.soonest) console.log(`  ${deadlineLine(hit)}`);
    console.log(`  ${registryLine(hit.id)}`);
    hit.records.forEach((r) => printRecord(r, opts));
    if (liveReport) {
      live.summaryLines(liveReport, data.built).forEach((l) => console.log(l));
    }
    if (dueNow) return 1;
    return hit.verdict === 'gone' ? 1
      : (opts.strict && hit.verdict === 'gone_somewhere' ? 1 : 0);
  }

  const result = scan(paths.length ? paths : ['.'], opts);
  let liveReport = null;
  if (opts.live && result.findings.length) {
    liveReport = live.applyTo(
      result.findings,
      await live.fetchMany(result.findings.map((f) => f.id)),
      today, { verdict, soonest, soonestWhere });
  }
  const gone = result.findings.filter((f) => f.verdict === 'gone');
  const partial = result.findings.filter((f) => f.verdict === 'gone_somewhere');
  const routed = result.findings.filter((f) => f.calls_still_succeed);
  const notice = result.findings.filter((f) => f.verdict === 'on_notice');
  const dated = result.findings.filter((f) => f.verdict === 'dated');
  // Due = a deadline inside the window, on some platform, for an id that has
  // not already gone everywhere. A `gone` id is the other failure and already
  // exits 1 on its own; counting it here too would double-report it.
  const due = opts.within == null ? [] : result.findings.filter(
    (f) => f.verdict !== 'gone' && f.days_left != null
      && f.days_left <= opts.within);
  // Printed on any run whose dates came from the bundle, not only one using a
  // window: a plain run prints `last checked <date>` under every record, and
  // in an install a quarter old that line reads as a fresh reading of the
  // provider's page when it is nothing of the kind. Live mode replaces it,
  // because then the dates are today's.
  const everythingLive = !!liveReport && !liveReport.kept_bundled.length;
  const stale = everythingLive ? null : stalenessNote(data.built, today);

  // The repair is worked out before anything is written, and applied only on
  // --write. With --fix alone nothing is touched and the plan is what prints.
  const repair = opts.fix ? plan(result) : null;
  const applied = opts.write ? apply(repair) : null;
  const leftInPlace = repair
    ? repair.declined.length + (applied ? applied.failed.length : 0)
    : gone.length;

  // One address holding every id this scan found that still answers somewhere,
  // so the next change of date reaches the reader without a re-run.
  const watch = live.watchUrls(result.findings
    .filter((f) => f.verdict !== 'gone').map((f) => f.id));

  if (opts.json) {
    console.log(JSON.stringify({
      tool: pkg.name, version: pkg.version, data_built: data.built,
      files_scanned: result.filesScanned,
      dates_from: everythingLive ? 'live'
        : (liveReport ? 'live and bundled' : 'bundled'),
      live: liveReport || undefined,
      within: opts.within == null ? undefined : opts.within,
      data_stale_note: stale || undefined,
      counts: { gone: gone.length, gone_on_some_platforms: partial.length,
        gone_but_still_answering: routed.length,
        on_notice: notice.length, dated: dated.length,
        due_within: opts.within == null ? undefined : due.length,
        total: result.findings.length },
      due: opts.within == null ? undefined : due.map((f) => ({
        id: f.id, shutdown: f.soonest.shutdown, days_left: f.days_left,
        where: f.soonest_where,
        date_reads_two_ways: f.soonest.ambiguous || undefined,
        places: f.hits.map((h) => ({ file: h.file, line: h.line })),
        our_record: f.soonest.page, the_provider_page: f.soonest.source,
        todays_date_for_this_id: live.pageUrl(f.id),
        as_json: live.jsonUrl(f.id),
      })),
      findings: result.findings,
      fix: repair ? {
        applied: !!opts.write,
        rewrites_available: repair.editCount,
        rewrites_written: applied ? applied.editsApplied : 0,
        dead_pins_left_in_place: repair.declined.length,
        files: applied ? applied.written : repair.byFile,
        write_failures: applied ? applied.failed : [],
        repairs: repair.fixable.map((r) => ({
          id: r.id, to: r.to, why: r.decision.why,
          our_record_of_the_replacement: r.decision.replacementVerdict
            || 'no record — the provider names it, we do not hold it',
          places: r.edits.map((e) => ({ file: e.file, line: e.line,
            column: e.column })),
          places_not_rewritten: r.skipped.map((s) => ({ file: s.hit.file,
            line: s.hit.line, reason: s.reason, why: s.why })),
        })),
        declined: repair.declined.map((d) => ({
          id: d.id, reason: d.decision.reason, why: d.decision.why,
          replacement_named: d.decision.named,
          places: d.hits.map((h) => ({ file: h.file, line: h.line })),
        })),
      } : undefined,
      watch_these: watch || undefined,
      asset_page: data.asset_page,
    }, null, 1));
  } else {
    const show = opts.quiet
      ? result.findings.filter((f) => f.verdict !== 'live')
      : result.findings;
    if (!show.length) {
      console.log(`No pinned model id in ${result.filesScanned} files matched`
        + ` a record in ${data.asset} (${data.models.length} records, built`
        + ` ${data.built}).`);
    }
    for (const f of show) {
      console.log('');
      const isDue = due.indexOf(f) >= 0;
      console.log(`${f.id} — ${isDue ? 'DUE' : STATE_WORD[f.verdict]}`
        + (f.records.length > 1
          ? ` (${f.records.length} platforms hold this id)` : ''));
      if (f.calls_still_succeed) console.log(`  ${routedLine(f)}`);
      if (f.soonest) console.log(`  ${deadlineLine(f)}`);
      console.log(`  ${registryLine(f.id)}`);
      for (const h of f.hits.slice(0, 10)) {
        console.log(`  ${h.file}:${h.line}:${h.column}  ${h.text}`);
      }
      if (f.hits.length > 10) {
        console.log(`  … and ${f.hits.length - 10} more places`);
      }
      f.records.forEach((r) => printRecord(r, opts));
    }
    console.log('');
    console.log(`${result.findings.length} pinned model id(s) in `
      + `${result.filesScanned} files: ${gone.length} shut down, `
      + `${partial.length} shut down on some platforms, `
      + `${notice.length} deprecated, ${dated.length} dated but still `
      + `served.`);
    if (opts.within != null) {
      console.log(due.length
        ? `${due.length} of them stop answering somewhere within `
          + `${opts.within} days: `
          + due.map((f) => `${f.id} (${f.days_left}d)`).join(', ') + '.'
        : `None of them has a shutdown date inside the next ${opts.within} `
          + 'days, on any platform we hold a record for.');
    }
    if (liveReport) {
      live.summaryLines(liveReport, data.built).forEach((l) => console.log(l));
    }
    if (stale) console.log(stale);
    if (!opts.quiet) watchLines(watch).forEach((l) => console.log(l));
    if (repair) printRepair(repair, applied, opts);
  }

  // A routed id still fails the run: the verdict answers "may I pin this", and
  // the answer is no. What changed in 0.11.6 is that the report no longer says
  // the call has stopped working, because it has not.
  if (opts.write) {
    if (leftInPlace) return 1;
    if (due.length) return 1;
    if (opts.strict && partial.length) return 1;
    return 0;
  }
  if (gone.length) return 1;
  if (due.length) return 1;
  if (opts.strict && partial.length) return 1;
  return 0;
}

/** The repair, in words: what would be or was rewritten, and what was not. */
function printRepair(repair, applied, opts) {
  console.log('');
  if (!repair.fixable.length && !repair.declined.length) {
    console.log('Nothing to repair: no pinned id in this scan has been shut '
      + 'down everywhere.');
    return;
  }
  for (const r of repair.fixable) {
    const verb = applied ? 'rewritten to' : 'can be rewritten to';
    console.log(`${r.id} ${verb} ${r.to}`);
    console.log(`    ${r.decision.why}`);
    const tv = r.decision.replacementVerdict;
    console.log('    our records on ' + r.to + ': '
      + (tv === null
        ? 'none — the provider names it, we hold no record of it, and '
          + 'absence here is not evidence it is supported'
        : (STATE_WORD[tv] || tv)));
    for (const e of r.edits) {
      console.log(`  ${applied ? 'wrote' : 'would write'} `
        + `${e.file}:${e.line}:${e.column}  ${e.from} -> ${e.to}`);
    }
    for (const s of r.skipped) {
      console.log(`  left alone ${s.hit.file}:${s.hit.line}  ${s.why}`);
    }
    for (const rec of r.records) {
      console.log(`    the page that names it: ${rec.source}`);
      console.log(`    our record: ${rec.page}  last checked `
        + `${rec.last_checked}`);
    }
  }
  for (const d of repair.declined) {
    console.log(`${d.id} — SHUT DOWN and NOT repaired: ${d.decision.why}`);
    for (const h of d.hits.slice(0, 10)) {
      console.log(`  ${h.file}:${h.line}:${h.column}  ${h.text}`);
    }
  }
  if (applied) {
    for (const f of applied.failed) {
      console.log(`could not write: ${f.why}`);
    }
    console.log('');
    console.log(`${applied.editsApplied} pin(s) rewritten in `
      + `${applied.written.length} file(s); ${repair.declined.length} dead `
      + `pin(s) left in place with the reason above.`);
  } else {
    console.log('');
    console.log(`${repair.editCount} pin(s) in `
      + `${repair.byFile.length} file(s) can be repaired this way `
      + `(--write applies it); ${repair.declined.length} dead pin(s) cannot `
      + 'be, for the reasons above. Nothing has been changed.');
  }
}

// main is async since --live: a rejection must not become a silent exit 0,
// because a checker that passes when it failed is the one failure that cannot
// be noticed.
main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (err) => {
  console.error(`model-pin-check failed: ${(err && err.stack) || err}`);
  process.exitCode = 2;
});
