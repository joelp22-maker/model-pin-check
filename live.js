'use strict';
/**
 * `--live`: read today's dates from the registry instead of this copy's.
 *
 * Why this exists. Every date this package prints by default came out of
 * `data.json`, which was frozen the day the release was built. That is fine
 * for a week and a lie after a quarter: the line `last checked 2026-12-03`
 * reads as "we looked three days ago" when the truth is "the copy you
 * installed was built on a day when we had looked three days before that". A
 * provider that publishes a new retirement date the day after a release is
 * invisible to every install until someone upgrades, and nobody upgrades a
 * check that keeps passing.
 *
 * So `--live` asks `https://referencesource.org/models/<id>.json` for the ids
 * the scan actually found — one small document each, never the 700 kB
 * registry — and prints what is true today, with days-left counted today
 * rather than at build time. The ids come from the user's own files, so the
 * request tells the registry nothing it would not learn from a visit to the
 * record page.
 *
 * Three rules keep live mode from being less careful than offline mode, and
 * they are the same three the Python twin's `live.py` states at length:
 *
 *   1. A failed fetch is said, not swallowed. An id whose request failed keeps
 *      its bundled answer and is named in the output as bundled. A run with no
 *      network degrades to exactly the offline answer and says so.
 *   2. An ambiguous date keeps both readings. The registry publishes no ISO
 *      date for one the provider prints as `11/3/2026`, because it reads two
 *      ways; the bundled copy holds both and `--within` uses the earlier so a
 *      warning cannot arrive after the shutdown. So each live record is paired
 *      with the bundled record for the same provider, platform and printed
 *      date, and those readings are carried across.
 *   3. What the live record does not say, this does not assert. The registry's
 *      document carries no `date_in_quote` flag and only a boolean for a value
 *      under review; both are carried from the paired bundled record, and
 *      where there is no pair the caveat is unknown rather than absent.
 *
 * `https` rather than global `fetch` on purpose: `fetch` landed in Node 18 and
 * this package's engines field says >=14, so using it would quietly break the
 * older CI images that are exactly where a frozen copy of the dates goes
 * stalest.
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');
const pkg = require('./package.json');

const ORIGIN = (process.env.MODEL_PIN_CHECK_ORIGIN
  || 'https://referencesource.org').replace(/\/+$/, '');
const TIMEOUT = Number(process.env.MODEL_PIN_CHECK_TIMEOUT || 8) * 1000;
const WORKERS = 6;
/** More ids than this and the rest keep their bundled answer, named as such. */
const MAX_FETCH = 200;
const UA = `model-pin-check/${pkg.version} (+${ORIGIN}/models/)`;

/**
 * A model id as one path segment. Ids hold slashes
 * (`Alibaba-NLP/gte-modernbert-base`), colons
 * (`anthropic.claude-opus-4-5-20251101-v1:0`) and `@`
 * (`textembedding-gecko@003`), so every one of them is percent-encoded.
 */
function quoted(id) {
  return encodeURIComponent(String(id));
}

function pageUrl(id) { return `${ORIGIN}/models/${quoted(id)}/`; }
function jsonUrl(id) { return `${ORIGIN}/models/${quoted(id)}.json`; }
function badgeUrl(id) { return `${ORIGIN}/models/${quoted(id)}/badge.svg`; }

// The watchlist takes at most this many ids in one address (MAX_IDS in the
// site's functions/models/_watch.js).
const WATCH_MAX = 60;

/**
 * One address for a whole list of ids: /models/watch/?ids=a,b,c.
 *
 * A scan answers "what do I pin, and when does it stop" on the day it runs.
 * The dates move afterwards, and the reader should not have to re-run a
 * scanner to find out. The site already answers for a list held in the query
 * string -- a page, the same list as JSON a build step can poll, and as an
 * Atom feed a reader polls -- so the scan hands the reader that address,
 * already filled in with the ids it found. Nothing is sent by building it.
 */
function watchUrls(ids) {
  const all = [];
  for (const id of ids) if (all.indexOf(id) < 0) all.push(id);
  const kept = all.slice(0, WATCH_MAX);
  if (!kept.length) return null;
  const q = kept.map(quoted).join(',');
  return {
    ids: kept.length, of: all.length,
    page: `${ORIGIN}/models/watch/?ids=${q}`,
    json: `${ORIGIN}/models/watch.json?ids=${q}`,
    feed: `${ORIGIN}/models/watch.xml?ids=${q}`,
  };
}

