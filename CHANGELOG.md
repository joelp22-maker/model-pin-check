# model-pin-check — release notes

`model-pin-check` is published twice from one folder: to **npm** (`npx
model-pin-check`) and to **PyPI** (`pip install model-pin-check`). Both copies
read the same data file, built from the same records by the same program, so
they give the same verdicts.

From 0.6.0 the two copies share **one version number**, taken from the newest
entry in this file and written into both manifests by the builder. Before
0.6.0 the two numbers were typed by hand and drifted apart; the section at the
bottom says which npm number went out with which PyPI number, so a release
either registry still serves can be read.

## The two copies, and the one thing only npm does

Everything else is the same in both copies — the records, the scanner, the
verdicts, the exit codes, `--json`, `--model`, `--include-docs`, `--strict`,
`--quiet`, `--full-quote`, `--within`, and from 0.8.0 `--live`, which both
copies answer identically on the same registry document (held by
`ops/model-pin-check-live-selftest.py`, part D).

* **`--fix` and `--write` are npm only.** The repair half — rewrite a dead pin
  to the successor the provider itself names — arrived in npm 0.2.0 and has
  never been ported to Python. The Python copy does not ignore the flags: it
  exits 2 and says where the repair lives, because silently doing nothing to
  somebody's code would be worse than refusing. A wrong rewrite edits your
  files, so the port waits for its own tests rather than a hurried copy.


That is the whole difference, and it is the reason npm's number used to run
ahead: npm had two releases before the Python copy existed, one of them
`--fix`. A shared version number is a release number for the pair; it does not
claim the two copies accept the same flags. This section does.

## 0.12.0 — 2027-01-01

**`--ids` and `--stdin`: check a pinned model list that is data, not a file.**
**In both copies.** npm shipped first and the Python copy followed in the same
hour; `ops/pypi-model-pin-check-selftest.py` holds the check that the two give
the same counts, the same verdicts and the same exit code for the same list.

Everything this tool could do before assumed the ids were written in your code.
Plenty of them are not. People running model calls for several clients keep a
pinned list in Postgres, in a Google Sheet, or in one workflow variable — and a
price table is already a JSON object keyed by model id. Asked on
`community.n8n.io` (t/334872, 528 views, 28 replies), two builders named the
same gap independently: *"if a provider changes the price of a pinned model, my
numbers stay wrong until I update it. A weekly check of the table against the
pricing pages is what I would add"*, and a wish for that check *"without
scraping 20+ docs pages by hand"*.

Before this release, piping such a list in did something worse than refusing
it: `cat price_table.json | npx model-pin-check --json` ignored stdin, scanned
the current directory instead, and exited 0. The caller got a confident answer
about a different question, and exit 0 reads as "your pins are fine".

```
$ cat price_table.json | npx model-pin-check --stdin --json
```

* `--ids a,b,c` — look up ids given on the command line, read no files.
* `--stdin` — read them from standard input. Four shapes, because the caller
  should not have to reshape their own table to ask about it: one id per line,
  a comma-separated line, a JSON array, a JSON array of rows
  (`[{"model_id": ...}]`, what a database or sheet export looks like), or a
  JSON object keyed by model id. Only keys are read, never values — some of a
  price table's numbers would otherwise parse as ids.
* **An id we hold no record for is listed back, not dropped.** The caller
  handed it to us, so saying nothing would read as "fine". It is reported as
  `no_record_for` with the note that this is *not in our records*, not *still
  supported* — and unknown ids alone exit 0, because not knowing is not a
  verdict.
* Three refusals, all guarding the same mistake — answering about something
  other than what was asked: a list together with a path to scan (exit 2), a
  list with `--fix`/`--write`, which rewrite files a list does not have (exit
  2), and empty stdin, which must not become "nothing is wrong" (exit 2).
* Exit codes match a scan: 1 if any id is shut down everywhere or is due inside
  `--within`, 1 on `--strict` for gone-on-some-platforms, else 0.

Unparseable JSON falls back to a plain list rather than being refused: a
half-written file is still worth answering. 18 assertions added to the npm test
and 15 checks to `ops/pypi-model-pin-check-selftest.py` (81 total), two of which
run the same list through both copies and require the same counts, the same
verdicts and the same exit code.

## 0.11.6 — 2026-12-31

**A model the provider ended by routing it is no longer reported as a call that
has stopped working.** Thirteen records across Google's Gemini API, Databricks
and Together AI print `Redirected`, and the providers say in the same breath
what that means. Google: "`gemini-3.5-flash` is deprecated and no longer
available in Google AI Studio. The endpoint stays active and automatically
routes API requests to `gemini-3.6-flash`." Databricks: "Starting November 19,
2026, API calls to Gemini 3.6 Flash will be automatically redirected to Gemini
3.8 Flash. The pricing for both models is identical." Until today the scan put
`SHUT DOWN` against such an id and said nothing more, which sent a reader to
repair a call that answers.

**The verdict and the exit status have not changed, and that is deliberate.**
A routed id is still a pin to repair: the provider has stopped serving the model
you named, you are getting another one, and on `gemini-3.5-flash` Google names
three breaking API changes the routing introduces. It stays in the gone family
and still exits `1`. A verdict of its own would read as "not gone" to every
program already written against this one — the same call the line that owns our
agent-facing tool made on 30 December, which keeps `shut_down` for a routed id
and says the rest in fields beside it. Two of our things must not answer the
same question differently.

What is new is what the report says next to the verdict:

- A line in words: *your call to this id still gets an answer: the provider has
  not switched the endpoint off, it routes the request to `X` instead. You are
  no longer getting the model you pinned.*
- `--json` carries **`calls_still_succeed`** and **`answered_instead_by`** on
  the finding, and `counts.gone_but_still_answering` on the scan, under the
  same names our agent-facing tool uses.
- One platform that really switched the id off withdraws all of that: the call
  does fail there, so neither field is set.
- Where two platforms route the same id to different models, nothing is named
  rather than one of them guessed at.

The data behind it moved too, because Google rewrote these rows this week: six
ids that the file called `Shut down` or `Retired` with no successor now carry
Google's own word and the id it routes to — `gemini-2.5-flash` to
`gemini-3.5-flash-lite`, `gemini-2.5-pro` and `gemini-3.7-flash` to
`gemini-3.8-flash`, `gemini-4-argon` to `gemini-4-carbon`,
`gemini-embedding-2-preview` to `gemini-embedding-2`. Two ids that answered
`unknown` now answer at all, so a pin on either is reported instead of passing
in silence; `codestral-2508` on Mistral moves from `on_notice` to `gone`.

## 0.11.5 — 2026-12-30

README only, and only where it had gone stale against the data file beside it. Two
sentences still counted 1,137 records: 634 of them carrying a replacement and 108 sharing
an id with another record. The file holds 1,442 records, 777 carry a replacement and 343
share an id. No data, rule or verdict changed.

## 0.11.4 — 2026-12-30

Data only. **Microsoft has withdrawn the retirement dates it printed for three
Claude models on Foundry, and this release stops asserting them.**

`claude-opus-4-6`, `claude-sonnet-4-6` and `claude-haiku-4-5` shipped as
`state: dated` with shutdown dates of 2027-02-02, 2027-02-10 and 2027-02-22 and
a named replacement, all attributed to Microsoft's model retirement schedule.
That page, read live on 30 December 2026 (its own "updated" stamp is 16
December), now prints an em-dash in the Retirement date column for every
Anthropic row: `| claude-opus-4-6 | 1 | GA | — | — |`. The three rows are now
`GA`, `state: live`, with no date and no replacement, each quoting the row as it
now reads. A pin on one of these ids therefore answers "no shutdown date in our
records for this host", which is not the same as "supported": `claude-haiku-4-5`
under Anthropic's own dated id `claude-haiku-4-5-20251001` is a separate row
with its own wording, and `earliest_announced_shutdown` is still the figure to
carry into a decision.

26 values moved in all, over 1,442 rows and 24 providers; the rest are
`last_checked` dates from the 26 December re-check.

## 0.11.3 — 2026-12-22

Data only, and npm catches up with the README fix 0.11.2 made on PyPI alone.

- **Four Azure rows now quote the copy we can actually read.** `gpt-live-1`,
  `gpt-realtime-1.5`, `gpt-realtime-2.1` and `gpt-realtime-2.1-mini` cited
  `learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-retirement-schedule`,
  which refuses an automated reader; the records were re-checked on 21 December
  against the Internet Archive's saved copy of that page, and the four rows now
  carry that address and the passage as it reads there. No id, date, status or
  replacement changed in any of the four.
- **Six Anthropic rows carry an `under_review` note** on `platform_scope`,
  where the published record and the latest reading of the vendor's page name
  a different set of platforms. The dates and verdicts those rows answer with
  are unaffected.
- The npm copy was left at 0.11.1 while PyPI went to 0.11.2, so the two were
  out of step for a day. Both are 0.11.3.

## 0.11.2 — 2026-12-21 (PyPI only)

README only, and it was wrong in a way that wasted a reader's time. The
`pre-commit` section named `repo: https://github.com/referencesource/model-pin-check`
at `rev: v0.1.0`. There is no such repository and no such tag, and this package
ships no `.pre-commit-hooks.yaml`, so anyone who copied that block got
"repository not found" from pre-commit. It now shows the local-hook form, which
installs this package from its registry and runs the command, and says plainly
that the package carries no hook definition of its own. This entry was written
after the fact: the release was made from the Python copy's own changelog, so
the shared file — the one the builder reads for the version number — did not
carry it, and the next rebuild pulled both manifests back to 0.11.1.

## 0.11.1 — 2026-12-19

Data only. The copy published on 8 December has been answering from the records
as they stood that day, and the records moved under it.

- **21 shutdown dates changed** and **15 verdicts changed** across the 1,328 rows
  the 0.11.0 file held, and 45 rows were added (1,370 now). Some of the moves are
  large enough to matter to a build: Microsoft pushed five Cohere rows on Azure
  from January and February 2027 to 10 August 2027, and Google's three TTS
  previews from 18 December 2026 to 30 January 2027 — a checker that still held
  the old dates would have failed a build for a model that is still answering.
- No rule, option or output changed. `node test.js` and the two gates
  (`ops/model-pin-check-selftest.py`, `ops/pypi-model-pin-check-selftest.py`)
  pass against this file.

## 0.11.0 — 2026-12-08

**A scan now ends with one address that holds the ids it found, so the next
change of date reaches you without running the scan again.**

```
Dates move after a scan. One address for these 4 ids: https://referencesource.org/models/watch/?ids=gpt-4o,claude-opus-4-5-20251101,whisper-1,gpt-5.1
```

A scan is true on the day it runs. Until now the only way to hear that a
provider had moved a date, or given one to a model that had none, was to run
the scan again or put it in CI. The address is a page listing each id's
shutdown date on every platform; the same list is at `watch.json` (it answers
`304` when nothing has changed, so a nightly job can poll it) and at
`watch.xml` as an Atom feed. The list is in the address itself: no account, and
nothing is sent by printing it.

