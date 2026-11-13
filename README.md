# NwiseKit

Combinatorial coverage for the tests you already have.

NwiseKit measures which valid combinations of explicitly modelled
parameter values (roles, plans, feature flags, regions and other finite
dimensions) an existing test suite covers, lists the missing
interactions, and recommends extra configurations to close the gaps.

> **Status:** under development. Nothing has been published to npm yet.
> From a checkout of this repository, every command (`analyze`, `check`,
> `suggest`, `generate`, `report`), the library and the Vitest integration
> work today.
> The npm release is being prepared.

## The problem

A suite can try every value of every parameter and still miss the
combinations that matter. Line and branch coverage say which code ran,
not which combinations of inputs were tried. NwiseKit answers a
different question: _of all valid pairs (or triples, or combinations of
any number of parameters) of parameter values, which ones does my suite
exercise, and which are missing?_

## Background

The project grew out of the **Automated Verification Techniques** course
at the Budapest University of Technology and Economics (BME VIK). It
puts these ideas from the course's test design material into a tool:

- **A coverage metric is the share of testable elements that were
  tested.** Here the testable elements are valid interactions. It is not
  fault coverage: full coverage says the combinations were tried, not
  that the software is correct.
- **Coverage serves two purposes:** _evaluation_, measuring an existing
  suite and finding missing tests, and _selection_, designing tests to
  meet a goal. NwiseKit does both: it analyses the suite you have and
  recommends what to add, without rewriting your tests.
- **Combinatorial techniques form a ladder.** _Each option_ tries every
  value of every parameter in at least one test. _N-wise_ testing tries,
  for any `n` parameters, every combination of their values; `n = 2` is
  _pairwise_ testing. Each option can miss important combinations, which
  is why NwiseKit reports both side by side.
- **Many failures need two or more interacting parameters**, sometimes up
  to six, according to the empirical studies by Kuhn et al. Pairwise
  coverage does not guarantee finding faults that involve three or more
  parameters, so the strength is yours to choose: from one up to the
  number of parameters, where every valid configuration must be tested.
- **Finding a smallest suite that covers every combination (a covering
  array) is NP-hard.** Generators such as PICT and ACTS build suites from
  scratch. NwiseKit can do that too, but it starts from the suite you
  already have when there is one, and uses a deterministic greedy
  heuristic to supplement it, which is not guaranteed to be minimal.
- **Coverage can be an exit criterion.** A coverage threshold can gate a
  CI pipeline, as statement coverage often does.

## Concepts

| Term                | Meaning                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Parameter, domain   | A named input dimension and its finite list of values.                                                            |
| Constraint          | A rule that excludes impossible combinations, such as "guests are always on the free plan".                       |
| Valid configuration | A value for every parameter that satisfies every constraint.                                                      |
| Interaction         | Values for `t` distinct parameters, such as `role=guest` and `region=US`.                                         |
| Strength `t`        | How many parameters an interaction combines: 1 for single values, 2 for pairwise, up to the number of parameters. |
| Valid interaction   | One that appears in at least one valid configuration, considering all constraints at once.                        |
| Coverage            | Covered valid interactions divided by all valid interactions, summed over every group.                            |

Every analysis also reports a **coverage profile** from single values (each
option) up to the model strength, so you can see how coverage drops as
interactions grow.

Coverage comes in three flavours. **Declared** coverage counts the rows of
your test matrix. **Observed** coverage will count the configurations whose
test actually reached its measurement point during a run, and **passed**
coverage the ones whose final attempt also passed. Observed and passed
coverage come from a Vitest run; a static analysis reports them as
unavailable, never as zero.

## A worked example

Take three parameters `A`, `B` and `C`, each `0` or `1`, and the constraint
`A=1 implies B=1`. Six of the eight combinations are valid: `000`, `001`,
`010`, `011`, `110` and `111`. They contain 11 valid pairs: 3 for `A–B`
(`A1–B0` is impossible) and 4 each for `A–C` and `B–C`.

