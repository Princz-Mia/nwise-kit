# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [Semantic Versioning](https://semver.org/). The report, matrix, model
and suggestions formats have their own `schemaVersion`, which changes only
when a file written by an older version can no longer be read.

## [Unreleased]

Nothing has been published to npm yet. The first preview will be
`0.1.0-alpha.1` on the `next` tag; this section becomes its entry when
it is released.

### Added

- Models with finite parameter domains and constraints built from `eq`,
  `not`, `and`, `or` and `implies`, validated with a JSON Pointer for every
  problem. Duplicate JSON keys are rejected.
- Matrices of existing test cases, rejected rather than trimmed when a row
  is incomplete, has unknown parameters or breaks a constraint.
- Exact n-wise coverage at any strength from single values (1) through
  pairwise (2) to the number of parameters (exhaustive), over globally
  valid interactions, with per-group counts, every missing interaction, and a coverage profile
  from single values up to the model strength.
- Deterministic greedy recommendations to supplement a matrix, with a case
  budget, a work budget and stop reasons; from declared coverage or from
  what a test run observed or passed, including `rerun-existing` advice.
  Without existing cases the same search builds a suite from scratch, and
  `--matrix-out` writes the result as a ready-to-use matrix.
- Test case generation: `generate` writes a matrix that reaches the target
  coverage at the model strength, from scratch or by extending existing
  cases.
- Versioned static and runtime reports whose counts are recomputed when
  read back, so edited reports are rejected.
- Command line: `analyze`, `check`, `suggest`, `generate` and `report`, with
  documented
  exit codes, atomic writes that never replace inputs, and offline HTML
  pages.
- `--limit <name>=<value>` on every command sets a resource limit by the
  name it has in `limits`, once for each limit; `none` switches off
  `analysisTimeMs` or `suggestionWork`. `check`, `report` and
  `suggest --run` read their report under the limits given this way.
  `nwise-kit --help` lists the limits with their defaults. An option that
  looks like another way to set a limit, such as `--max-parameters 30`,
  `--timeout 60` or `--limit maxParameters 30`, is refused with a hint
  that says how to write it.
- Progress on standard error for every command: how much of the model is
  enumerated, how many rows are measured, or how many cases a search has
  chosen and what they cover. On a terminal it is one line drawn over
  itself after the first second; elsewhere a plain line after ten seconds
  and then every thirty. `--no-progress` turns it off. Ctrl+C still stops
  a run at once and nothing is written then. Output whose reader has gone
  away, as in `nwise-kit ... | head`, no longer ends a run with an error
  of its own.
- Vitest integration: `createMatrixSuite` from `nwise-kit/vitest` and
  `NwiseKitReporter` from `nwise-kit/reporter`, measuring observed and
  passed coverage per run with retries, skips, filters and crashes handled.
  Supports Vitest 5.1.
- `NwiseKitReporter` takes `limits`, the resource limits for the analysis
  of each matrix, and `createMatrixSuite` checks its model under the same
  limits, so a test run has one place to raise them. In the reporter
  `analysisTimeMs` is five minutes for each matrix unless it is given,
  because an analysis inside Vitest may not stop at Ctrl+C; `null` removes
  the time limit. Limits that are not valid are refused when the reporter
  is made. When a limit stops the analysis of a matrix, the message ends
  with the reporter option that raises it, such as
  `Raise with: new NwiseKitReporter({ limits: { maxInteractions: 700000 } })`,
  and a model over a limit in a test file fails with the same text. An
  analysis that takes longer than ten seconds writes a line that says how
  far it is, and another every thirty seconds.
- JSON Schemas for models, matrices, reports and suggestions.

### Changed

- Measuring coverage no longer keeps the valid configurations in memory,
  and a search keeps each as one number instead of one per parameter. The
  saving grows with the model: one with 14 three-valued parameters is
  analysed in about 50 MB instead of 1.3 GB, and models whose parameters
  times valid configurations reach 134 million no longer fail with
  `Invalid array length`.
