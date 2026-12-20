---
name: uc-search-audit
description: Analyze Sumo Logic search activity — who is running queries, what they search, scan costs, and query performance using the sumologic_search_usage_per_query view
---

# Use Case: Search Audit Analysis

## When to use
- Admin wants to understand search activity across the org
- Identify expensive or runaway queries consuming scan quota
- Audit which users are searching what data
- Identify candidates for scheduled views or partitions based on repeated queries
- Capacity planning — trend search usage over time

**Prerequisite**: `sumo-search-job-api.md` — use `/records` endpoint. Requires `Admin` role or `Manage Data Volume Quota` capability.

---

## The Search Audit View

All search audit queries use the system view:
```
_view=sumologic_search_usage_per_query
```

This view contains one record per executed search job, populated as jobs complete. It is available in all Sumo Logic accounts.

### Key Fields

| Field | Type | Description |
|-------|------|-------------|
| `user_name` | string | Email of the user who ran the query |
| `query` | string | The full query text |
| `query_type` | string | `Normal`, `Scheduled`, `Dashboard`, `LiveTail`, `Copilot` |
| `status` | string | `Finished`, `Failed`, `Cancelled` |
| `query_start_time` | long (ms) | When the query started |
| `query_end_time` | long (ms) | When the query completed |
| `data_scanned_bytes` | long | Total bytes scanned |
| `scanned_bytes_breakdown` | json string | Per-tier breakdown: `{"Default": N, "Infrequent": N, "Flex": N}` |
| `query_range_start_ms` | long | Start of the searched time range |
| `query_range_end_ms` | long | End of the searched time range |
| `remote_ip` | string | Client IP address |
| `session_id` | string | Browser session identifier |

---

## Query Patterns

### Overview: searches and scan by user (last 7 days)
```sumo
_view=sumologic_search_usage_per_query
| count as searches, sum(data_scanned_bytes) as total_bytes by user_name
| (total_bytes / 1024 / 1024 / 1024) as total_gb
| sort total_gb desc
```

### Full search activity summary with computed metrics
```sumo
_view=sumologic_search_usage_per_query
| ((query_end_time - query_start_time) / 1000 / 60) as duration_min
| ((query_range_end_ms - query_range_start_ms) / 1000 / 60 / 60) as time_range_h
| json field=scanned_bytes_breakdown "Infrequent" as inf_bytes nodrop
| json field=scanned_bytes_breakdown "Flex" as flex_bytes nodrop
| if (isnull(inf_bytes), 0, inf_bytes) as inf_bytes
| if (isnull(flex_bytes), 0, flex_bytes) as flex_bytes
| round((data_scanned_bytes / 1024 / 1024 / 1024) * 10) / 10 as scan_gbytes
| count as searches, sum(scan_gbytes) as scan_gb,
  avg(duration_min) as avg_duration_min,
  avg(time_range_h) as avg_time_range_h by user_name
| sort scan_gb desc
```

### Top expensive queries (most scan bytes)
```sumo
_view=sumologic_search_usage_per_query
| (data_scanned_bytes / 1024 / 1024 / 1024) as scan_gb
| sort scan_gb desc
| top 20 query, user_name, scan_gb, query_start_time by scan_gb
```

### Filter by query type
```sumo
_view=sumologic_search_usage_per_query
| where query_type = "Scheduled"
| count as executions, sum(data_scanned_bytes) as total_bytes by query
| (total_bytes / 1024 / 1024 / 1024) as total_gb
| sort total_gb desc
| limit 20
```

Valid `query_type` values: `Normal`, `Scheduled`, `Dashboard`, `LiveTail`, `Copilot`

### Filter by specific user
```sumo
_view=sumologic_search_usage_per_query
| where user_name = "{{email}}"
| ((query_end_time - query_start_time) / 1000 / 60) as duration_min
| (data_scanned_bytes / 1024 / 1024 / 1024) as scan_gb
| sort query_start_time desc
| fields query_start_time, query_type, status, scan_gb, duration_min, query
| limit 100
```