A suite with the rows `000` and `111` uses every value, so its single-value
coverage is 6/6. Its pairwise coverage is only 6/11 (54.55%). The missing
pairs are `A0–B1`, `A0–C1`, `A1–C0`, `B0–C1` and `B1–C0`. Adding `001`,
`010` and `110` covers them all.

More examples, including the classic OS/CPU/protocol exercise and a
discount decision table, are in [examples/](examples/).

## Modelling guide

NwiseKit does not find parameters or values in your code; you choose them.

- **Choose values by equivalence class.** One representative per class of
  inputs that should behave the same, such as `up-to-100`, `100-to-200`
  and `over-200` for an order total. Add **boundary values** as their own
  values when the edges matter, such as `100` and `100.01`.
- **Turn business rules into constraints.** A decision table or a
  cause–effect graph combines conditions with AND, OR and NOT; the same
  operators, plus implication, express which combinations are possible.
- **Keep a matrix to one behaviour.** Do not merge unrelated tests just
  because their parameters share names.

Models and matrices are JSON:

```json
{
  "schemaVersion": 1,
  "id": "order-discount",
  "strength": 2,
  "parameters": {
    "customer": ["guest", "registered"],
    "membership": ["none", "silver", "gold"],
    "orderTotal": ["up-to-100", "100-to-200", "over-200"]
  },
  "constraints": [
    {
      "id": "guests-have-no-card",
      "rule": { "implies": [{ "eq": ["customer", "guest"] }, { "eq": ["membership", "none"] }] }
    }
  ]
}
```

| Operator    | Shape                                   | Meaning                                |
| ----------- | --------------------------------------- | -------------------------------------- |
| Equality    | `{"eq": ["parameter", value]}`          | The parameter has exactly this value   |
| Negation    | `{"not": expression}`                   | NOT                                    |
| Conjunction | `{"and": [expression, ...]}`            | AND, at least two operands             |
| Disjunction | `{"or": [expression, ...]}`             | OR, at least two operands              |
| Implication | `{"implies": [expression, expression]}` | If the first holds, so does the second |

Values are strings, booleans or finite numbers, one type per parameter, and
comparison is type-strict: `true` and `"true"` are different values. A
matrix row must assign every parameter and satisfy every constraint;
invalid rows are rejected, never dropped.

## Command line

Until the package is published, build it from a checkout and run the
binary with Node.js 22.13 or later:

```bash
npm ci
npm run build
node dist/cli/index.js analyze --model examples/discount/model.json --cases examples/discount/cases.json
```

`analyze` prints a summary: the model and matrix identity, declared
coverage, coverage by strength and the first missing interactions.
Observed and passed coverage show as `N/A` because they need a test run.
Add `--json report.json` to write the full report; an existing file is
only replaced with `--force`, and an input file never is.

```bash
node dist/cli/index.js analyze --model model.json --cases cases.json --json report.json
node dist/cli/index.js check --input report.json --metric declared --min-coverage 95
```

`check` recomputes every count in the report, so an edited report is
rejected, and compares exact counts with the threshold: 94,999 of 100,000
interactions fails a 95% gate. Its default metric is `observed`; for a
report from `analyze`, pass `--metric declared`. A met threshold says
nothing about whether the tests themselves passed, so keep your test
runner's exit code as a separate CI step.

`suggest` recommends configurations to add, without touching your files
or tests:

```bash
node dist/cli/index.js suggest --model model.json --cases cases.json --out suggestions.json --target 100 --max-new-cases 10
```

Each step picks the valid configuration that covers the most interactions
still missing, so the first recommendations matter most. On the worked
example above it recommends `001`, `010` and `110`, adding 2, 2 and 1 pairs.
The result is deterministic but not guaranteed to be the smallest possible
set, since finding that is NP-hard. Projected coverage is hypothetical: it
counts once you have added the cases, written their assertions and run
them. A search that stops early, at `--max-new-cases` or at a limit you
set on its work or its time, still exits 0 and says why; add
`--require-target` to make an unmet target exit 1.

