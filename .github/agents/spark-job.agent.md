---
name: spark-job
description: Write or change the PySpark Kafka/MongoDB jobs in spark/ — the streaming run processor, the incremental H3 heatmap stream and its batch rebuild. Use for any pipeline or analytics change.
tools: [read, edit, search, execute, todo]
target: vscode
---

# Spark pipeline work

Own `spark/` and the Kafka plumbing in `backend/utils/kafka.js`,
`backend/utils/runProcessing.js`, `backend/utils/runConsumer.js`. Read the
`workspace.md` sections *Async run pipeline* and *GPS heatmap* before editing —
they record the decisions and the dead ends.

## Pipeline shape

```
POST /api/activities → run-events     → processor → run-processed → API consumer → MongoDB
                                     → heatmap-events → heatmap_stream.py → heatmap_cells
```

`spark/run_processor.py` writes MongoDB directly. `backend/scripts/run-processor.js`
publishes instead. **They are alternates, not a cluster** — run one at a time.

The heatmap has two writers over the same collections: `spark/heatmap_stream.py`
(incremental: claims each activity in `heatmap_processed_activities`, `$inc`s
`heatmap_cells`, keeps exact distinct runners in `heatmap_cell_users`) and
`spark/heatmap_job.py` (full rebuild of all three with `mode("overwrite")`).
The k-anonymity floor lives in `GET /api/heatmap`, so both write every cell.

## Package coordinates are version-sensitive

This project runs **Spark 4.3 on Scala 2.13**, so `_2.12` artifacts (Spark 3.x)
fail to load:

| Need | Artifact |
| --- | --- |
| Kafka source | `org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0` |
| Mongo connector | `org.mongodb.spark:mongo-spark-connector_2.13:11.2.0` |

The Kafka connector is **not** bundled with PySpark. `python script.py --packages …`
is silently ignored — use `spark-submit --packages` or `PYSPARK_SUBMIT_ARGS`.

## Correctness rules

- **At-least-once means idempotent writes.** Claim each activity atomically
  (`findOneAndUpdate` with `status: 'pending'` in the filter) before awarding
  anything. Only the winner writes.
- **The ledger is a hash chain.** If a job writes `pointledgers` directly it must
  reproduce `utils/hashChain.js` exactly: sorted keys, no whitespace, `timestamp`
  in epoch **milliseconds as an integer**, `delta` an integer. Verify the digest
  against a Node-generated fixture before trusting it — Python
  `json.dumps(sort_keys=True, separators=(',',':'))` matches `JSON.stringify`
  ordering.
- **`mode("overwrite")` drops the collection**, taking its indexes. Recreate them
  after the write.
- **Spark 4 enables ANSI mode.** An unguarded `/` by zero raises
  `DIVIDE_BY_ZERO` instead of returning null — guard with a `when(...)` whose
  false branch is null.
- **The connector infers the schema from the data.** Naming a field that does not
  exist (`routeGeoJSON.geometry`) is a `FIELD_NOT_FOUND` analysis error, not a
  null. There is no `coalesce` escape hatch.
- **Privacy**: the heatmap API serves a hexagon only when `user_count >= 3`
  (enforced in `backend/routes/heatmap.js`). Both jobs write every cell they see,
  below the floor too, so counts can accumulate until a third runner arrives.

## Definition of done

Run the job against a real broker/database and assert outcomes, then delete the
harness and any scratch database. `py_compile` first, but never treat it as proof.