### Search trend over time (queries per day)
```sumo
_view=sumologic_search_usage_per_query
| timeslice 1d
| count as queries, sum(data_scanned_bytes) as bytes_scanned by _timeslice
| (bytes_scanned / 1024 / 1024 / 1024) as gb_scanned
| sort _timeslice asc
```

### Failed queries
```sumo
_view=sumologic_search_usage_per_query
| where status = "Failed"
| count by user_name, query_type
| sort _count desc
```

### Identify queries with wide time ranges (expensive habits)
```sumo
_view=sumologic_search_usage_per_query
| ((query_range_end_ms - query_range_start_ms) / 1000 / 60 / 60 / 24) as range_days
| where range_days > 7
| count as occurrences, avg(data_scanned_bytes / 1024 / 1024 / 1024) as avg_scan_gb
  by user_name, query_type
| sort avg_scan_gb desc
```

### Per-tier scan cost breakdown
```sumo
_view=sumologic_search_usage_per_query
| json field=scanned_bytes_breakdown "Default" as default_bytes nodrop
| json field=scanned_bytes_breakdown "Infrequent" as infrequent_bytes nodrop
| json field=scanned_bytes_breakdown "Flex" as flex_bytes nodrop
| if (isnull(default_bytes), 0, default_bytes) as default_bytes
| if (isnull(infrequent_bytes), 0, infrequent_bytes) as infrequent_bytes
| if (isnull(flex_bytes), 0, flex_bytes) as flex_bytes
| sum(default_bytes) as default_gb, sum(infrequent_bytes) as infrequent_gb,
  sum(flex_bytes) as flex_gb
| (default_gb / 1024 / 1024 / 1024) as default_gb
| (infrequent_gb / 1024 / 1024 / 1024) as infrequent_gb
| (flex_gb / 1024 / 1024 / 1024) as flex_gb
```

### Find repeated identical queries (candidates for scheduled views)
```sumo
_view=sumologic_search_usage_per_query
| where query_type = "Normal"
| count as run_count, sum(data_scanned_bytes / 1024 / 1024 / 1024) as total_scan_gb by query
| where run_count > 5
| sort total_scan_gb desc
| limit 25
```

### Queries containing a specific data source
```sumo
_view=sumologic_search_usage_per_query
| where query matches "*{{sourceCategory}}*"
| count as searches, sum(data_scanned_bytes / 1024 / 1024 / 1024) as scan_gb by user_name
| sort scan_gb desc
```

---

## Interpreting Results for Administrators

**High scan_gb with low search count**: A few expensive queries. Review if they can be scoped more tightly or moved to scheduled views.

**High search count with moderate scan_gb**: Frequent operational queries. Good candidates for dashboard panels or scheduled views.

**Wide time ranges**: Users scanning weeks of data interactively — guide them to use partitions or indexes with appropriate retention.

**Scheduled queries with high scan**: Review if scheduled search frequency matches actual need.

---

## Time Range Recommendations

| Analysis goal | Recommended range |
|---------------|-------------------|
| Daily operational review | `-24h` |
| Weekly trend | `-7d` |
| Monthly billing/capacity | `-30d` |
| Quarter over quarter | `-90d` |

The `_view` retains data for 30 days by default in most accounts.

---

## Common Pitfalls

- **Querying without a time range scope**: The view can be very large. Always use a `from`/`to` range
- **`scanned_bytes_breakdown` is a JSON string**: Must use `| json field=scanned_bytes_breakdown "Key"` to extract per-tier values
- **Null handling for tier bytes**: Not all queries touch all tiers. Always use `nodrop` and `if(isnull(...), 0, ...)` to avoid dropping records
- **`query` field is the full query text**: It can be very long. Truncate or summarize when presenting in tables
- **Permissions**: This view requires admin-level access. Non-admin users will get empty results, not an error
