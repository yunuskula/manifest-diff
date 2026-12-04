# Manifest Diff

Compare two immutable object inventories and produce an audit report. A backup operator can see which keys were lost, which appeared only in the replica, and which have a different size or digest. Each summary includes the SHA-256 of the exact input bytes. The CLI needs Node.js 22 or later and has no package dependencies.

## Run the example

```sh
node cli.js examples/source.jsonl examples/replica.jsonl report.jsonl
```

The example has four distinct keys. One is equal, one is missing, one is extra and one changed its digest without changing its size. The command writes three difference records followed by a summary. It prints the same summary to stdout and exits with code 3. The destination must be a new filename.

| Exit | Meaning |
| --- | --- |
| 0 | Comparison succeeded and the inventories match. |
| 3 | Comparison succeeded and the report contains differences. |
| 2 | Invalid input, an existing output, or an operational error. Inspect stderr. |

## Input contract

Export one JSON array per UTF-8 line, in ascending **unsigned UTF-8 byte order** by key. The tuple is `[key, size, sha256]`. A key is a nonempty Unicode string. The size is a canonical unsigned decimal **string** up to 18446744073709551615 so values beyond JavaScript integer precision retain their exact meaning. Supply a lowercase 64-character hexadecimal SHA-256. Keys are case-sensitive and retain their original Unicode normalization. Duplicate and out-of-order keys fail the scan.

Both LF and CRLF are accepted, as is an unterminated final row. Empty files represent empty inventories. Each line is limited to 65,536 bytes before LF, including CR if present. Blank lines and a UTF-8 BOM fail validation. The CLI compares supplied metadata. The producer of the snapshots is responsible for hashing the actual objects and obtaining a consistent point-in-time inventory.

## Report and publication

Differences appear in key order. Each includes its classification and the available size and digest from the source, replica or both. The final summary carries the schema version, input row counts and hashes, and counts for each outcome. For every successful run:

```text
source rows  = equal + changed + missing
replica rows = equal + changed + extra
```

The merge holds one current record from each input, bounded input buffers and a bounded output batch. It validates ordering during the same pass. A final file-stat check also catches changes to an opened snapshot's size or timestamps during the scan. Producers must keep their snapshots immutable.

Output is staged beside the requested destination. After both scans finish, the CLI flushes the file, closes it and creates a hard link at the destination. Creating that link is atomic and fails if another process already published there. A reader opening the final path can only see a complete report. A killed process may leave a temporary file named `.<report>.<uuid>.tmp`. After confirming that its process has exited, the operator can remove that temporary link. A completed report keeps its own link. A retry may choose a new filename or inspect the existing report's input hashes.

## Measurements

At 150,000 distinct keys, median peak RSS was 65.6 MiB for the streaming merge and 265.9 MiB for the in-memory reference.

The in-memory implementation finished faster on this machine. Streaming trades some parsing and comparison time for a lower memory footprint. The harness generated deterministic sorted ASCII inventories at two sizes, ran each implementation three times per size in fresh Node processes, and alternated which implementation ran first. Both methods read the same files and publish a report. Every pair produced byte-identical reports. Peak RSS includes the runtime. Elapsed time excludes input generation and process startup. The reference only handles the valid synthetic workload. [Raw samples, timings and output hashes](results/local.json)

## Verify

```sh
node scripts/verify.js
node scripts/verify.js --full --output repeat.json
```

The first command runs the contract tests, a compact measurement and a negative control. A seeded Map-based oracle checks every difference record on 32 inventory pairs. Tests also cover byte ordering, large byte counts, malformed input near the end, concurrent publication, truncation during reading and process death immediately before or after publication. The negative control changes the implementation to ignore digest differences when sizes match. The oracle must reject that implementation.

The second command repeats the measured workload. CI runs the compact verification on Linux and Windows using Node 22 and 24. The report requires a local filesystem supporting same-directory hard links. The process-kill tests cover abrupt program termination. They make no claim about host power loss, network filesystems, remote objects or live changes that preserve file metadata.

## Development

OpenAI Codex implemented the CLI, tests and benchmark for the owner's software engineering portfolio. The examples and measurement inputs are synthetic. The repository records the measurements produced by the harness.

See the [architecture decisions](docs/architecture.md). Licensed under the [MIT License](LICENSE).
