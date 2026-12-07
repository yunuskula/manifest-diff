# Manifest Diff

[![CI](https://github.com/yunuskula/manifest-diff/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yunuskula/manifest-diff/actions/workflows/ci.yml)

Manifest Diff reconciles two immutable, sorted object inventories using a streaming merge. It reports missing keys, replica-only keys and metadata changes without keeping the inventories in memory. The report includes a SHA-256 digest of each exact input stream. Both the JavaScript CLI and the strict TypeScript implementation run on Node.js 22+ with no third-party runtime dependencies.

[Run the example](#run-the-example) · [Merge and memory](#merge-and-memory) · [Publication](#atomic-publication) · [Measured trade-offs](#measurements)

## Run the example

~~~sh
node cli.js examples/source.jsonl examples/replica.jsonl report.jsonl
npm ci --ignore-scripts
npm run build
node dist/cli.js examples/source.jsonl examples/replica.jsonl typed-report.jsonl
~~~

Use fresh output filenames. Both example comparisons write three differences followed by a summary, print the summary to stdout and exit `3` because differences were found. One key has a changed digest and the same size. Use `0` for a successful match and `2` to identify invalid input, an existing output or an operational error. [Example inputs](examples/source.jsonl) · [Replica example](examples/replica.jsonl) · [CLI](cli.js)

## Merge and memory

~~~mermaid
flowchart LR
    source["Sorted source JSONL"] --> left["Validate and hash source bytes"]
    replica["Sorted replica JSONL"] --> right["Validate and hash replica bytes"]
    left -->|"One current record"| merge["Compare key bytes and advance"]
    right -->|"One current record"| merge
    merge --> stage["Stage ordered differences and summary"]
    stage -->|"Both inputs finish and file is synced"| publish["Hard-link complete report at destination"]
~~~

| Key comparison | Action |
|---|---|
| Source precedes replica | Emit `missing` and advance the source. |
| Replica precedes source | Emit `extra` and advance the replica. |
| Equal keys | Compare exact size strings and digests. Emit `changed` if either differs, otherwise count `equal`. Advance both. |
| One input is exhausted | Classify every remaining key on the other side. |

Every step consumes at least one record, so $N$ source rows and $M$ replica rows take $O(N+M)$ merge decisions. Parsing and hashing scan input bytes, comparing keys costs up to their shared prefix, and serialization and I/O scale with report bytes. The merge holds two current records, per-reader fixed-size chunks and bounded partial lines, previous keys for ordering, digest state and a bounded output batch. Application buffering does not grow with the number of keys. The staged report grows with the emitted output. [JavaScript merge and publication](src/compare.js) · [Input reader](src/inventory.js)

### Exact input and output contract

Each line is a UTF-8 JSON array `[key,size,sha256]`. Keys are nonempty, case-sensitive Unicode strings in strictly ascending **unsigned UTF-8 byte order**, with their original normalization preserved. Sizes are canonical unsigned decimal strings through `18446744073709551615`. Digests are lowercase 64-character hex strings. The line limit is 65,536 bytes before LF, including CR if present. LF, CRLF, an unterminated final row and empty inventories are supported. Blank rows, a BOM, duplicate keys and descending keys fail validation. [Input contract](src/inventory.js)

The report emits differences in order and finishes with a versioned summary containing counts and the two input hashes. The successful-report invariants are `source rows = equal + changed + missing` and `replica rows = equal + changed + extra`. Both scans must reach EOF and pass the open-file size and timestamp check before the report is published. These checks catch common concurrent edits. The exporter still owns object hashing and snapshot consistency. [Architecture decisions](docs/architecture.md)

### TypeScript implementation

The TypeScript reader validates JSON from `unknown` and yields typed rows. It returns row count and digest when the iterator completes. The merge narrows the iterator state and uses a discriminated union to associate each difference with its available metadata. Strict options including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` enforce these boundaries at build time. Runtime validation still handles external input. The two implementations emit the same report bytes and CLI outcomes in the differential cases. [Compiler settings](tsconfig.json) · [Typed reader](typescript/inventory.ts) · [Typed merge](typescript/compare.ts) · [Differential tests](test/typescript.test.js)

## Atomic publication

The CLI creates an exclusive sibling staging file, writes and syncs the report, closes it and then creates the destination hard link. That link is the visibility boundary. A second publisher cannot replace an existing destination. Termination before the link leaves the destination absent; termination after the link leaves a complete report visible. A killed process can leave a staging name, which can be removed after its writer has stopped. Removing that name does not remove a completed destination link. A failure after linking can be reported even though a complete report is visible. [Publication code](src/compare.js) · [Process termination tests](test/helpers/publication.js)

The protocol assumes immutable inventories and local same-directory hard-link support. The process tests cover abrupt worker termination on a running host. Network storage, host power loss and edits that preserve the checked metadata are outside the verified scope. [Publication decision](docs/architecture.md#publish-at-one-filesystem-operation)

## Measurements

At 150,000 distinct keys, median peak RSS was 65.6 MiB for the streaming merge and 265.9 MiB for the in-memory reference.

| Distinct keys | JavaScript stream, median seconds / MiB | In-memory reference, median seconds / MiB |
|---:|---:|---:|
| 10,000 | 0.279 / 49.5 | 0.115 / 60.4 |
| 150,000 | 2.279 / 65.6 | 1.042 / 265.9 |

The original Windows experiment ran three pairs per size on synthetic ASCII inventories. The in-memory Map baseline was faster at both sizes, with a much larger memory cost at the larger size. Every pair published identical report bytes. Wall time covers comparison and report publication and excludes fixture generation and child process startup. The reference is scoped to the valid synthetic inputs. [Original raw samples and hashes](results/local.json) · [Evidence commit](https://github.com/yunuskula/manifest-diff/commit/c5951b0ba7fec00fef38f648c68506b6b2e7eec4)

| Distinct keys | Median paired TypeScript / JavaScript wall time | TypeScript / JavaScript median peak RSS |
|---:|---:|---:|
| 10,000 | 1.06× | 49.9 / 49.8 MiB |
| 150,000 | 0.83× | 66.3 / 66.3 MiB |

This separate run compares the two streaming implementations, with six pairs per workload and both execution orders represented. Below 1× favors TypeScript. The paired median is the median of within-pair ratios, which can differ from the ratio of the two unpaired medians. The smaller workload showed overlapping wall-time ranges and a paired median above 1×. The larger workload favored TypeScript on this run. Cache warmth and I/O remain confounders, and the result is specific to one host and generator. [Paired raw samples](results/typescript.json) · [Protocol and timing ranges](docs/typescript.md#paired-benchmark)

## Verification

| Claim | Evidence |
|---|---|
| Exact ordered reconciliation | A separate Map-based oracle checks every difference on 32 seeded inventory pairs. Boundary cases cover Unicode order, unsigned sizes and either exhausted input. [Oracle and boundary tests](test/compare.test.js) |
| Tests detect lost digest comparisons | The negative control ignores digest changes when sizes match. The oracle detects the incorrect results. [Harness](scripts/verify.js) · [Recorded mutation outcome](results/local.json) |
| Both CLIs preserve the contract | Differential tests compare report bytes and CLI outcomes, reject late invalid input and detect changes to an open snapshot. [TypeScript tests](test/typescript.test.js) |
| Publication has one winner and one visibility boundary | Competing processes and forced stops on either side of the link exercise both implementations. [Shared publication tests](test/helpers/publication.js) |

~~~sh
npm ci --ignore-scripts
npm run typecheck
npm test
node scripts/verify.js
~~~

The verification script includes a compact measurement and the negative control. CI verifies Node 22 and 24 on Linux and Windows. To collect a fresh full sample, run `node scripts/verify.js --full --output repeat.json` or `npm run benchmark:typescript -- --output typescript-repeat.json` for the separate paired TypeScript workload. [CI workflow](.github/workflows/ci.yml)

## Development

OpenAI Codex implemented the CLI, tests and benchmark for the owner's software engineering portfolio. The examples and measurement inputs are synthetic. The repository records the measurements produced by the harness. The [TypeScript provenance](docs/typescript.md#provenance) documents the subsequent typed implementation and verification.

[MIT License](LICENSE)
