---
name: uc-aggregation-analytics
description: Run aggregated Sumo Logic queries for counts, trends, distributions, and time-series analytics using the Search Job API in records mode
---

# Use Case: Aggregation and Analytics Queries

## When to use
- User wants counts, sums, averages, or distributions across log data
- Time-series trends (errors over time, throughput by hour)
- Top-N analysis (highest error rates, busiest hosts)
- Comparing metrics across dimensions (by host, by category, by user)

**Prerequisite**: `sumo-search-job-api.md` — use `/records` endpoint (not `/messages`)

---

## Required Inputs

| Input | Example | Notes |
|-------|---------|-------|
| Scope | `_sourceCategory=prod/app` | Required |
| Time range | `-24h`, `-7d` | Longer ranges common for analytics |
| Metric / question | "error rate by host" | What the user wants to measure |
| Grouping dimension | `_sourceHost`, `_sourceCategory` | Optional but common |
| Time granularity | `1h`, `1d` | Only for time-series queries |

---

## Procedure

1. Clarify what metric the user wants and what dimensions to group by
2. Choose the right aggregation pattern (count, sum, timeslice, top-N, etc.)
3. Execute via Search Job API — use `/records` endpoint
4. Return the `fields` array and `records[].map` values
5. Present as a formatted table, sorted by the key metric descending
6. Delete the job

---

## Query Patterns

### Count events by dimension
```sumo
_sourceCategory=prod/app
| count by _sourceHost
| sort _count desc
```

### Error rate analysis
```sumo
_sourceCategory=prod/app
| if (_raw matches "*ERROR*", 1, 0) as is_error
| count as total, sum(is_error) as errors by _sourceHost
| (errors / total) * 100 as error_pct
| sort error_pct desc
```

### Time-series trend (errors per hour)
```sumo
_sourceCategory=prod/app error
| timeslice 1h
| count by _timeslice
| sort _timeslice asc
```

### Multi-dimensional time-series (transpose for chart-ready output)
```sumo
_sourceCategory=prod/app
| timeslice 1h
| count by _timeslice, _sourceHost
| transpose row _timeslice column _sourceHost
```

### Top-N analysis
```sumo
_sourceCategory=prod/api
| parse "path=*?" as path nodrop
| count by path
| top 20 path by _count
```

### Throughput / bytes analysis
```sumo
_sourceCategory=prod/app
| sum(_size) as total_bytes, count as log_count by _sourceCategory
| (total_bytes / 1024 / 1024) as total_mb
| sort total_mb desc
```

### Parse a structured field and aggregate
```sumo
_sourceCategory=prod/api
| json field=_raw "statusCode" as status_code nodrop
| json field=_raw "durationMs" as duration_ms nodrop
| where !isnull(status_code)
| count as requests, avg(duration_ms) as avg_latency_ms,
  pct(duration_ms, 95) as p95_latency_ms by status_code
| sort requests desc
```

### Daily summary with percentage breakdown
```sumo
_sourceCategory=prod/app
| timeslice 1d
| count by _timeslice, _sourceCategory
| count as category_count, sum(_count) as total_events by _timeslice
| sort _timeslice asc
```

### Percentile distribution
```sumo
_sourceCategory=prod/api
| parse "latency=* ms" as latency_ms
| pct(latency_ms, 50) as p50, pct(latency_ms, 95) as p95,
  pct(latency_ms, 99) as p99, max(latency_ms) as max_ms
| fields p50, p95, p99, max_ms
```

### Compare two time periods
```sumo
_sourceCategory=prod/app error
| timeslice 12h
| count by _timeslice
| sort _timeslice asc
```
*(Run twice with different `from`/`to` ranges and compare the totals)*

### Outlier detection — hosts with unusually high error rates
```sumo
_sourceCategory=prod/app
| if (_raw matches "*ERROR*", 1, 0) as is_error
| count as total, sum(is_error) as errors by _sourceHost
| (errors / total) * 100 as error_pct
| where error_pct > 10
| sort error_pct desc
```

### Unique user count over time
```sumo
_sourceCategory=prod/app
| json field=_raw "userId" as user_id nodrop
| where !isnull(user_id)
| timeslice 1h
| dcount(user_id) as unique_users by _timeslice
| sort _timeslice asc
```

---

## Working with Records Results

The `/records` response returns `fields` (schema) and `records` (data rows):

```json
{
  "fields": [
    { "name": "_sourceHost", "fieldType": "string" },
    { "name": "_count", "fieldType": "int" }
  ],
  "records": [
    { "map": { "_sourceHost": "web-01", "_count": "1423" } }
  ]
}
```

Note: **all values in `map` are strings** regardless of `fieldType`. Cast numerics when doing math:
```
parseInt(record.map["_count"])
parseFloat(record.map["error_pct"])
```

---

## Timeslice Reference

| Granularity | Query value |
|-------------|-------------|
| 1 minute | `1m` |
| 5 minutes | `5m` |
| 1 hour | `1h` |
| 6 hours | `6h` |
| 1 day | `1d` |

Choose granularity based on the time range:
- < 1 hour → 1m or 5m
- 1–24 hours → 15m or 1h
- 1–7 days → 1h or 6h
- > 7 days → 1d

---

## Common Pitfalls

- **Using `/messages` for aggregation queries**: If your query has aggregation operators, `recordCount` will be non-zero — always fetch from `/records`
- **Forgetting `nodrop`**: Parse operators drop non-matching records by default. Add `nodrop` when a field is optional
- **String arithmetic**: All values from `record.map` are strings — cast before comparing or doing math
- **`timeslice` without `sort`**: Always sort by `_timeslice asc` for time-series queries, as results may not be ordered
- **`transpose` output shape**: After `transpose`, column names come from the field values — the resulting column names are dynamic and not known until query time
