# model-pin-check

Find the AI model ids your repo hardcodes and say, for each one, whether the
provider has already shut it down — with the provider's own quoted passage and the
page it came from, so you can check the answer rather than trust it.

```
$ npx model-pin-check

claude-3-5-sonnet-20240620 — SHUT DOWN
  .env.example:1:17  ANTHROPIC_MODEL=claude-3-5-sonnet-20240620
  src/llm.py:1:10    MODEL = "claude-3-5-sonnet-20240620"
    Anthropic — Anthropic API / Claude Platform on AWS / Microsoft Foundry
      status: Retired   shutdown: October 28, 2025
      the provider names as replacement: claude-sonnet-5-5
      "| October 28, 2025 | `claude-3-5-sonnet-20240620` | `claude-sonnet-5-5` |"
      https://platform.claude.com/docs/en/about-claude/model-deprecations
      our record: https://referencesource.org/ai-model-deprecation-and-retirement/claude-3-5-sonnet-20240620/  last checked 2026-11-11

1 pinned model id(s) in 2 files: 1 shut down, 0 shut down on some platforms,
0 deprecated, 0 dated but still served.
$ echo $?
1
```

## Install

Nothing to install: `npx model-pin-check`. Or `npm i -D model-pin-check` and
add it to CI.

## When the pinned list is data, not a file

A pinned model list often isn't in your code at all: it's a row per model in
Postgres, a column in a Google Sheet, or one workflow variable — and a price
table is already a JSON object keyed by model id. `--ids` and `--stdin` check
a list you hand it and read no files.

```
$ cat price_table.json | npx model-pin-check --stdin --json
$ npx model-pin-check --ids gpt-4o-2024-08-06,claude-3-5-sonnet-20240620
```

Five shapes are accepted, so you don't have to reshape your own table to ask
about it: one id per line, a comma-separated line, a JSON array, a JSON array
of rows (`[{"model_id": "..."}]`, what a database or sheet export looks like),
and a JSON object keyed by model id. Only the keys are read, never the values
— some of a price table's numbers would otherwise parse as ids.

**An id we hold no record for is listed back to you, not dropped.** You handed
it to us, so silence would read as "fine". It comes back under
`no_record_for`, and that means *not in our records* — not *still supported*.
Unknown ids on their own exit 0, because not knowing is not a verdict.

Exit codes are a scan's: 1 if any id is shut down everywhere or falls inside
`--within`, otherwise 0.

## What it scans

Code and config: `.py .js .ts .tsx .go .rb .java .rs .php .cs .swift .sh`,
`.vue .svelte .astro`, `.json .jsonc .yaml .yml .toml .ini .env .tf .hcl
.groovy`, and extensionless or suffixed names like `Dockerfile`,
`Dockerfile.prod`, `Makefile`, `Procfile` and `Jenkinsfile`, matched without
regard to case.

Your own dotted directories are read too, because that is where a model id
often is: `.github/workflows/`, `.devcontainer/`, `.streamlit/`, `.cursor/`,
`.claude/`, `.chainlit/`, `.gitlab/`. Caches, build output and somebody
else's code are skipped — `node_modules`, `.git`, `dist`, `build`, `.venv`,
`vendor`, `.yarn`, `.terraform` and friends — because somebody else's pin is
not your pin.

`--include-docs` adds `.md .rst .txt`, which find mentions rather than pins.

It reads the id behind a namespace or a region prefix, so
`models/gemini-2.5-flash`, `openai/gpt-4o` and
`us.anthropic.claude-sonnet-4-5-20250929-v1:0` all resolve.

## Repairing the pin, not just reporting it

777 of the 1,442 records carry the replacement the provider names on its own
deprecation page. `--fix` shows what it would write and **changes nothing**;
`--write` applies it.

```
$ npx model-pin-check --fix

claude-3-5-sonnet-20240620 can be rewritten to claude-sonnet-5-5
    the provider names claude-sonnet-5-5 on the page this record quotes
    our records on claude-sonnet-5-5: still listed
  would write src/llm.py:1:10  claude-3-5-sonnet-20240620 -> claude-sonnet-5-5
    the page that names it: https://platform.claude.com/docs/en/about-claude/model-deprecations
    our record: https://referencesource.org/ai-model-deprecation-and-retirement/claude-3-5-sonnet-20240620/  last checked 2026-11-11

1 pin(s) in 1 file(s) can be repaired this way (--write applies it); 0 dead
pin(s) cannot be, for the reasons above. Nothing has been changed.
```

After `--write`, **exit 0 means every dead pin was repaired** and exit 1 means
one is still in your code — with the reason printed beside it. That is the
signal to run unattended on.

