# Architecture decisions

## Require ordered snapshots at the boundary

The CLI merges two streams ordered by unsigned UTF-8 key bytes. An ordered input makes the scan linear and bounds working memory independently of row count. Sorting unordered snapshots would need disk-backed runs or an in-memory index. Exporters own that step and can reuse a sorted snapshot across comparisons. The reader rejects duplicate and descending keys to keep the report unambiguous.

## Preserve exact metadata and hash the input bytes

Sizes travel as canonical decimal strings and are validated in the unsigned 64-bit range. This preserves values beyond JavaScript's exact integer range. Keys preserve their Unicode normalization. Hashing actual input bytes makes the summary usable as provenance even when two files differ only in newline encoding. The input contract requires immutable snapshots. The open-file size and timestamp checks detect common concurrent edits, including truncation.

## Publish at one filesystem operation

The CLI stages the report next to the intended destination, flushes it and uses a hard link to create the destination. The link is the point where a reader can first see the report, and an existing report can win the race without being overwritten. A crash can leave an orphan staging file. The link design requires a local filesystem with hard-link support. The process-level tests exercise both sides of this boundary and do not model sudden power loss.

## Independent reference for correctness and cost

The reference holds both inventories in maps and walks the union of keys. It gives a separate implementation for checking report bytes on generated workloads. Fresh child processes isolate peak RSS measurements. On the recorded host, the reference completed faster and used more memory. The numbers apply to the synthetic key and difference distributions included in the raw evidence.