/**
 * One id. Always resolves; never rejects.
 *
 * Redirects are followed, up to `hops`. `https.get` does not follow them and
 * Python's `urllib` does, which is how this was found: the registry answers
 * `/models/DeepSeek-V3.1.json` with a 301 to the canonical casing, so the
 * Python twin read it live and this one reported "HTTP 301" and silently fell
 * back to the bundled date for every id whose casing is not already canonical.
 * Only a redirect to the same origin is followed: a checker that would read
 * its dates from wherever an answer sends it is not a checker.
 */
function fetchOne(id, timeout, hops) {
  return fetchUrl(jsonUrl(id), id, timeout, hops == null ? 3 : hops);
}

function fetchUrl(url, id, timeout, hops) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return finish({ id, ok: false, error: `bad registry address: ${url}` });
    }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(url, {
      headers: { Accept: 'application/json', 'User-Agent': UA },
      timeout: timeout || TIMEOUT,
    }, (res) => {
      // 404 is a real answer: we hold no record under that id. It is not a
      // failed fetch, and it must not replace a bundled record that exists.
      if (res.statusCode === 404) {
        res.resume();
        return finish({
          id, ok: false, status: 404,
          error: `the registry holds no record under "${id}"`,
        });
      }
      if (res.statusCode >= 301 && res.statusCode <= 308
          && res.headers.location) {
        res.resume();
        if (hops <= 0) {
          return finish({ id, ok: false, status: res.statusCode,
            error: `too many redirects from ${url}` });
        }
        let to;
        try {
          to = new URL(res.headers.location, url);
        } catch (e) {
          return finish({ id, ok: false, status: res.statusCode,
            error: `unreadable redirect from ${url}` });
        }
        if (to.origin !== new URL(ORIGIN).origin) {
          return finish({ id, ok: false, status: res.statusCode,
            error: `${url} redirected off ${ORIGIN}, which is not followed` });
        }
        return fetchUrl(to.href, id, timeout, hops - 1).then(finish);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return finish({
          id, ok: false, status: res.statusCode,
          error: `HTTP ${res.statusCode} from ${url}`,
        });
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (body.length < 400000) body += c;
      });
      res.on('end', () => {
        let doc;
        try {
          doc = JSON.parse(body);
        } catch (e) {
          return finish({
            id, ok: false,
            error: `${url} did not answer with JSON`,
          });
        }
        if (!doc || typeof doc !== 'object' || !Array.isArray(doc.records)) {
          return finish({
            id, ok: false,
            error: `${url} did not answer with a model document`,
          });
        }
        finish({ id, ok: true, doc });
      });
      res.on('error', (e) => finish({ id, ok: false, error: String(e) }));
    });
    req.on('timeout', () => {
      req.destroy();
      finish({ id, ok: false, error: `no answer from ${u.host} in time` });
    });
    req.on('error', (e) => finish({ id, ok: false, error: String(e) }));
  });
}

/** Every id, bounded concurrency. Resolves to { id: result }. */
async function fetchMany(ids, opts) {
  const list = Array.from(new Set(Array.from(ids))).slice(0, MAX_FETCH);
  const out = {};
  if (!list.length) return out;
  const timeout = (opts && opts.timeout) || TIMEOUT;
  const workers = Math.max(1, Math.min((opts && opts.workers) || WORKERS,
    list.length));
  let next = 0;
  async function run() {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= list.length) return;
      out[list[i]] = await fetchOne(list[i], timeout);
    }
  }
  await Promise.all(Array.from({ length: workers }, run));
  return out;
}

function key(provider, platform, printed) {
  return [provider, platform, printed]
    .map((p) => String(p == null ? '' : p).trim().toLowerCase()).join('|');
}

function pairIndex(bundled) {
  const idx = new Map();
  for (const r of bundled || []) {
    const k = key(r.provider, r.platform_scope, r.shutdown_date);
    if (!idx.has(k)) idx.set(k, r);
  }
  return idx;
}