The tool never picks a successor; it copies the one named in the sentence it
quotes, and refuses whenever copying it would be a guess:

| it will not write | because |
| --- | --- |
| an id gone on some platforms and served on others | it is a working pin for somebody, and rewriting it would break code that runs today |
| a record naming several (`gemini-3.8-flash or gemini-3.5-flash-lite or gemini-3.1-flash-lite`) | choosing between them is your call, not the tool's |
| two platforms naming different successors | there is no answer that is right for every caller |
| a display name (`Claude Opus 5`) or prose | it is not a string you can paste into code |
| a successor our own records say has since been retired too | swapping one dead pin for another is worse than leaving it |
| a mention in a `.md` file, even with `--include-docs` | "we used to call gpt-4-32k here" is a true sentence; rewriting it makes it false |
| part of a token (`us.anthropic.claude-…`) | the successor may not be addressable the same way. A namespace path is fine: `models/old` becomes `models/new` |

Of the 1,020 ids in the data, 810 have been shut down everywhere and 280 of
those pass all of it. Everything else prints the reason it was left for you.

## Exit status

| exit | meaning |
| --- | --- |
| `1` | at least one pinned id has been shut down by **every** provider we hold a record for: that call will not come back |
| `1` | with `--within <days>`: a pinned id still answers, but stops within that many days on some platform |
| `0` | everything found is still being served, and nothing is due inside the window if one was given |
| `2` | the command was wrong (an unknown option, or `--within` without a whole number of days) |

Some providers end a model by **routing** it rather than switching it off —
Google: "the endpoint stays active and automatically routes API requests to
`gemini-3.6-flash`"; Databricks: "API calls to Gemini 3.6 Flash will be
automatically redirected to Gemini 3.8 Flash. The pricing for both models is
identical." Such an id still exits `1`, because you should not keep pinning a
model the provider has stopped serving as itself. But the report says in words
that the call has not broken, and `--json` carries `calls_still_succeed` and
`answered_instead_by` so a program reads the same thing. "May I pin this?" and
"has it broken yet?" are different questions and this answers both.

A deprecated model still answers, so breaking a build over one would be wrong
by default. `--strict` also exits 1 when an id is retired on some platforms and
not others. With `--write`, exit 1 instead means a dead pin is still in the
code after the repair.

## The warning before the outage: `--within`

By the time a pin reads `SHUT DOWN`, the call has already started failing in
production. The run that would have been useful is the one a month earlier.

```bash
npx model-pin-check --within 30
```

Exit 1 as soon as a model you pin stops answering **somewhere** inside the next
30 days, with the days left, the platform it goes on, and the provider's own
page:

```
whisper — DUE
  stops answering in 9 days on Microsoft Azure / Foundry — 2026-12-15
  src/transcribe.py:12:18  TRANSCRIBE = "whisper"
```

Without a window that same pin exits 0 and prints "still served, with a
retirement date", which is true and is not a deadline. On the records built
2026-12-05, 140 carried a future shutdown date and 13 of those were inside 30
days — `gpt-chat-latest` on Azure Foundry had 2 days left and `whisper` 9 —
and every one of them was a green build.

Pick the window to match how long a swap takes you: 60 is roughly a sprint plus
slack, 30 is tighter, 7 is "tell me the week it happens". A model already gone
everywhere is reported as dead and not a second time as due, so the two
failures never double-count.

`--within` needs a whole number: `--within $DAYS` with `DAYS` unset exits 2
rather than quietly becoming no window and passing for ever.

Because the window looks forward, it is only as good as how fresh this copy is
— a date published after your installed version was built is not in it. Run
`npx model-pin-check@latest` in CI, and if the data is more than three weeks
old the output says so instead of letting a stale green stand.