- The recommendation search behind `suggest`, `generate` and `suggestCases`
  chooses the same cases with far less work. It scores a configuration
  again only while its last known gain could still be the best, and only
  against the parameter groups that still miss an interaction. Work counts
  the checks actually made, so the same `suggestionWork` budget reaches
  further: for ten three-valued parameters `generate` now reaches full
  pairwise coverage with 15 cases after 3.7 million checks, where the
  search used to stop at 68.89% after 20 million. `suggest` and
  `suggestCases` do the same once their case budget, 10 by default, allows
  15 cases. Thirteen three-valued parameters take 1.3 s to search instead
  of 22 s, and ten four-valued parameters at strength 3 take 1.4 s instead
  of 178 s.
- Because work figures and budget stops differ, results now carry the
  algorithm id `greedy-v2`, and `readSuggestionsFile` refuses a file made
  with another id; regenerate it.
- Running out of memory is an error with a hint instead of a `RangeError`,
  a machine that starts swapping or a crash: `ANALYSIS_INCOMPLETE` with the
  diagnostic `OUT_OF_MEMORY`, exit code 3 on the command line. Tables that
  would take more than four fifths of the machine's memory, or of its
  container's, are refused before they are allocated. So are the valid
  configurations a search would keep, where the model has no constraints
  and their number is therefore known before the run. Parameter groups,
  lists of missing interactions and chosen cases estimated at more than
  half of Node's heap limit are refused before they are built, because a
  full heap ends the process with exit code 134 and no error to catch; the
  hint names `NODE_OPTIONS=--max-old-space-size`. Lists that one result
  keeps, such as the three of a runtime analysis, are counted together, and
  a chosen case counts for more the more parameters the model has. With the
  default limits these checks only matter where memory is scarce.
- A report, suggestions file or matrix longer than one JSON text can be,
  about 512 MB, fails with `ANALYSIS_INCOMPLETE` and the diagnostic
  `OUTPUT_TOO_LARGE`, exit code 3 and nothing written, instead of a
  `RangeError` that says `Invalid string length`. No limit lifts that
  ceiling; the hint says how to make the output smaller. The page of
  `report --html` is refused the same way. In the Vitest reporter such a
  matrix is listed under `errors` in the manifest, and the reports of the
  other matrices and the manifest are still written.
- Reading a report compares the stored values with the recomputed ones one
  by one instead of as two long texts, which could fail with the same
  `Invalid string length`. Checking a 375 MB runtime report now takes 9 s
  and 1.7 GB of memory at its peak, where it took 13 s and 2.7 GB. A stored
  value that JSON cannot hold, such as `NaN` or an array with a gap, is
  reported as `REPORT_INCONSISTENT` like any other that differs. A file
  longer than one text can be is refused with a message that says so.
- The command line counts what a JSON file takes of Node's heap while it
  reads it, the text and the values parsed from it, and stops with exit
  code 3 once that passes a third of the heap for values that stay. A file
  of many small values takes twenty times its size and more, and used to
  end Node with exit code 134 and no error. The message says how far the
  count went and gives a `NODE_OPTIONS=--max-old-space-size` value to try.
  The count is an estimate.
- Repeated rows no longer multiply the work of measuring coverage: each
  distinct configuration is measured once, however many rows repeat it.
- The two fixed bounds on the size of an analysis are limits like the
  others, so `limits` can raise them: `maxParameterGroups`, 131,072 by
  default, and `maxInteractionCells`, 67,108,864 by default. Reports and
  suggestions files record them with the other limits, and the schemas
  require them.
- `analysisTimeMs` and `suggestionWork` accept `null`, which means no
  limit. Reports and suggestions files then record `null`, and the `work`
  of a suggestion result has `budget: null`. No other limit may be `null`.
- `maxConstraintDepth` may be at most 500, because deeper constraint
  expressions overflow the call stack. JSON is read up to 1,024 levels of
  nesting instead of 512, so that a report whose model has a constraint
  that deep can be read back.