No run has a time limit unless you give it one: it takes as long as it
needs, and says how far it is on the way.
`--limit analysisTimeMs=<milliseconds>` sets one, and [Limits](#limits)
has the others. The time limit covers a whole run: enumerating the model,
measuring the cases you have and the search. A run that it stops while
the model is enumerated or the cases are measured ends with exit code 3
and writes nothing. A search that it stops keeps the cases chosen so far
and writes its result like any other search that stops early. Those are
the first cases of the full result, but how many there are depends on how
fast the machine is. That is the one place where two runs on the same
input can differ. There may be none, when the time is over as the search
begins or runs out before its first choice is made: the result is still
written, and it adds no case.

`generate` writes the test cases themselves: a matrix that covers every
valid interaction of the model strength, ready for `analyze` or the
Vitest integration.

```bash
node dist/cli/index.js generate --model examples/os-cpu-protocol/model.json --out cases.json
```

For that model it writes four test cases that cover all 12 pairs, where
testing every combination would need eight. The strength in the model
decides how thorough the suite is: at 1 every value appears in some test
(two cases here), and at the number of parameters every valid
configuration is a test (eight here). With `--cases` it keeps your
existing cases and adds only what they miss. New cases are named
`suggested-001`, `suggested-002` and so on; they are configurations, so
the assertions are still yours to write. It adds as many cases as the
target needs unless you pass `--max-new-cases`, and exits 1 if the matrix
it wrote falls short of `--target`. It then says what stopped it.

After `--max-new-cases`, go on from the matrix by passing it as `--cases`
and naming another `--out` file, since an input is never written over,
with the `--limit` options of the first run: the cases added are the ones
that run would have chosen next. After a limit that you set,
`suggestionWork` or `analysisTimeMs`, it prints the option that raises it,
and that is what to change. Going on from the matrix under the same limit
may add nothing: a run that starts from cases usually has to score every
valid configuration before its first choice, while the first choices of a
run from scratch cost far less. Once the limit is high enough, a run from
scratch and a run from the matrix end with the same cases. A matrix to
which no case was added says so.

`suggest` can write the same matrix next to its recommendations with
`--matrix-out <file>`, and builds a suite from scratch when `--cases` is
left out.

After a test run, `--basis observed --run <runtime report>` or `--basis passed`
starts from what the run actually counted. A useful configuration that is
already in the matrix is then listed as `rerun-existing`, with its case id
and how it ended in the run, instead of being added again. The report is
read and checked first, with a time limit of its own, so with
`analysisTimeMs` set such a run can take up to twice that time before it
is stopped.

`report` turns a static or runtime report into one self-contained HTML
page that opens offline and makes no network requests:

```bash
node dist/cli/index.js report --input report.json --html report.html --suggestions suggestions.json
```

The page shows every metric and its completeness, coverage by strength and
by parameter group, a searchable list of missing interactions, the cases
(and their outcome in the run) that contain any combination of values you
pick, diagnostics, and, with `--suggestions`, the projected recommendations.
Very long lists are cut short on the page with a notice; the exact counts
and the JSON report stay complete.

A run that takes long says on standard error how far it is: how much of
the model is enumerated, how many rows are measured, or how many cases a
search has chosen and what they cover. On a terminal that is one line,
drawn over itself after about a second of analysis and removed at the
end. Anywhere else, in a CI log for example, it is a plain line after ten
seconds and one every thirty seconds from then on. `--no-progress` turns
it off; standard output and the files written are the same either way.

The line starts with the time the analysis has taken. Reading the input
files is not part of that time, so with very large files the line comes
later than its time says, and it stands still while the result is put
together. Rows are counted once for each strength up to that of the
model, which the line names, and again for each kind of coverage of a
test run, so their count starts over several times; a row that repeats
counts once. The line names no time left, because neither the number of
valid configurations nor the number of cases a search will choose is
known before the end.

Ctrl+C stops a run at once, and nothing is written then: a search that is
interrupted keeps none of the cases it had chosen, and the exit status is
the one the system gives an interrupted program, not one from the table
below. To keep the cases of a search that you may not want to wait for,
give it `--max-new-cases` or `--limit analysisTimeMs=<milliseconds>`
before it starts. It then stops by itself and writes the cases chosen so
far, and a later run can go on from them with `--cases`, as described
for `generate` above.

| Exit code | Meaning                                                                                       |
| --------- | --------------------------------------------------------------------------------------------- |
| 0         | Success; any requested gate passed                                                            |
| 1         | A coverage gate, a target required with `--require-target` or a `generate` target was not met |
| 2         | Invalid arguments, model, matrix or report, an unavailable metric, unsatisfiable model        |
| 3         | Incomplete analysis, a model over a resource limit, an I/O failure or an internal error       |

### Limits

By default no run has a limit on its time and no search one on its work:
neither stops before it is done. The size of a model is held to limits.
They bound the memory of a run, and a model larger than they allow is
refused with an error that says so. They do not make a run short: its
time grows with the raw configurations times the parameter groups, and a
model within the limits can take hours, or days at a higher strength.
`nwise-kit --help` lists the limits too:

| Limit                    | Default    | What it bounds                                                    |
| ------------------------ | ---------- | ----------------------------------------------------------------- |
| `maxParameters`          | 64         | Parameters in the model                                           |
| `maxConstraintDepth`     | 32         | Nesting of one constraint (at most 500)                           |
| `maxConstraintNodes`     | 10000      | Expressions in all constraints together                           |
| `maxRawConfigurations`   | 1000000000 | Value combinations before constraints; decides the time           |
| `maxValidConfigurations` | 20000000   | Valid configurations a search may keep; decides its memory        |
| `maxParameterGroups`     | 131072     | Parameter sets of sizes 1 to the strength                         |
| `maxInteractionCells`    | 67108864   | Value combinations of those sets, valid or not                    |
| `maxInteractions`        | 500000     | Valid interactions at the model strength; decides the report size |
| `analysisTimeMs`         | none       | Milliseconds for a whole run; none for no time limit              |
| `suggestionWork`         | none       | Checks made while choosing cases; none for no limit               |

Every command takes `--limit <name>=<value>`, once for each limit you want
to change. The value is a positive whole number, or `none` for the two
limits that can be switched off, as they are by default. Sixteen
three-valued parameters, for example, have 43,046,721 valid
configurations, more than a search keeps by default. This raises that
limit and sets a time limit of ten minutes, at which the search stops
and the cases chosen by then are written:

```bash
node dist/cli/index.js generate --model model.json --out cases.json --limit maxValidConfigurations=43046721 --limit analysisTimeMs=600000
```

A run that stops at a limit ends its error with the options that raise it,
ready to add to the command:

```
Raise with: --limit maxValidConfigurations=43046721
```

The value is the smallest that is enough where the need was counted, and
one that is always enough where it can only be bounded. Where neither is
known the line has `<n>` in its place, or `<n|none>` for the limits on
time and work, which can also be switched off. An error that no limit
resolves, such as running out of memory, has no such line.

The line says what the limits need, not what the machine can hold. A
search keeps every valid configuration at 16 bytes, so one over
2,147,483,648 of them takes 32 GiB. Started with the limits raised that
far, a search of a model without constraints is refused at once when
that is more than four fifths of the machine's memory. With constraints
the number is not known beforehand, and the run stops for lack of memory
only when the configurations it has kept no longer fit.

The raw configurations stop a model long before the number of its
parameters does. Thirty two-valued parameters already have 1,073,741,824,
more than the default `maxRawConfigurations`, and 53 have more than can
be counted exactly, which no limit allows. Only a model in which many
parameters have a single value comes near 64 parameters or needs
`maxParameters` raised.

In the library the same names are the keys of the `limits` option, where
no limit is `null`.

What the default sizes allow, for models without constraints at strength
2 on the reference machine of [benchmarks/](benchmarks/), each command
run once with no `--limit` option:

| Model                     | Configurations | `analyze` | `generate` | Peak memory of `generate` |
| ------------------------- | -------------: | --------: | ---------: | ------------------------: |
| 13 parameters of 3 values |      1,594,323 |     1.1 s |      2.6 s |                    83 MiB |
| 14 parameters of 3 values |      4,782,969 |     3.5 s |       10 s |                   131 MiB |
| 15 parameters of 3 values |     14,348,907 |      14 s |       42 s |                   278 MiB |
| 24 parameters of 2 values |     16,777,216 |      35 s |      110 s |                   316 MiB |
| 16 parameters of 3 values |     43,046,721 |      44 s |    refused |                           |

The last search is over `maxValidConfigurations`; with that limit raised
to 43046721 it took 98 s and 713 MiB. `analyze` visits every raw
configuration and keeps none, so its memory stayed below 60 MiB in each
of these runs, and its time grows with the configurations and the
parameter groups: at the half a million to a million and a half
configurations a second seen here, a model near the default
`maxRawConfigurations` of a billion takes tens of minutes. A search also
keeps every valid configuration, at 16 bytes each: about 320 MB at the
default `maxValidConfigurations` of 20 million, and as much again for
every 20 million above it. The tables that `maxInteractionCells` bounds
take about 3 bytes a combination, 200 MB at the default.

A higher strength has far more parameter groups, and the time grows with
them. Twenty two-valued parameters at strength 4, which are 1,048,576
configurations in 6,195 groups, took 55 s to analyse. Twenty-nine of
them, 536,870,912 configurations in 27,840 groups, are within every
default limit and would take about a day and a half at that rate; that
figure is calculated and was not run. Nothing stops such a run by
default, so set `analysisTimeMs` where a run must not take that long.

No limit makes a larger model quick. Fifteen four-valued parameters
(1,073,741,824 configurations), twenty three-valued ones (3,486,784,401)
or ten ten-valued ones (10,000,000,000) are over the default
`maxRawConfigurations`, and with it raised every one of those
configurations is still visited, which takes from tens of minutes to
hours at strength 2. Constraints lower the number of valid
configurations, not the number that is visited.

A model that is well formed but larger than the limits allow is exit code
3 and not 2, with the error `LIMIT_EXCEEDED`. Too many parameters, and
constraints nested too deep or with too many expressions, are found when
the model is read, each with the value its limit needs. The rest of the
model is checked all the same, so one that is also malformed is exit code
2 with every problem listed. Its sizes are then counted before any work is
done, and one error lists every limit among them that the model passes,
each with the exact value it needs: raw configurations, parameter groups
and the value combinations of those groups. For a model without
constraints that includes its valid interactions and, in a search, its
valid configurations. A count too large to be exact is beyond any limit,
and the error then lists only such counts. With constraints valid
interactions and valid configurations are only known once the model
is enumerated, so reaching their limit stops the run part-way, and the
error then gives a value that is always enough. `maxValidConfigurations`
applies to `suggest` and `generate` only, which keep the valid
configurations in memory; `analyze`, `check` and `report` do not keep them
and are not held to it.

`check`, `report` and `suggest --run` redo the analysis of the report they
read, under the default limits and the `--limit` options you give them,
and not under the limits the report records. A report made with raised
limits reads like any other when its model fits the defaults. When the
model needed the raise, reading stops with exit code 3 like the analysis
of that model would. The error also says, in lines marked `note`, which
limits the report was produced with: its sizes when a size stopped the
read, its time limit when the time ran out. Pass `check` and `report` the
same `--limit` options that the analysis needed, or the ones the error
ends with. In the library, `readReport` takes the `limits` to read under.

Running out of memory is exit code 3 as well: the error names what did not
fit and what to reduce. One case cannot be reported that way. When Node's
own heap fills up, Node ends the process with exit code 134 and a
`JavaScript heap out of memory` message, and no program can turn that into
an error of its own. The larger lists are therefore estimated against the
heap limit before they are built, and refused if they would take more than
half of it. Lists that one result keeps are counted together: the three
lists of missing interactions of a runtime analysis, or suggested cases and
the interactions they leave missing. `NODE_OPTIONS=--max-old-space-size=<MiB>`
raises that limit. The estimates are rough, so with a heap of a few hundred
megabytes or less exit code 134 can still happen.

One text can hold about 512 MB. A report, a suggestions file, a matrix or
an HTML page that would be longer is not written at all: the command exits
with code 3 and the diagnostic `OUTPUT_TOO_LARGE`, and no limit changes
that. Add cases, lower the strength or use shorter names to make a report
smaller. A file longer than that cannot be read either.

The command line also counts what a JSON file takes of Node's heap while
it reads it: the text, and the values parsed from it. Values take far more
than the text they are written in, twenty times and more for a file of
many small ones, so the size of a file says little. Once the count passes
a third of the heap Node has for values that stay, which is the figure
`--max-old-space-size` sets, reading stops with exit code 3. The other two
thirds are for what the command builds from the file. The error says how
far into the file the count went and gives a
`NODE_OPTIONS=--max-old-space-size` value to try; a file whose text alone
is too much is refused unread. This count is an estimate like the others.
It follows how Node 24 stores values, and the share left for the command
comes from measurements, so a file made to mislead it, or a heap of a few
hundred megabytes or less, can still end in exit code 134.

Models, matrices, reports and suggestions have JSON Schemas in [schemas/](schemas/),
which editors can use for validation and completion. The tool checks more
than a schema can, such as references to unknown parameters.

## Vitest integration

Declared coverage says what your matrix _could_ cover. To know what your
tests actually exercised, bind them to the matrix and add the reporter.
Vitest 5.1 is supported; it is an optional peer dependency.

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
import { NwiseKitReporter } from 'nwise-kit/reporter';

export default defineConfig({
  test: {
    reporters: ['default', new NwiseKitReporter({ outputDir: './nwise-kit-results' })],
  },
});
```

```ts
// checkout.test.ts
import { expect } from 'vitest';
import { createMatrixSuite } from 'nwise-kit/vitest';
import model from './model.json';
import matrix from './cases.json';

const checkout = createMatrixSuite({ model, cases: matrix.cases });

checkout.test('guest-eu-legacy', async ({ values, cover }) => {
  const result = await evaluateCheckout(values);
  cover();
  expect(result.allowed).toBe(false);
});
```

Each test is bound to one case id and receives that case's values. Call
`cover()` once the test has reached the point it measures, usually right
after the operation under test. `test.skip`, `test.todo` and
`test.concurrent` work as in Vitest, and retries use Vitest's own `retry`
option. If the reporter is missing, `createMatrixSuite` throws instead of
letting the run look measured.

After `vitest run`, the reporter writes one runtime report per matrix and a
`manifest.json` to `nwise-kit-results/<run id>/`. Each run gets its own
directory and runs are never merged. A configuration counts as:

- **observed** when its test reached `cover()` in any attempt of the run;
- **passed** when the final attempt reached `cover()` and the test passed,
  including its hooks.

A test that recovers on a retry counts and is flagged as flaky. Skipped,
todo, filtered and unregistered rows stay in the denominator. If a worker
crashes or the run is interrupted, the report is marked incomplete:
observed and passed become unavailable and `check` exits 3. The reporter
never changes Vitest's own exit code, so keep that as a separate CI step:

```bash
npx vitest run
node dist/cli/index.js check --input nwise-kit-results/<run id>/<hash>.json --metric passed --min-coverage 90
```

The reporter analyses each matrix when the test run ends, under the same
[limits](#limits) as the command line. Its `limits` option changes them,
with `null` where the command line says `none`:

```ts
new NwiseKitReporter({ limits: { maxInteractions: 700_000, analysisTimeMs: 600_000 } });
```

That is the one place to set limits for a test run: `createMatrixSuite`
checks each model under the limits of the reporter. One default is the
reporter's own: `analysisTimeMs` is five minutes there, counted for each
matrix. The analysis runs inside Vitest, where Ctrl+C may not stop it, so
it has no time limit only when you ask for that with
`analysisTimeMs: null`.

A matrix whose analysis stops at a limit gets no report. It is listed
under `errors` in the manifest, the message on standard error ends with
the reporter option that raises the limit, and the other matrices are
reported as usual. A model over a limit in a test file fails that file
with the same option in the message. An analysis that takes longer than
ten seconds says how far it is, in a line then and every thirty seconds
after; the time on the line is that of the matrix under way.

`check` and `report` redo the analysis of a report under their own
limits. If a model needed a limit raised in the reporter, give them the
same value with `--limit`. Time needs no option: the command line has no
time limit unless you set one.

## Compatibility

- **Any application.** The command line and the library work on JSON files
  that describe your parameters and test cases, so they do not depend on
  what you build: React, Vue, Angular or Svelte front ends, APIs and
  services are all the same to them.
- **JavaScript and TypeScript.** The package ships compiled JavaScript with
  type declarations. It is an ES module; CommonJS code can also
  `require('nwise-kit')` on the supported Node.js versions.
- **Node.js** 22.13 or later (the 22, 24 and 26 lines).
- **Package managers.** Installing the packed archive is tested with npm on
  every change, and was checked by hand with pnpm, Yarn 1 and Yarn 4 (with
  `nodeLinker: node-modules`). `npx nwise-kit` runs the command line without
  installing it.
- **Test runners.** Declared coverage, recommendations and reports work
  with any runner, since they only read your matrix. Observed and passed
  coverage need Vitest 5.1. That was checked with React and Vue component
  tests in a DOM environment; Angular's Vitest setup, Vitest's browser and
  watch modes, Jest, Mocha and Playwright are not supported for runtime
  coverage.

## Library

Everything the command line does is available as functions. They are
synchronous, do no file or network access, and throw a `NwiseKitError`
with a `code` and path-specific `diagnostics` for invalid input.

```ts
import { analyzeMatrix, suggestCases } from 'nwise-kit';

const analysis = analyzeMatrix({ model, cases: matrix.cases });
console.log(analysis.metrics.declared, analysis.missing.declared);

const suggestions = suggestCases({
  model,
  cases: matrix.cases,
  targetCoverage: 100,
  maxNewCases: 10,
});
```

| Function                                    | What it does                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `analyzeMatrix`                             | Exact declared coverage, missing interactions and the coverage profile |
| `analyzeRun`                                | Declared, observed and passed coverage from a test run's evidence      |
| `suggestCases`                              | Recommendations from declared, observed or passed coverage             |
| `matrixWithSuggestions`                     | The existing cases plus the recommended new ones, as a matrix          |
| `createStaticReport`, `createRuntimeReport` | Versioned reports that embed their inputs                              |
| `readReport`                                | Reads a report and recomputes every count, rejecting edited ones       |
| `checkCoverage`                             | Compares one metric of a report with a threshold, exactly              |
| `parseJson`                                 | `JSON.parse` that rejects duplicate keys                               |
| `validateModel`, `validateMatrix`           | Validation on its own, with every problem reported                     |
| `createMatrixSuite` (`nwise-kit/vitest`)    | Binds Vitest tests to matrix cases                                     |
| `NwiseKitReporter` (`nwise-kit/reporter`)   | Writes runtime reports during a Vitest run                             |

All options and result types are exported and documented in the type
declarations.

## Performance

Analysis is exact, so its cost grows with the size of the model. On the
reference machine, ten three-valued parameters with 1,000 rows take about
27 ms at strength two, 83 ms at strength three and 187 ms at strength
four, and a pairwise suite for thirteen three-valued parameters, which
have 1,594,323 configurations, is generated in 2.3 s. The method, all
scenarios and the measured numbers are in [benchmarks/](benchmarks/);
`npm run bench` reruns them on your machine.

## Security

- The package has no runtime dependencies, makes no network requests and
  collects no telemetry. Nothing runs when it is installed.
- The command line reads only the files you name and writes only the
  outputs you name: atomically, never over an input, and over an existing
  file only with `--force`.
- Input is treated as untrusted. Models, matrices and reports are validated
  strictly, the size of an analysis is bounded by explicit limits, and
  reading a report recomputes its counts instead of trusting them.
- A report cannot raise limits. Reading recomputes it under the limits you
  read it with: the defaults and your `--limit` options on the command
  line, and the `limits` option of `readReport` in the library. The limits a report records only say how
  it was produced. They are checked for their form and never applied, so a
  report cannot ask for more work than you allow. When reading stops at a
  limit, the error repeats what the report records as a note. Those values
  are the report's own and are not checked: raise a limit as far as the
  counts in the error say, and go by the report's record only for a report
  you trust.
- Reading a report someone else wrote is bounded by three things. Its
  size: no JSON text can pass about 512 MB, and the command line stops
  reading a file once its text and the values parsed from it are counted
  as more than a third of Node's heap. That count is an estimate and not a
  guarantee; the note on exit code 134 above says what it leaves open, and
  the library functions do not make it. Your size limits, which the model
  inside the report has to fit. And `analysisTimeMs`, once you set it:
  it stops the enumeration of configurations and the measuring of the
  rows of the matrix inside. There is no time limit by default, and a
  model that fits the default size limits can still take days to
  enumerate, so set one when you read a report you do not trust: add
  `--limit analysisTimeMs=60000` to `check` or `report`, or pass
  `limits: { analysisTimeMs: 60000 }` to `readReport`. A repeated
  row is measured once, so that work grows with the distinct valid
  configurations and not with the length of the file. Checking the form
  of the file and listing the missing interactions are not timed: the
  size of the file and `maxInteractions` bound them.
- Values from your files are shown as data: escaped in HTML pages, which
  also block all network access, and with control characters neutralised
  in terminal output.

Please report a suspected vulnerability privately to the maintainer rather
than in a public issue.

## Limitations

- Full pairwise coverage is not proof of correctness, and it does not
  guarantee finding faults that need three or more parameters.
- Domains must be finite and chosen by you; there is no automatic
  partitioning or boundary discovery.
- Strength is any whole number from one (every value) to the number of
  parameters (every valid configuration); every interaction in a model has
  the same strength. Higher strengths grow quickly, so large models may
  exceed the limits. By default the strengths up to the chosen one may span
  at most 131,072 parameter groups (`maxParameterGroups`), a bound first
  passed by full strength over 18 parameters or strength 7 over 20.
- Analysis is exact and bounded: models over the
  resource limits are rejected rather than approximated. A model with more
  than 9,007,199,254,740,991 raw configurations, parameter groups or value
  combinations cannot be counted exactly and is refused whatever the limits.
- Generated configurations are test data. You still arrange the state,
  exercise the behaviour and write the assertions.

## References

- D. R. Kuhn et al., "Combinatorial Software Testing", _IEEE Computer_,
  42(8), 2009.
- D. R. Kuhn, R. N. Kacker and Y. Lei, _Practical Combinatorial Testing_,
  NIST Special Publication 800-142, 2010.
- NIST, [Combinatorial Coverage Measurement](https://csrc.nist.gov/Projects/automated-combinatorial-testing-for-software/combinatorial-coverage-measurement/coverage-measurement).
- Pairwise testing tools, including Microsoft PICT and NIST ACTS:
  [pairwise.org](https://www.pairwise.org/).

## Development

Requires Node.js 22.13 or later; CI tests the 22, 24 and 26 release lines.

```bash
npm ci
npm run verify
```

`verify` runs the format check, lint, type check, unit tests, integration
tests (the built CLI and real Vitest runs) and the build. To check the
package as users would install it, in fresh projects with and without
Vitest:

```bash
npm run package:check
```

After cloning, enable the commit message hook and template:

```bash
git config core.hooksPath .githooks
git config commit.template .gitmessage.txt
```

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
