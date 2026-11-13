# Benchmarks

Measured numbers for the exact analysis and the recommendation search. They
describe one machine; rerun them on yours before relying on them.

## Method

```bash
npm run bench
```

The script builds the package and runs each scenario in its own Node.js
process: two warm-up runs, then ten measured runs. It reports the median,
the 95th percentile and the slowest run, and the peak resident memory of
the process across all twelve runs. Models and rows are generated from
fixed seeds, so every machine measures the same inputs. `--runs <n>`
changes the number of measured runs, `--only <scenario>` runs one, and
`--json <file>` also writes the raw numbers.

## Target

Analysing ten three-valued parameters at strength two with 1,000 valid rows
should take at most five seconds at the median and stay below 256 MiB of
peak memory. The `pairwise-10x3` scenario measures exactly that.

## Results

Machine: AMD Ryzen 7 7800X3D (16 logical cores), 31 GiB RAM, Windows 11
(10.0.26200), Node.js 24.22.2, nwise-kit 0.1.0-alpha.1, 13 November 2026.

| Scenario                  | What it measures                                                                            | Median (ms) | p95 (ms) | Peak RSS (MiB) |
| ------------------------- | ------------------------------------------------------------------------------------------- | ----------: | -------: | -------------: |
| pairwise-10x3             | 10 parameters x 3 values, strength 2, 1,000 rows (the target)                               |        25.7 |     30.1 |             67 |
| pairwise-10x3-constrained | The same with three implications; 100 of the 1,000 rows are duplicates                      |        16.2 |     21.1 |             68 |
| threeway-10x3             | 10 x 3 at strength 3, 1,000 rows                                                            |        80.1 |     83.3 |             68 |
| fourway-10x3              | 10 x 3 at strength 4: 385 parameter groups across the four levels, 1,000 rows               |       187.8 |    199.8 |             68 |
| near-limit-12x3           | 12 x 3, strength 2: 531,441 raw and 59,049 valid configurations, 1,000 rows                 |        41.4 |     45.9 |             68 |
| threeway-16x2             | 16 x 2 at strength 3: 65,536 valid configurations in 696 parameter groups, 1,000 rows       |       342.3 |    510.5 |             71 |
| suggest-10x3              | Recommendations for 10 x 3 from 20 rows up to 100% pairwise coverage (at most 50 cases)     |        55.0 |     60.4 |             60 |
| report-roundtrip-10x3     | Build a report for 10 x 3 with 1,000 rows, serialise it and read it back with recomputation |        60.5 |     64.7 |             89 |

The target is met with a wide margin: 26 ms against 5 seconds, and 67 MiB
against 256 MiB.

## Reading the numbers

- Time grows with the number of valid configurations times the number of
  parameter groups, which is why `threeway-16x2` is the slowest analysis
  here. The default limits on size (a billion raw configurations, 131,072
  parameter groups) bound the worst case at days, not at minutes: no run
  has a time limit unless `analysisTimeMs` is set.
- Peak memory includes the Node.js runtime itself and garbage from all
  twelve runs in the process, so it overstates what a single analysis
  needs.
- Recommendation time is reported separately from analysis time. Nothing
  bounds it by default: the limits on work (`suggestionWork`) and on time
  (`analysisTimeMs`) apply only when they are set. The search scores a
  configuration again only while it could still be the best choice, so
  its time depends on how often the best gain drops as well as on the
  size of the model; `suggest-10x3` includes enumerating the model.
- These are measurements of synthetic models on one machine. They are not
  a promise for other hardware or for models of a different shape.