/** One live record in the shape the rest of this package reads. */
function asRecord(live, modelId, idx) {
  const printed = String(live.shutdown_printed || '').trim();
  const iso = String(live.shutdown || '').trim();
  const paired = idx.get(key(live.provider, live.platform, printed || iso));
  const out = {
    model_id: live.id || modelId,
    provider: live.provider || '',
    platform_scope: live.platform || '',
    lifecycle_status: live.status || '',
    replacement_model: live.replacement || '',
    source: live.source || '',
    source_quote: live.quote || '',
    page: live.record || pageUrl(modelId),
    last_checked: live.checked || '',
    state: live.state || '',
    from_live: true,
    shutdown_date: printed || iso,
  };
  // The registry's note on a record whose row does not print its own id.
  if (live.note) out.id_note = String(live.note);
  if (out.page.charAt(0) === '/') out.page = ORIGIN + out.page;
  if (iso) {
    out.shutdown_date_iso = iso;
    out.shutdown_date_iso_latest = iso;
    out.shutdown_date_ambiguous = false;
  } else if (paired && paired.shutdown_date_iso) {
    // Rule 2: the registry prints no ISO date for one that reads two ways.
    out.shutdown_date_iso = paired.shutdown_date_iso;
    out.shutdown_date_iso_latest = paired.shutdown_date_iso_latest;
    out.shutdown_date_ambiguous = !!paired.shutdown_date_ambiguous;
    out.readings_from_bundle = true;
  } else {
    out.shutdown_date_ambiguous = !!printed;
  }
  // Rule 3: carried when paired, declared unknown when not.
  if (paired && Object.prototype.hasOwnProperty.call(paired, 'date_in_quote')) {
    out.date_in_quote = paired.date_in_quote;
  } else {
    out.date_in_quote_unknown = true;
  }
  if (live.under_review) {
    if (paired && paired.under_review) out.under_review = paired.under_review;
    else out.under_review_live = true;
  }
  return out;
}

/**
 * Replace each finding's records with the live ones. Mutates `findings`.
 * `deps` carries the pure functions from index.js so this module holds no
 * second copy of the verdict rules.
 */
function applyTo(findings, liveMap, today, deps) {
  const { verdict, soonest, soonestWhere } = deps;
  const readLive = [];
  const kept = [];
  let asOf = null;
  for (const f of findings) {
    const got = liveMap[f.id];
    if (!got || !got.ok) {
      kept.push({ id: f.id, why: (got && got.error) || 'not looked up' });
      f.source_of_dates = 'bundled';
      continue;
    }
    asOf = asOf || got.doc.as_of || null;
    const idx = pairIndex(f.records);
    const recs = (got.doc.records || []).map((r) => asRecord(r, f.id, idx));
    if (!recs.length) {
      kept.push({ id: f.id, why: 'the registry document held no record' });
      f.source_of_dates = 'bundled';
      continue;
    }
    f.records = recs;
    f.verdict = verdict(recs);
    const s = soonest(recs, today);
    f.soonest = s;
    f.days_left = s ? s.days_left : null;
    f.soonest_where = soonestWhere(s);
    f.source_of_dates = 'live';
    f.registry_page = pageUrl(f.id);
    readLive.push(f.id);
  }
  const order = {
    gone: 0, gone_somewhere: 1, on_notice: 2, dated: 3, live: 4,
  };
  findings.sort((a, b) => {
    const d = (order[a.verdict] == null ? 9 : order[a.verdict])
      - (order[b.verdict] == null ? 9 : order[b.verdict]);
    if (d) return d;
    const an = a.days_left == null ? 1 : 0;
    const bn = b.days_left == null ? 1 : 0;
    if (an !== bn) return an - bn;
    const al = a.days_left == null ? 0 : a.days_left;
    const bl = b.days_left == null ? 0 : b.days_left;
    if (al !== bl) return al - bl;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });
  return {
    origin: ORIGIN, as_of: asOf, read_live: readLive, kept_bundled: kept,
  };
}

/** What a reader must be told about where the dates came from. */
function summaryLines(report, built) {
  const out = [];
  const n = report.read_live.length;
  const k = report.kept_bundled.length;
  if (n) {
    const when = report.as_of ? `, as of ${report.as_of}` : '';
    out.push(`Dates for ${n} id(s) were read live from ${report.origin}`
      + `/models/${when}; days left are counted today, not when this copy `
      + 'was built.');
  }
  if (k) {
    out.push(`${k} id(s) kept the answer bundled with this copy (built `
      + `${built}) — the live lookup did not settle them:`);
    for (const item of report.kept_bundled.slice(0, 10)) {
      out.push(`  ${item.id}: ${item.why}`);
    }
    if (k > 10) out.push(`  … and ${k - 10} more`);
  }
  if (n === 0 && k) {
    out.push('Nothing was read live, so this run says exactly what it would '
      + 'have said without --live. It is not a newer answer.');
  }
  return out;
}

module.exports = {
  ORIGIN, MAX_FETCH, quoted, pageUrl, jsonUrl, badgeUrl, WATCH_MAX, watchUrls,
  fetchOne, fetchMany, asRecord, applyTo, summaryLines,
};