An id already shut down everywhere is left out, since nothing about it can
change. `--quiet` prints no such line. `--json` carries the three addresses as
`watch_these`. The address takes up to 60 ids, and a scan that found more says
how many it kept. The same change is in both copies, and
`ops/model-pin-check-watch-selftest.py` holds them to the same line.

## 0.10.1 — 2026-12-08

**The line under a verdict names the model's own maker when two platforms
share the nearest date.** For `gpt-4o` in a call to OpenAI, 0.10.0 printed
"stops answering in 37 days on Microsoft Azure / Foundry", because Azure's
oldest version of the model retires on 14 January 2027, the same day OpenAI
shuts the id down on its own API, and Azure's record happened to come first.
The date was right and the place was the wrong one to lead with. It now reads
"on OpenAI". Every platform's row is still printed underneath, and an earlier
date on any platform still wins: this breaks ties and nothing else. The same
change is in both copies. Found by running `npx model-pin-check` on a two-line
file as a stranger would.

## 0.10.0 — 2026-12-07

**If you call OpenAI's own API with `gpt-4o-mini`, `gpt-4.1` or
`gpt-4.1-mini`, upgrade: every version before this one gave you Microsoft's
date for Azure, 14 April 2027. OpenAI switches all three off on its own API on
14 January 2027, three months earlier, and `gpt-4o` with them.**

OpenAI's rows for that day name the model and its dated snapshots, and not the
bare id that most code pins:

```
| **Jan 14, 2027** | GPT-4.1 mini (`gpt-4.1-mini-2025-04-14`) | Deprecated | `gpt-6-luna` | Oct 14, 2026 |
```

So up to 0.9.0 we held an OpenAI record for `gpt-4.1-mini-2025-04-14` and none
for `gpt-4.1-mini`, and a file holding `model="gpt-4.1-mini"` matched only
Azure's row. `--within 60` exited 0 on it. (`gpt-4o` happened to print the
right day, because one of Azure's three rows for it also says 14 January.)

