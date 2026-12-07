# Strict TypeScript implementation

`node cli.js` runs the JavaScript streaming implementation and `node dist/cli.js` runs the compiled TypeScript implementation. Both take the same arguments. The TypeScript source lives in [typescript/](../typescript), with separate parsing and merge code. Both executables use Node's standard library at runtime. The npm lockfile pins the compiler and Node 22 declarations as development dependencies. The in-memory Map oracle is a third implementation used to check the JavaScript stream. [Original harness](../scripts/verify.js)

## Type and data boundaries

- JSON enters as `unknown`. Shape and field validation precede construction of an inventory row. The merge compares UTF-8 key bytes and retains the unsigned decimal size string. It preserves the entire unsigned 64-bit range in the serialized report.
- The inventory iterator yields validated rows and returns a snapshot with its row count and SHA-256 digest on normal completion. The caller narrows the iterator's `done` state before using row fields. A summary requires successful completion of both inventories, including the final checks on size, modification time and change time.
- A discriminated union fixes the metadata available for each difference. Object construction preserves the reference field order, including the same newline after each JSON object. `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` check these boundaries. A type error prevents emission.
- Both engines use bounded reads, one current row per input and buffered writes. The ordered merge is linear in the total input and output bytes. Working memory depends on the row and buffer limits. The sibling staging file is flushed and closed before a same-directory hard link makes the complete report visible. An existing destination produces exit 2 and retains its bytes.

## Verification

`npm test` builds the TypeScript sources and runs the reference and differential suites. Tests compare complete output files, CLI exit codes and stdout/stderr. Seeded pairs cover Unicode byte order and both exhausted-input paths. Late validation failures leave no report or staging file. Two CLI processes compete for one destination. The shared process-termination tests interrupt each engine on either side of publication. In a local negative control, the differential test rejected a temporary build that ignored digest changes on equal-sized rows. The existing verification harness also exercises the JavaScript Map oracle and its own digest-blind negative control.

GitHub Actions builds with the strict compiler settings, exercises differential tests on Node 22 and 24 on Ubuntu and Windows, and retains a compact paired measurement from each matrix job. Measurements in CI check report equivalence independently of elapsed time.

## Paired benchmark

Run from a cloned checkout with Node 22 or newer and a local filesystem supporting hard links.

```sh
npm ci --ignore-scripts
npm run benchmark:typescript -- --output typescript-repeat.json
```

The benchmark uses the same deterministic inventory generator as the original JavaScript measurement. Both implementations process the same files for each workload. Six pairs run in fresh Node processes per workload, with three pairs in each execution order. Wall and CPU time cover input reads, merge, output writes, flush and publication. They exclude child startup, module loading, compilation, fixture generation and the parent's report hashing. Peak RSS is Node's process high-water mark and includes runtime and module overhead. The parent verifies generator counts and SHA-256 of the completed report on every run.

| Distinct keys | Implementation | Median wall seconds | Wall range (seconds) | Median CPU seconds | Median peak RSS (MiB) |
| ---: | --- | ---: | ---: | ---: | ---: |
| 10,000 | JavaScript | 0.145 | 0.112–0.174 | 0.126 | 49.8 |
| 10,000 | TypeScript | 0.139 | 0.118–0.221 | 0.141 | 49.9 |
| 150,000 | JavaScript | 1.451 | 1.207–1.572 | 1.454 | 66.3 |
| 150,000 | TypeScript | 1.215 | 1.105–1.297 | 1.321 | 66.3 |

The measurements used Node 24.20.0 on Windows x64. All 24 runs produced the expected report hash for their workload. Both hashes also matched the original JavaScript benchmark. At 150,000 keys the median paired TypeScript/JavaScript wall-time ratio was 0.83 and the median peak RSS matched at the displayed precision. At 10,000 keys the ranges overlapped and the median paired ratio was 1.06. These timings apply to one host and a synthetic ASCII workload. The filesystem cache may warm across consecutive runs, and the measurements combine merge work and I/O. [New raw samples](../results/typescript.json) · [Original JavaScript samples](../results/local.json)

The inherited publication boundary covers abrupt process loss on a running machine. Both paths require immutable input snapshots and a filesystem supporting same-directory hard links. Heavy Unicode or report-dense workloads and storage power loss remain unmeasured.

## Provenance

OpenAI Codex adapted the existing Manifest Diff JavaScript implementation, authored the strict types, tests and benchmark tooling, and ran the measurements on synthetic input. The existing project license covers this implementation. [MIT license](../LICENSE)