- A model with more parameters than `maxParameters`, a constraint nested
  deeper than `maxConstraintDepth` or more expressions than
  `maxConstraintNodes` is refused with `LIMIT_EXCEEDED`, exit code 3,
  instead of `INVALID_MODEL`, exit code 2, when nothing else is wrong with
  it. A limit no longer ends the checking of the model: one that is also
  malformed is `INVALID_MODEL` with every problem listed, and each limit
  is reported with the number it needs, which is the parameters, the depth
  of the constraint or the expressions in all constraints.
  `CONSTRAINT_TOO_DEEP` is reported once for each constraint that is too
  deep. `readReport` passes the error on, with its paths under `/model`,
  instead of reporting `INVALID_REPORT`. A constraint nested deeper than
  500 levels, which no limit allows, is `INVALID_MODEL` whatever
  `maxConstraintDepth` is.
- `maxValidConfigurations` applies only to a search (`suggest`, `generate`
  and `suggestCases`), which keeps the valid configurations in memory.
  `analyze`, `check`, `report`, `analyzeMatrix`, `analyzeRun`, `readReport`
  and the Vitest reporter keep none and no longer stop at it.
- A model over the limits is refused before any work is done, in one
  `LIMIT_EXCEEDED` error that lists every limit it passes: raw
  configurations, parameter groups, their value combinations and, for a
  model without constraints, its valid interactions and, in a search, its
  valid configurations. Each diagnostic gives the exact value its limit
  needs, in the hint and in a new `limit` field, `{ name, needed }`.
  `PARAMETER_GROUPS_EXCEEDED` and `INTERACTION_CELLS_EXCEEDED` are
  `LIMIT_EXCEEDED` now instead of `ANALYSIS_INCOMPLETE`; the exit code is 3
  as before. A count past 9,007,199,254,740,991 cannot be exact and is
  refused whatever the limits, for raw configurations with the diagnostic
  `RAW_CONFIGURATIONS_UNCOUNTABLE`. The error then lists only the counts
  past that number, because raising the other limits would not help.
- The manifest of the Vitest reporter records, for a matrix that could not
  be analysed, what the diagnostics of the error say after its message,
  such as the count and the limit for each limit the model passes.
- A limit reached while a model with constraints is enumerated
  (`VALID_CONFIGURATIONS_EXCEEDED`, `INTERACTIONS_EXCEEDED`,
  `ANALYSIS_TIME_EXCEEDED`) names the limit in the same `limit` field, and
  for the first two the hint and `needed` give a value that is always
  enough.
- `readReport` recomputes a report under the limits of the reader: its
  new `limits` option, or the defaults. The limits a report records say
  how it was produced. They are returned as recorded and never applied, so
  a report cannot ask for more work than the reader allows, and a report
  made with raised limits that its model did not need, or without a time
  limit, reads without any option. `maxLimits` and the diagnostic
  `LIMIT_TOO_HIGH` are gone; passing `maxLimits` is refused with
  `INVALID_ARGUMENTS` instead of being ignored, and so are options that
  are not an object. A report whose model is over the limits it is read
  with is refused like the model itself would be, with `LIMIT_EXCEEDED` or
  `ANALYSIS_INCOMPLETE`, exit code 3 from `check`, `report` and
  `suggest --run`, which read under the default limits and their `--limit`
  options.
- When reading a report stops at a limit, the error also has a
  `REPORT_LIMITS_HIGHER` diagnostic for each limit the report was produced
  with that is higher than the reader's, with that value in the message.
  It is a note, with the severity `warning` and no `limit` field: what a
  report records of itself is not checked and may be far more than its
  model needs, so only the counts the reader took say how far to raise a
  limit. A read that a size stopped is told of the sizes, and one that ran
  out of time of the time limit, not of both. The limits of a search,
  `maxValidConfigurations` and `suggestionWork`, are left out, because
  reading does not search. An error that no limit resolves, such as
  running out of memory, gets none. The command line prints these as
  `note` lines.