From 0.10.0 there is an OpenAI record for each of the four bare ids. One is
made only when OpenAI says the same thing about the bare id in two other
places: its model page gives that id as the Model ID with "Status: Deprecated"
and a default snapshot that is in the row, and its API (`GET /v1/models`, the
`shutdown_date` field OpenAI's deprecations page tells developers to read)
returns the row's date for the bare id. The quote under the verdict is still
the row, which does not print the bare id, so a `note:` line under it says so,
names the model page that does print it, and gives the API's answer and the
day we asked; `/models/<id>/` on the registry carries the same note, and
`--live` prints the registry's.

```
$ npx model-pin-check . --within 60
gpt-4.1-mini — DUE (2 platforms hold this id)
  stops answering in 38 days on OpenAI — 2027-01-14
    Microsoft Azure / Foundry — status: Deprecated   shutdown: 2027-04-14
    OpenAI — status: Deprecated   shutdown: Jan 14, 2027
      "| **Jan 14, 2027** | GPT-4.1 mini (`gpt-4.1-mini-2025-04-14`) | Deprecated | `gpt-6-luna` | Oct 14, 2026 |"
      note: OpenAI's row names the model and its dated snapshots and does not print the id gpt-4.1-mini itself; ...
```

Four records added, 1,328 in all. The `note:` line is the only change to the
output, and it appears only on those four.

## 0.9.0 — 2026-12-06

**A provider row that names several ids is now an answer under each of them.
If you pin `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3` or `o3-pro`,
upgrade: every version before this one passed your build, and OpenAI switches
all six off on its own API on 11 December 2026.**

OpenAI's deprecations table puts the bare id and the dated id in one cell:

```
| **Dec 11, 2026** | `gpt-5`, `gpt-5-2025-08-07` | Deprecated | `gpt-6.2-sol` | Jun 11, 2026 |
```

We filed that row under `gpt-5-2025-08-07`, the dated id. So up to 0.8.0 a file
holding `model="gpt-5"` matched only Microsoft's Azure row, which says 2027,
and `--within 30` exited 0 five days before the shutdown. The id we answered
for is the one almost nobody writes.

From 0.9.0 a record answers under every id in its own cell of the provider's
row. The cell is the boundary, so the replacement model — in its own column —
is never claimed to share the deprecated model's date. The ids are carried in
the data as `also_ids` on the record, and the quote printed under each verdict
is the row that names them, so you can see for yourself:

```
$ npx model-pin-check . --within 30
gpt-5 — DUE (2 platforms hold this id)
  stops answering in 5 days on OpenAI — 2026-12-11
    Microsoft Azure / Foundry — status: GA   shutdown: 2027-02-09
    OpenAI — status: Deprecated   shutdown: Dec 11, 2026
      "| **Dec 11, 2026** | `gpt-5`, `gpt-5-2025-08-07` | Deprecated | ... |"
```

18 records gained ids this way, all of them OpenAI's — it is the only provider
of the 24 that packs several ids into one cell; the rest give each id its own
row. `/models/gpt-5/` on the registry answers the same way, from the same
function. Held by `ops/model-row-ids-selftest.py`.

## 0.8.0 — 2026-12-06

**`--live`: read today's dates instead of the ones frozen into this release.**
Both copies, same flag, same exit codes.

Every date this tool printed came out of the `data.json` built on the day of
the release. That is fine for a week and misleading after a quarter, and the
line under each record made it worse rather than better:

```
our record: https://referencesource.org/...  last checked 2026-12-03
```

That reads as "we looked three days ago". What it means is "the copy you
installed was built on a day when we had looked three days before that". An
install from October printed October's answer with October's checked-date and
exited 0, and a retirement published the day after that release was invisible
to it for ever — because nobody upgrades a check that keeps passing.

```
$ npx model-pin-check --live --within 60
claude-opus-4-5-20251101 — DUE
  stops answering in 47 days on Anthropic — 2027-01-22
  today's date for this id: https://referencesource.org/models/claude-opus-4-5-20251101/
    (json: .../claude-opus-4-5-20251101.json, badge: .../badge.svg)
  app.py:3:9  FINE = "claude-opus-4-5-20251101"
...
Dates for 3 id(s) were read live from https://referencesource.org/models/, as
of 2026-12-06; days left are counted today, not when this copy was built.
```

`--live` asks `referencesource.org/models/<id>.json` for the ids the scan
actually found — one small document each, never the 700 kB registry, six at a
time — and the days-left are counted today. The ids come from your own files,
so the request tells the registry nothing a visit to the record page would
not. `--offline` is the default and is accepted explicitly so a CI step can
say it means to stay offline.

Live mode is held to being no *less* careful than offline mode by three rules
(`live.py` and `live.js` state them at length, and
`ops/model-pin-check-live-selftest.py` holds each one, 31 checks, no network):

1. **A failed lookup keeps the bundled answer and is named.** A run with no
   network prints exactly what the offline run prints and says so — it never
   reports fewer problems because a fetch failed. A 404 is a separate case
   from a dead network, and neither replaces a record the bundle holds.
2. **A date that reads two ways keeps both readings.** The registry publishes
   no single ISO date for `11/3/2026`; the bundled copy holds both readings and
   `--within` uses the earlier so a warning cannot arrive after the shutdown.
   Each live record is paired with the bundled one for the same provider,
   platform and printed date and those readings are carried across, so the
   deadline does not go quiet.
3. **What the live document does not state is not asserted.** It carries no
   `date_in_quote` flag, so for a record with no bundled pair the "the date is
   not printed in this sentence" caveat is withheld rather than printed as
   though the flag were false.

Two things live mode gets right that the frozen copy could not: a model whose
id the registry serves under another casing or namespace resolves through the
registry's alias table, so `--live` routinely finds *more* platforms for an id
than the bundle does; and a record added since the release — a new platform, or
a shutdown that has since happened — is in the answer.

**Also in this release, with no network needed:**

* **Every id the scan names now prints the one address that answers for it.**
  `today's date for this id: referencesource.org/models/<id>/`, with the JSON
  document and the README badge beside it. Every address this tool printed
  before went to a per-*record* page, which is one platform's record; nothing
  told the reader that one address answers for the id across every platform
  and counts the days on the day you ask. `--json` carries the same two
  addresses on each due id.
* **The staleness note is printed on any run whose dates came from the
  bundle**, not only on a run that used `--within`. Every run prints a
  `last checked` line, so every run that prints one should say how old the copy
  is. `--live` replaces the note, because then the dates are today's.

## 0.7.0 — 2026-12-06

**`--within <days>`: the warning before the outage instead of after it.** Both
copies, same flag, same exit codes.

Until now this tool exited 1 only once a pinned model was shut down by every
platform that served it. That is the right answer to "is this call dead", and
it is the wrong moment: by the time it fires, the call has already started
failing in production. The run that would have been useful was the one a month
earlier, and the tool had the date to give it. On the records built 2026-12-05,
140 carried a future shutdown date and 13 of those were inside 30 days —
`gpt-chat-latest` had 2 days left on Azure Foundry and `whisper` 9 — and every
one printed as "still served, with a retirement date" and exited **0**. A green
build, nine days out.

```
$ npx model-pin-check --within 30
whisper — DUE
  stops answering in 9 days on Microsoft Azure / Foundry — 2026-12-15
  src/transcribe.py:12:18  TRANSCRIBE = "whisper"
```

- `--within <days>` exits 1 when a pin stops answering on **some** platform
  inside the window. Without it nothing changes, so no existing build turns red
  on upgrade.
- The deadline line now prints under every finding that has one, window or not.
- `--json` gains `within`, `counts.due_within` and a `due[]` array; each row
  carries the days left, the platform, the places in your code, our record and
  the provider's own page, so the answer can be checked rather than trusted.
- An id already gone everywhere is reported as dead and **not** a second time
  as due, so the two failures never double-count.
- `--within` with no number, a word, a negative or a fraction exits **2**. A CI
  step written `--within $DAYS` with `DAYS` unset must not quietly become "no
  window" and pass for ever.
- A window on stale data goes green for a date published after the copy was
  built, so when the data is more than three weeks old the output says so.

**The one place this reads an ambiguous date the other way.** A date a provider
prints as `05/01/2027` reads two ways, and everywhere this tool calls a model
dead it takes the later reading so it never calls one gone early. `--within`
takes the **earlier** one, because a deadline warning that arrives after the
shutdown has failed at its only job. Same principle, opposite direction, and
the output prints what the provider actually wrote either way.

**A sorting defect fixed in the npm copy.** `dated` was missing from the
sort-order map, so `order[verdict]` was `undefined` and every comparison
touching a dated finding returned `NaN` — falsy, so the sort fell through to
the id comparison and dated ids landed among the live ones in an order that
depended on the input. The Python copy already had the key and was unaffected.
Dated findings now rank between on-notice and live, nearest deadline first.

The GitHub Action
[joelp22-maker/model-retirement-check](https://github.com/joelp22-maker/model-retirement-check)
has asked this with its `days:` input for a while; `--within` is the same
question for anyone not on GitHub Actions — GitLab, Jenkins, a Makefile, a
pre-commit hook, an agent — and the README no longer calls it the part this
command does not do.

## 0.6.3 — 2026-12-03

Two things, and the second is the one to read if you pin this package: the
README now names the GitHub Action that asks this question on every pull
request, and **eleven values a reader of 0.6.2 is holding have changed.**
Nothing in the code changed. The data file is this tree's build, dated
`2026-12-02` in the file itself; 0.6.2 shipped the build of 2026-11-25.

**The eleven values, each against what 0.6.2 published.** None of these is a
repair of a mistake of ours: each is the provider's own page saying something
different from what it said on 2026-11-25, and each record below carries that
page's quote and the date it was last confirmed. `0.6.2 and every release
before it hold the left-hand column`, so if you read any of these out of
`--json` and planned round it, this is the row to look at.

| id | field | 0.6.2 said | 0.6.3 says | last confirmed | record |
| --- | --- | --- | --- | --- | --- |
| `claude-sonnet-4-5` | lifecycle_status | Deprecated | Shut down | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/claude-sonnet-4-5-3/> |
| `gemini-embedding-2-preview` | shutdown_date | August 10, 2026 | November 6, 2026 | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/embedding-2-preview/> |
| `gemini-embedding-2-preview` | replacement_model | gemini-embedding-2 | none | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/embedding-2-preview/> |
| `gemini-2.5-flash` | lifecycle_status | Deprecated | Shut down | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/gemini-2-5-flash-2/> |
| `gemini-2.5-pro` | lifecycle_status | Deprecated | Shut down | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/gemini-2-5-pro-2/> |
| `gemini-omni-1.1-flash` | lifecycle_status | none | Deprecated | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/gemini-omni-1-1-flash/> |
| `gemini-omni-1.1-flash` | shutdown_date | No shutdown date announced | December 3, 2026 | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/gemini-omni-1-1-flash/> |
| `grok-4` | shutdown_date | 2027-01-31 | 2027-02-03 | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/grok-4/> |
| `grok-code-fast-1` | shutdown_date | 2027-01-31 | 2027-02-03 | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/grok-code-fast-1-2/> |
| `thinkingmachines/Inkling` | shutdown_date | 2026-11-06 | 2026-12-09 | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/thinkingmachines-inkling/> |
| `thinkingmachines/Inkling` | replacement_model | meta-models/Muse-Spark-Open-816B-A42B | thinkingmachines/Inkling-2-Small | 2026-11-30 | <https://referencesource.org/ai-model-deprecation-and-retirement/thinkingmachines-inkling/> |

Four of them change a verdict rather than a date: `claude-sonnet-4-5`,
`gemini-2.5-flash` and `gemini-2.5-pro` read `Deprecated` in 0.6.2 and read
`SHUT DOWN` here because the date each provider's page prints has since
passed, and `gemini-omni-1.1-flash` was not deprecated at all in 0.6.2 and now
carries a shutdown date of December 3, 2026. The limit behind the first three
is the one 0.6.2's notes already stated and this release does not fix: the
verdict is computed when the data file is built, not when you run the tool, so
a date that passes after a release still reads `deprecated` until the next one.

**Why a release for a README.** npm and PyPI serve the README of the published
version, so a line added in our tree reaches nobody until a publish. The
Action `joelp22-maker/model-retirement-check` has been public since
2026-09-08, and until 2026-12-03 nothing we publish pointed at it — not this
README, and not one of the 1,100 pages of the dataset both programs read.
Readers of this package are the people who already have the problem it solves,
and the Action does the one thing this command cannot: it fails the build on a
model that retires within the next N days, not only on one already gone.

Two routes to it did already exist, and are recorded here because an earlier
draft of this note said they did not: on 2026-12-03 the GitHub Marketplace
page for the Action answered (with a control URL that 404s), Marketplace's own
search for "model retirement check" returned it among three Actions, and the
repository carried a description, a homepage and twelve topics. How long any
of that has been true is not readable from outside.

The Action is a separate program, not a wrapper round this one. It reads the
same records.

## 0.6.2 — 2026-11-25

**29 values in this package were wrong, and they are corrected here. Every
release from 0.2.0 onwards shipped all 29; if you are pinned to 0.6.1 or
earlier, upgrade — those versions are superseded.** Five of the twenty-nine
changed this tool's verdict and not just a date: it answered `shut down` for
models the provider's own page still lists as served, and a CI job that failed
on one of those lines failed for nothing.

Nothing in the code changed except one new notice, described at the end of this
entry. The data file is rebuilt from the records, each of which was corrected by
re-reading the provider's own page on the date in the last column; every
corrected value is quoted on its record page from the row it was read out of.

### The five that changed a verdict

These are the ones to look at first, because the error pointed the dangerous
way: towards calling a live model dead.

* **`gemini-3.6-flash`** was shipped with a shutdown date of **November 19,
  2026** — a date in the past — against Google's **January 28, 2027**. The
  verdict went from `shut down` to `dated but still served`. The replacement it
  names also moved, `gemini-3.8-flash` to **gemini-4-hydrogen**.
* **`gpt-4o-transcribe`**, **`gpt-4o-mini-transcribe`** and
  **`gpt-4o-mini-tts`** were all shipped as retired on **2026-10-15** against
  **2027-02-26**, **2027-01-20** and **2027-01-20**. All three went from `shut
  down` to `dated but still served`.
* **`Llama-4-Maverick-17B-128E-Instruct-FP8`** was shipped as retired on
  **2026-11-19** against **2027-02-03** — `shut down` to `dated but still
  served`.

One more changed verdict in the other direction, which is the kind this tool
exists to catch: **`claude-opus-4-5-20251101`** was shipped as `Active` with
"Not sooner than November 24, 2026" and is now **Deprecated** with a shutdown
of **January 22, 2027**, naming **claude-opus-5-5** as its replacement. A reader
on 0.6.1 was told a deprecated model was fine.

### Every corrected value, with the date we found it

| model id | field | 0.6.1 shipped | this release ships | found |
| --- | --- | --- | --- | --- |
| `gpt-4o-mini-transcribe` | shutdown_date | 2026-10-15 | **2027-01-20** | 2026-11-20 |
| `gpt-4o-mini-tts` | shutdown_date | 2026-10-15 | **2027-01-20** | 2026-11-20 |
| `gpt-4o-transcribe` | shutdown_date | 2026-10-15 | **2027-02-26** | 2026-11-20 |
| `gpt-chat-latest` | shutdown_date | 2027-05-18 | **2027-02-02** | 2026-11-20 |
| `gpt-image-1` | shutdown_date | 2026-10-23 | **2026-10-28** | 2026-11-20 |
| `gpt-realtime-2.1` | shutdown_date | 2027-06-25 | **2027-07-31** | 2026-11-20 |
| `gpt-realtime-2.1-mini` | shutdown_date | 2027-06-25 | **2027-07-31** | 2026-11-20 |
| `gpt-realtime-mini` | shutdown_date | 2026-12-15 | **2027-06-15** | 2026-11-20 |
| `Cohere-rerank-v4.0-fast` | shutdown_date | 2027-09-13 | **2027-09-14** | 2026-11-22 |
| `Cohere-rerank-v4.0-pro` | shutdown_date | 2027-09-13 | **2027-09-14** | 2026-11-22 |
| `DeepSeek-V3.2` | shutdown_date | 2027-11-01 | **2027-11-02** | 2026-11-22 |
| `DeepSeek-V4-Flash` | shutdown_date | 2028-02-20 | **2028-02-22** | 2026-11-22 |
| `DeepSeek-V4-Pro` | shutdown_date | 2028-02-20 | **2028-02-22** | 2026-11-22 |
| `MAI-Image-2.5` | shutdown_date | 2026-10-01 | **2026-11-24** | 2026-11-22 |
| `MAI-Image-2.5-Flash` | shutdown_date | 2026-10-01 | **2026-11-24** | 2026-11-22 |
| `MAI-Image-2.5-Pro` | shutdown_date | 2026-10-01 | **2026-11-24** | 2026-11-22 |
| `MAI-Image-2e` | shutdown_date | 2026-08-15 | **2026-08-28** | 2026-11-22 |
| `claude-fable-5` | shutdown_date | 2027-12-05 | **2027-12-07** | 2026-11-22 |
| `claude-fable-5-1` | shutdown_date | 2027-12-05 | **2027-12-07** | 2026-11-22 |
| `claude-mythos-5-1` | shutdown_date | 2027-09-01 | **2027-12-07** | 2026-11-22 |
| `gemini-3.6-flash` | shutdown_date | November 19, 2026 | **January 28, 2027** | 2026-11-22 |
| `gemini-3.6-flash` | replacement_model | gemini-3.8-flash | **gemini-4-hydrogen** | 2026-11-23 |
| `gemini-3.7-flash` | replacement_model | gemini-3.8-flash | **gemini-4-hydrogen** | 2026-11-23 |
| `claude-opus-4-5-20251101` | lifecycle_status | Active | **Deprecated** | 2026-11-25 |
| `claude-opus-4-5-20251101` | shutdown_date | Not sooner than November 24, 2026 | **January 22, 2027** | 2026-11-25 |
| `claude-opus-4-5-20251101` | replacement_model | *(none stated)* | **claude-opus-5-5** | 2026-11-25 |
| `Llama-3.3-70B-Instruct` | shutdown_date | 2027-01-31 | **2027-02-03** | 2026-11-25 |
| `Llama-4-Maverick-17B-128E-Instruct-FP8` | shutdown_date | 2026-11-19 | **2027-02-03** | 2026-11-25 |
| `Llama-4-Scout-17B-16E-Instruct` | shutdown_date | 2027-01-31 | **2027-02-03** | 2026-11-25 |

The dates in the last column are the day we read the provider's page and
recorded the move, not the day the provider made it. Twenty-five of the
twenty-nine were published as a dated change on
<https://referencesource.org/changes/> on that day; the four found on
2026-11-25 (`claude-opus-4-5-20251101`'s replacement and the three Llama rows)
came out of a re-read with no separate change story filed.

This release also adds 35 records that 0.6.1 did not hold, and no record was
dropped: 1,239 records, up from 1,204.

### Which releases are superseded, exactly

Read against the data file each release actually published, not against the
repository:

* **All 29 corrected values were in npm 0.2.0, 0.3.0, 0.4.0, 0.5.0, 0.6.0 and
  0.6.1, and in PyPI 0.2.0, 0.3.0, 0.6.0 and 0.6.1.**
* The first npm release (2026-11-15) held 21 of the 29 records at all, and 20
  of those 21 carried the wrong value. The one it had right was
  `gpt-realtime-mini`.

Nothing is being yanked. The wrong answers are named here instead, because they
travelled into two registries where a reader pins them, and withdrawing the
releases quietly would leave that reader with no way to know which answer they
had acted on.

### New: a value under review says so, in the data and in the output

Correcting a value takes two steps. First we notice that the provider's page no
longer says what our quote says, and publish that as a dated change. Then we
re-read the page and write the new value in. Between those two steps we were
still shipping the old value with nothing beside it — and, worse, the website
was calling it *verified* while our own change feed said it had moved. That was
a misrepresentation and it is fixed on both surfaces as of 2026-11-25.

In this package the fix is a `under_review` list on any record whose published
value one of our own later readings contradicts. Each entry carries the value
we ship, the value the later reading states, the date we filed it, the page and
the provider's own passage — and whether that passage itself states the new
value, because often it does not and claiming otherwise would be the same error
one step along. The default output prints it beside the value and the quote;
`--json` carries it on each record under `findings[].records[]`; the whole-file
count is `under_review_records` with a sentence in `under_review_note`.

`under_review` is **absent, never an empty list**, on a record nothing
contradicts. An empty list would read as "we checked and there is no reported
change", which is a promise this package cannot make.

**In this release the list is empty everywhere**, because every one of the 29
reported changes above has now been adopted — which is what a correction
release is. The key exists so that the next one is visible the day it is filed
rather than the day it is fixed.

One wording change throughout, no behaviour attached: what we call the evidence
is now "the provider's own quoted passage" rather than "the provider's own
sentence". A quote is often a table row or a fragment, and calling it a
sentence overstated what we hold.

## 0.6.1 — 2026-11-20

**Three Azure retirement dates in this package were wrong, and every release
up to and including 0.6.0 shipped at least one of them. If you are pinned to
0.6.0 or earlier, upgrade: those versions are superseded.** Nothing in the code
changed. The data file is rebuilt from the records, which were corrected
against Microsoft's own retirement table on **2026-11-19**.

What a reader was told, and what the provider's table actually says. Each
corrected value is quoted from the row it was read out of, and each record page
below carries that quote and the date it was last confirmed.

| id | platform | this package said | the table says | corrected |
| --- | --- | --- | --- | --- |
| `gpt-realtime-mini` (version 2025-10-06) | Azure / Microsoft Foundry | retired **2026-09-21** | **2027-04-06** | 2026-11-19 |
| `gpt-image-1.5` | Azure / Microsoft Foundry | retires **2026-12-16** | **2027-06-16** | 2026-11-19 |
| `codex-mini` | Azure / Microsoft Foundry | retired **2026-11-15** | **2026-11-17** | 2026-11-19 |

* **`gpt-realtime-mini` is the one that gave a wrong verdict, not just a wrong
  date.** A shutdown date of 2026-09-21 is two months in the past, so this
  package answered `gpt-realtime-mini — shut down on some platforms` and exited
  1 for a model Microsoft serves until 2027-04-06. A CI job that failed on that
  line failed for nothing. No file was ever rewritten over it: `--write` only
  replaces a pin where every platform holding the id names one same
  replacement, and the Azure row names none. Source row, as printed:
  `| gpt-realtime-mini | 2025-10-06 | GA | 2027-04-06 | — |`
  (<https://referencesource.org/ai-model-deprecation-and-retirement/2025-10-06-gpt-realtime-mini/>).
* **`gpt-image-1.5` was given one month to live instead of seven.** Row:
  `| gpt-image-1.5 | 2025-12-16 | GA | 2027-06-16 | — |`
  (<https://referencesource.org/ai-model-deprecation-and-retirement/gpt-image-1-5-2/>).
  The verdict was unchanged — the OpenAI platform deprecates the same id on
  2026-12-01 — but anybody who read the Azure date out of `--json` and planned
  a migration round it planned it a half-year early.
* **`codex-mini` was two days out.** Microsoft moved the row from 2026-11-15 to
  2026-11-17. Both dates are in the past, so the verdict was right either way.
  Row: `| codex-mini | 2025-05-16 | Deprecated | 2026-11-17 | — |`
  (<https://referencesource.org/ai-model-deprecation-and-retirement/codex-mini/>).

**Which versions are superseded, exactly.** The dates are history, so this is
stated per release rather than as a blanket warning:

* `codex-mini` **2026-11-15** and `gpt-image-1.5` **2026-12-16** were in
  **every** release before this one: npm 0.1.0, 0.2.0, 0.3.0, 0.4.0, 0.5.0,
  0.6.0 and PyPI 0.1.0, 0.2.0, 0.3.0, 0.6.0.
* `gpt-realtime-mini` **2026-09-21** was in npm **0.3.0, 0.4.0, 0.5.0, 0.6.0**
  and in **every** PyPI release (0.1.0 onwards). npm 0.1.0 and 0.2.0 shipped
  2027-04-06 and were right; the wrong date arrived in a re-harvest on
  2026-11-16 and was published the same day.

Nothing is being yanked. The wrong answer is named here instead, because it
travelled into two registries where a reader pins it, and withdrawing the
releases quietly would leave the reader with no way to know which answer they
had acted on.

**Also in this release, from two days of re-checking** (the records behind this
package are re-read daily; 0.6.0's data file was built on 2026-11-17 and this
one on 2026-11-19):

* 63 further values moved on 36 other ids, none of them a repair of a mistake
  of ours.
  * **8 Azure ids now read `SHUT DOWN`** where 0.6.0 read "deprecated",
    because the date their row prints has since passed: `o1`, `o1-pro`, `o3`,
    `o3-mini`, `o3-pro`, `o3-deep-research`, `o4-mini` and
    `Llama-4-Maverick-17B-128E-Instruct-FP8`. One Vertex AI id,
    `gemini-3.6-flash`, the same.
  * **27 Gemini Developer API ids** re-read from Google's own deprecations
    page on 2026-11-17: `gemini-2.5-flash` and `gemini-2.5-pro` gained a
    shutdown date of December 1, 2026 where the page had announced none, four
    preview ids had theirs moved later (one to March 31, 2027),
    `gemini-3.1-flash-live-preview` had its date withdrawn again, and 23
    recommended replacements changed.
* 243 quotes and source URLs were refreshed under unchanged values — Google now
  serves that page from `aistudio.google.com` and the rows are rendered as
  bullets rather than a table, so the sentence this package shows as evidence
  had to be re-read even where the date had not moved.

**A limit this release does not fix, stated plainly.** The verdict for each id
is computed when the data file is built, not when you run the tool, so a
retirement date that passes *after* a release still reads "deprecated" until
the next one. That is why the eight Azure ids above moved to `SHUT DOWN` in a
release rather than on the day. Computing it from the date at run time is the
obvious fix and it is queued with its own tests; it changes what the tool
answers, so it is not being slipped into a correction release.

## 0.6.0 — 2026-11-17

* One version number for both registries, written by the builder from this
  package's `CHANGELOG.md`. At 00:42Z on 2026-11-17 npm served 0.4.0 and PyPI served 0.2.0 of the
  same commit, and Google's AI answer for a bare search of the package name
  quoted the npm number while telling the reader to run `pip index versions
  model-pin-check`, which answered the other; two hours later the pair was
  0.5.0 and 0.3.0, the same two-release offset. The next ship cannot re-split
  them: `build_data.py` writes the version into `npm/package.json`,
  `python/pyproject.toml` and the Python package's `__version__`.
* **The Python `--version` now tells the truth.** `__version__` had been left
  at `0.1.0` through two PyPI releases, so `model-pin-check --version` printed
  0.1.0 on code published as 0.2.0 and then 0.3.0. Anybody who pasted that
  line into a bug report named a release that was never this code.
* Release notes ship inside both packages, and the newest entries are rendered
  into both READMEs, which is the only part npm's and PyPI's own pages show.
* Nothing changed in what the tool finds or how it answers. The data file and
  every rule are identical to npm 0.5.0 / PyPI 0.3.0.
* PyPI goes 0.3.0 → 0.6.0. The numbers 0.4.0 and 0.5.0 were npm's and were
  never published to PyPI; the entries under "Before 0.6.0" in
  `CHANGELOG.md` say what each of them was.

## Before 0.6.0: two numbering lines for one tool

Reconstructed on 2026-11-17 from the commits that changed each manifest's
version and from our own publishing log (`state/ship-log.jsonl`). Work that
landed between two version bumps went out under the next one, so each entry
names the commit that carried the bump.

### npm 0.5.0 · PyPI 0.3.0 — published 2026-11-17T02:29Z (`5c546c221c`)

* 31 npm keywords instead of 12, all true of the tool, because a search-rank
  reading said keywords are what npm's search ranks on.
* `scan()` given a path as a **string** rather than a list walked the whole
  filesystem — one character at a time, every root. Fixed in both copies
  (`2b4bc235dd`); this is the most important repair in the package's history
  and it went out under these two numbers.

### npm 0.4.0 · PyPI 0.2.0 — published 2026-11-17T00:15Z (`2bb8ad2a33`)

* `@` added to the scanner's token pattern. A repository pinning a Vertex AI
  id — `textembedding-gecko@003`, `imagegeneration@006` — came back clean
  before this, because the id could not be matched at all.

### PyPI 0.1.0 — published 2026-11-16T17:16Z (`59e2d3da7b`)

* First PyPI release: the Python copy. Same data file, same verdicts, same
  exit codes as npm 0.3.0, for a repository that installs its checks with
  `pip` or `pre-commit` and a CI job with no Node in it. Reads files and
  rewrites none.

### npm 0.3.0 — published 2026-11-16T14:15Z (`e751e224e6`)

* Opened the files a model id is actually pinned in. It had walked no dotted
  directory but `.github`, so `.devcontainer/`, `.streamlit/`, `.cursor/`,
  `.claude/`, `.chainlit/` and `.gitlab/` were invisible; matched an
  extensionless name case-sensitively against five exact strings, so a
  `dockerfile` in lower case was skipped; and had no reader for a single-file
  component (`.vue`, `.svelte`, `.astro`).

### npm 0.2.0 — published 2026-11-15T21:20Z (`2ca1afd652`)

* `--fix` and `--write`: the repair. `--fix` prints the successor the provider
  itself names and changes nothing; `--write` applies it, and after a write
  exit 0 means every dead pin was repaired. A pin is only rewritten where one
  replacement is named, every platform holding the dead id names that same
  one, and our records do not say the replacement has been retired too.
* **npm only to this day.** See "The two copies" above.

### npm 0.1.0 — published 2026-11-15T18:20Z (`e8fae84f39`)

* First release: find the AI model ids a repository hardcodes and say, for
  each, whether the provider has already shut it down — with the provider's
  own sentence and the page it came from, so the answer can be checked rather
  than trusted. Exit 1 when a pinned id is gone everywhere.