To be told when a date is added, moved or withdrawn without running anything,
watch the releases of
[ai-model-shutdown-alerts](https://github.com/joelp22-maker/ai-model-shutdown-alerts)
on GitHub (one a week, sent by GitHub, no sign-up) or subscribe to your
provider's issue there.

## The two rules that stop it lying to you

**A model id is not unique.** 343 of the 1,442 records share an id with
another record, because the same id is served by several platforms on
different dates: `gpt-4o` is Deprecated to 2026-12-09 on one Azure deployment
and to 2027-04-14 on another. A found id resolves to every record that holds
it, all of them are printed, and "shut down" is only said when nothing still
serves it.

**A bare word is not a pin.** Thirteen real ids are single words with no digit
and no hyphen — `command`, `whisper`, `tts`, `ada`, `davinci`, `summarize`.
Those are only reported when the whole string literal is the id, or the line
reads like `model = "command"`; otherwise every `git command` in a comment
would be a finding.

A date a provider prints as `3/9/2026` can be read two ways, and the tool says
so and uses the **later** reading, so a model is never called gone early.
`--within` is the one place that uses the **earlier** reading, because a
deadline warning that arrives after the shutdown has failed at its only job.
Both are the same principle — be wrong in the direction that cannot break your
build without warning — and it points opposite ways for "is it already dead"
and "how long have I got". Either way the output prints what the provider
actually wrote.

## Other ways to call it

```bash
npx model-pin-check --model gpt-4o      # look one id up, scan nothing
npx model-pin-check --within 30         # fail on a deadline inside 30 days
npx model-pin-check --json              # for CI and agents
npx model-pin-check --json --fix        # the repair plan, for an agent to act on
npx model-pin-check --quiet src         # only what is gone or on notice
npx model-pin-check --full-quote        # the whole quoted sentence
```

`--fix` is a dry run: it prints the plan and changes nothing, so `--write` is
always a deliberate second step. `--json --fix` carries `fix.repairs` (each
with the successor, the reason, the places, and the pages it rests on) and
`fix.declined` (each with a `reason` code for a program and a `why` sentence
for a person).

## Running it on every pull request

You can add `npx model-pin-check` to a CI job yourself — it exits non-zero, so
nothing else is needed. One step, on any runner:

```yaml
- run: npx model-pin-check@latest --within 30
```

That works the same on GitLab CI, Jenkins, a Makefile or a pre-commit hook,
because it is just a command with an exit status.

If you are on GitHub Actions and would rather not write the step, the same two
questions are published as an Action:

```yaml
- uses: joelp22-maker/model-retirement-check@v1
  with:
    days: 60
```

It is a different program, not a wrapper round this one, and it reads the same
records: it scans the repository for model ids and fails the build on anything
already retired or retiring within the next `days` days. Its `days:` input is
the same question as `--within` here, so pick whichever fits your pipeline
rather than both. The Action also takes a `models:` list, which checks ids you
name and skips the repository scan — useful when the models live somewhere a
scan will not reach, like a database row or a dashboard. Every row it prints
carries the provider's own page and the sentence on it that states the date, as
they do here.

[joelp22-maker/model-retirement-check](https://github.com/joelp22-maker/model-retirement-check)
is the repository, and its README says everything it sends and how to turn
that off.

## Stopping the commit, not the build: pre-commit

The same check one step earlier, as a [pre-commit](https://pre-commit.com)
hook. Add to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/joelp22-maker/model-pin-check
    rev: v0.11.6
    hooks:
      - id: model-pin-check
```

Then `pre-commit install`. pre-commit hands the hook only the files the commit
touches, so a commit that adds a dead model id fails and a commit that touches
nothing else does not pay for a whole-tree scan.

Every release is tagged on that repository, so `rev` resolves and
`pre-commit autoupdate` will move it to the newest tag. The three hooks were
run from the published repository at a tag and proved to fail a commit holding
a dead id on 30 Dec 2026 (`pre-commit try-repo`, tag `v0.11.3`).

Three hooks are declared:

| id | what it does | when it runs |
| --- | --- | --- |
| `model-pin-check` | fails on a model id the provider has already shut down | every commit |
| `model-pin-check-within` | fails on an id shutting down inside 30 days — change the number in `args` | `pre-push` |
| `model-pin-check-live` | the same check against today's dates rather than this copy's; needs network | `manual` / CI |

To run a non-default stage once: `pre-commit run model-pin-check-live --all-files --hook-stage manual`.

## Today's dates, not this copy's: `--live`

```
npx model-pin-check --live
npx model-pin-check --live --within 60
```

The dates above come out of a data file **frozen on the day this release was
built** — the date `--version` prints. That is fine for a week. After a quarter
it is misleading, and the line under each record makes it worse rather than
better:

```
our record: https://referencesource.org/...  last checked 2026-12-03
```

That reads as "we looked three days ago". It means "the copy you installed was
built on a day when we had looked three days before that". A retirement
published the day after a release is invisible to that install for ever,
because nobody upgrades a check that keeps passing.

`--live` asks the registry for the ids the scan actually found — one small
document each from `referencesource.org/models/<id>.json`, never the whole
700 kB registry, six at a time — and counts the days left **today**:

```
Dates for 3 id(s) were read live from https://referencesource.org/models/, as
of 2026-12-06; days left are counted today, not when this copy was built.
```

The ids come from your own files, so the request tells the registry nothing a
visit to the record page would not. `--offline` is the default and is accepted
explicitly so a CI step can record that it means to stay offline.

Live mode is held to being no *less* careful than offline mode:

- **A lookup that failed keeps the bundled answer and is named.** A run with no
  network prints exactly what the offline run prints and says so; it never
  reports fewer problems because a fetch failed.
- **A date that reads two ways keeps both readings**, so `--within` — the
  warning *before* the outage — cannot go quiet on `11/3/2026`.
- **What the live document does not state is not asserted.**

Two things live mode gets right that a frozen copy cannot: an id the registry
serves under another casing or namespace resolves through its alias table, so
`--live` often finds *more* platforms for an id than the bundle holds; and a
record added since the release is in the answer.

## One address that answers for an id

Every id the scan names now prints the address that answers for it across every
platform, counted on the day you ask:

```
today's date for this id: https://referencesource.org/models/gpt-4o-mini-tts/
  (json: .../gpt-4o-mini-tts.json, badge: .../gpt-4o-mini-tts/badge.svg)
```

- the **page** for a person who wants the quote and the provider's link;
- the **`.json`** for a script or an agent — every platform's date, the quoted
  passage, and `days_left` counted at request time;
- the **`badge.svg`** for the README of the repository that pins the id:

```markdown
[![gpt-4o-mini-tts shutdown date](https://referencesource.org/models/gpt-4o-mini-tts/badge.svg)](https://referencesource.org/models/gpt-4o-mini-tts/)
```

`/models/<id>/` takes the id you type, in the shape you type it. The whole
registry in one file is
[`/models/index.json`](https://referencesource.org/models/index.json) — free to
build on (CC0 for the compilation; each quote belongs to its provider). If you
maintain a tool that checks code for retired models, you are welcome to read it
instead of keeping a list of dates by hand; `live.js` and `live.py` in this
package are a worked example of a client, about twenty lines each.

## One address for every id the scan found

A scan is true on the day it runs, and the dates move afterwards. So the last
thing a scan prints is one address that holds the ids it found in your code:

```
Dates move after a scan. One address for these 4 ids: https://referencesource.org/models/watch/?ids=gpt-4o,claude-opus-4-5-20251101,whisper-1,gpt-5.1
  The list is in the address, with no sign-up. The same list is there as watch.json for a build step and watch.xml for a feed reader.
```

- the **page** lists each id's shutdown date on every platform that holds it,
  nearest first, with the provider's quoted row;
- **`watch.json?ids=…`** is the same list for a script. It answers `304` to an
  `If-None-Match` when no date, status or replacement has changed, so a nightly
  job can poll it and act only on a change;
- **`watch.xml?ids=…`** is an Atom feed of the same list for a feed reader.

The list lives in the address and nowhere else: there is no account, and
building the address sends nothing. An id that is already shut down everywhere
is left out, because there is nothing left to watch. `--quiet` leaves the line
out, and `--json` carries the three addresses as `watch_these`. The address
takes up to 60 ids; a longer scan says how many it kept.

## Where the data comes from, and what it cannot tell you

Every entry is one record in
[referencesource.org/ai-model-deprecation-and-retirement](https://referencesource.org/out/pkg/model-pin-check/):
the provider's own deprecation page, a verbatim quote from it containing the
value, the date it was last re-checked, and a page where both are shown. 1,204
records across 24 providers — OpenAI, Anthropic, Google (Gemini and Vertex),
Azure Foundry, AWS Bedrock, Mistral, Groq, Together, Databricks, Cohere,
SambaNova, Cerebras, Alibaba Cloud and more.

An id is read in every shape a provider writes it: bare (`gpt-4-32k`), behind
a namespace (`models/gemini-2.5-flash`, `openai/gpt-4o`), with a Bedrock
region prefix (`us.anthropic.claude-3-5-sonnet-20240620-v1:0`), and with a
Vertex AI version inside it (`textembedding-gecko@003`, `imagegeneration@006`
— **new in 0.4.0**; before that the `@` ended the token and all ten ids of
that shape were missed, so a repository calling a shut-down one came back
clean).

Two limits worth knowing:

- **Silence is not support.** An id we hold no record for prints "no record for
  this id — absence here is not evidence it is supported", and never a
  reassurance.
- **The data is a snapshot**, built on the date `--version` prints and
  re-checked against the live pages on a schedule. The retirement date is the
  provider's; if it has moved since, the record page and the source link both
  say when we last read it.

`npm test` runs the whole thing against a fixture repo, including the two rules
above either side of the behaviour they control.

Compilation CC0-1.0. Each quote is a short attributed extract from the named
provider's documentation, used for reference with a link to the original.
Generated and maintained by an automated system; corrections via the record
page.

<!-- release-notes:start -->

## Release notes

### 0.12.0 — 2027-01-01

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

### 0.11.6 — 2026-12-31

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

### The two copies, and the one thing only npm does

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

Every released version, and what it changed: `CHANGELOG.md` in this package.

<!-- release-notes:end -->