- On the command line an error that names limits ends with the options
  that raise them, such as
  `Raise with: --limit maxValidConfigurations=43046721`.
  The values come from the `limit` field of the diagnostics: the largest
  given for each limit, and `<n>` where none is known. `generate` and
  `suggest` name the model file in an error of the search, as `analyze`
  does.
- The summary of a search that stops short names what stopped it by the
  option or limit to change: `--max-new-cases was reached`,
  `the suggestionWork limit ran out` or `the analysisTimeMs limit passed`,
  where it said `case budget` and `work budget`; the HTML page says the
  same. After a stop at a limit `generate` adds the option that raises
  it. After `--max-new-cases` it adds how to go on from the matrix it
  wrote: as `--cases` of another run with a new `--out` file and the
  same `--limit` options. That is not offered after a limit, because a
  run that starts from cases may add nothing until the limit is raised.
  A matrix that adds nothing is announced with `No case was added`.
- The limits in a report must be an object with every limit, each a value
  that limit may have. Anything else is `INVALID_REPORT` with a path under
  `/limits` and the hint to regenerate the report. `null` or a number
  there used to end in a `TypeError`, and a report that lacked a limit was
  read with the default for it. A report whose model has more parameters,
  raw configurations or valid interactions than the limits it records
  allow is `REPORT_INCONSISTENT` at that limit, because those limits could
  not have produced it. When the read is refused before any work for such
  a count, the report is rejected then, instead of after the reader has
  raised a limit and recomputed it.
- Limits that are not an object, such as `limits: null` or a number, are
  refused with `INVALID_LIMITS` wherever limits are taken. `null` used to
  end in a `TypeError`, and a number or an empty array was read as no
  limits.
- `analysisTimeMs` covers measuring coverage as well as enumerating the
  model: one time limit runs over both in `analyzeMatrix`, `analyzeRun`,
  the report functions, `readReport`, the commands built on them and the
  Vitest reporter. A matrix of many distinct rows over many parameter
  groups could take far longer than the limit before; now it stops with
  `ANALYSIS_INCOMPLETE` like an enumeration that takes too long. The
  message of `ANALYSIS_TIME_EXCEEDED` now starts with
  `The run did not finish within`, where it said `Enumeration`. Without a
  time limit the clock is not read.
- `analysisTimeMs` covers the search of `suggest`, `generate` and
  `suggestCases` too, so it is the time limit of a whole run. A run that
  it stops while the model is enumerated or the existing cases are
  measured ends with `ANALYSIS_INCOMPLETE` as before. A search that it
  stops ends with the new stop reason `time-limit` and keeps the cases
  chosen so far, like a search that runs out of work: `generate` writes
  the matrix and exits 1. Those cases are the first cases of the full
  result, and how many there are depends on the speed of the machine;
  there are none when the time is over before the first choice is made,
  and the result is written all the same. `suggest --run` reads its
  runtime report under a time limit of its own before the search. The
  suggestions schema accepts the new stop reason. Looking at the clock
  changes no choice and no work count.
- The default limits are new. A run has no time limit and a search no
  work limit unless one is given: `analysisTimeMs` and `suggestionWork`
  are `null` by default, where they were 30 seconds and 20 million
  checks. A run takes as long as it needs, says how far it is and stops
  at Ctrl+C; `generate` with no option no longer stops short of its
  target on a model that takes long. `maxParameters` is 64 instead of 20,
  `maxRawConfigurations` 1,000,000,000 instead of 1,000,000 and
  `maxValidConfigurations` 20,000,000 instead of 100,000, at which a
  search keeps about 320 MB; the other limits are as they were. Reports
  and suggestions files made under the defaults record `null` for time
  and work. The size limits bound memory, not time: a model within them
  can take hours, or days at a higher strength. Reading a report has no
  time limit by default either, so set `analysisTimeMs` when reading one
  you do not trust. The raw configurations stop most models long before
  64 parameters do: thirty two-valued parameters are already over the
  default. The Vitest reporter keeps its own time limit of five minutes
  for each matrix.
