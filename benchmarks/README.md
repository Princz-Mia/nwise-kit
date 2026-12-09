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
the process across all twelve runs. The searches of large models, the
scenarios named `generate-`, take seconds each and are measured once,
with no warm-up; the table the script prints gives the warm-up and the
measured runs of every scenario. Models and rows are generated from fixed seeds, so every
machine measures the same inputs. `--runs <n>` changes the number of
measured runs, `--only <scenario>` runs one, and `--json <file>` also
writes the raw numbers.

## Target

Analysing ten three-valued parameters at strength two with 1,000 valid rows
should take at most five seconds at the median and stay below 256 MiB of
peak memory. The `pairwise-10x3` scenario measures exactly that.

## Results

Machine: AMD Ryzen 7 7800X3D (16 logical cores), 31 GiB RAM, Windows 11
(10.0.26200), Node.js 24.22.2, nwise-kit 0.1.0-alpha.1, 14 November 2026.

| Scenario                  | What it measures                                                                            | Median (ms) | p95 (ms) | Peak RSS (MiB) |
| ------------------------- | ------------------------------------------------------------------------------------------- | ----------: | -------: | -------------: |
| pairwise-10x3             | 10 parameters x 3 values, strength 2, 1,000 rows (the target)                               |        27.3 |     30.1 |             68 |
| pairwise-10x3-constrained | The same with three implications; 100 of the 1,000 rows are duplicates                      |        17.3 |     19.4 |             67 |
| threeway-10x3             | 10 x 3 at strength 3, 1,000 rows                                                            |        83.1 |     97.0 |             68 |
| fourway-10x3              | 10 x 3 at strength 4: 385 parameter groups across the four levels, 1,000 rows               |       187.0 |    333.1 |             70 |
| pinned-12x3               | 12 x 3, strength 2: 531,441 raw and 59,049 valid configurations, 1,000 rows                 |        41.5 |     51.5 |             68 |
| threeway-16x2             | 16 x 2 at strength 3: 65,536 valid configurations in 696 parameter groups, 1,000 rows       |       378.5 |    524.9 |             70 |
| suggest-10x3              | Recommendations for 10 x 3 from 20 rows up to 100% pairwise coverage (at most 50 cases)     |        56.9 |     59.1 |             59 |
| report-roundtrip-10x3     | Build a report for 10 x 3 with 1,000 rows, serialise it and read it back with recomputation |        64.6 |     77.0 |             90 |

The target is met with a wide margin: 27 ms against 5 seconds, and 68 MiB
against 256 MiB.

Searches of larger models, each measured once. Every one builds a suite
from no cases up to full coverage, under the default limits, and the
time includes enumerating the model:

| Scenario               | What it measures                                              | Time (s) | Peak RSS (MiB) |
| ---------------------- | ------------------------------------------------------------- | -------: | -------------: |
| generate-13x3          | 13 x 3, strength 2: 1,594,323 valid configurations, 21 cases  |      2.3 |             79 |
| generate-14x3          | 14 x 3, strength 2: 4,782,969 valid configurations, 21 cases  |      8.5 |            127 |
| generate-15x3          | 15 x 3, strength 2: 14,348,907 valid configurations, 21 cases |     33.2 |            274 |
| generate-20x2          | 20 x 2, strength 2: 1,048,576 valid configurations, 11 cases  |      3.8 |             70 |
| generate-threeway-10x4 | 10 x 4, strength 3: 1,048,576 valid configurations, 116 cases |      2.8 |             70 |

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
- A search keeps every valid configuration, at 16 bytes each, which is
  what the memory of the `generate-` scenarios grows with. The default
  `maxValidConfigurations` of 20 million allows about 320 MB of them.
- These are measurements of synthetic models on one machine. They are not
  a promise for other hardware or for models of a different shape.
