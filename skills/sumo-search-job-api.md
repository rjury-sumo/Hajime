---
name: sumo-search-job-api
description: Core mechanics of the Sumo Logic Search Job API — create, poll, fetch results, and clean up search jobs. Referenced by all search-based use case skills.
---

# Sumo Logic Search Job API — Core Mechanics

## When to use
Use this skill as the foundation for any Sumo Logic log search, aggregation, or analytics task. All search-based use case skills build on these mechanics.

**Prerequisite**: See `sumo-general-best-practices.md` for authentication, regions, and time range conventions.

---

## Overview

The Search Job API is asynchronous. Every query follows this lifecycle:

```
1. POST  /api/v1/search/jobs          → create job, get jobId
2. GET   /api/v1/search/jobs/{jobId}  → poll until Done
3. GET   /api/v1/search/jobs/{jobId}/records   (aggregated queries)
   GET   /api/v1/search/jobs/{jobId}/messages  (raw log queries)
4. DELETE /api/v1/search/jobs/{jobId} → release resources
```

---

## Step 1: Create a Search Job

```http
POST /api/v1/search/jobs
Content-Type: application/json
Authorization: Basic <base64(accessId:accessKey)>

{
  "query": "_sourceCategory=prod/app | count by _sourceHost",
  "from": 1715000000000,
  "to":   1715086400000,
  "timeZone": "UTC",
  "byReceiptTime": false,
  "autoParsingMode": "AutoParse"
}
```

**Parameters:**

| Field | Required | Description |
|-------|----------|-------------|
| `query` | Yes | The Sumo Logic search query string |
| `from` | Yes | Start time as epoch milliseconds |
| `to` | Yes | End time as epoch milliseconds |
| `timeZone` | Yes | IANA timezone (e.g. `UTC`, `America/New_York`) |
| `byReceiptTime` | No | `true` to search by receipt time instead of message time. Default: `false` |
| `autoParsingMode` | No | `AutoParse` (default), `Performance`, or `Intelligence` |

**Response:**
```json
{ "id": "2B9B4D4E8AFF0741" }
```

Store the `id` as `jobId` for all subsequent requests.

---

## Step 2: Poll Job Status

```http
GET /api/v1/search/jobs/{jobId}
Authorization: Basic <base64(accessId:accessKey)>
```

**Response:**
```json
{
  "state": "DONE GATHERING RESULTS",
  "messageCount": 42350,
  "recordCount": 15,
  "pendingErrors": [],
  "pendingWarnings": []
}
```

**State machine:**

| State | Meaning |
|-------|---------|
| `NOT STARTED` | Job queued |
| `GATHERING RESULTS` | Actively running |
| `DONE GATHERING RESULTS` | Complete — safe to fetch results |
| `CANCELLED` | Job was cancelled or timed out |
| `PAUSED` | Paused (rare) |

**Polling strategy:**
- Poll every **2 seconds**
- Timeout after **10 minutes** (300 attempts)
- Check `pendingErrors` — surface any to the user even on success
- Surface `pendingWarnings` as informational messages

---

## Step 3a: Fetch Aggregated Records (for queries with aggregation operators)

Use when the query contains: `count`, `sum`, `avg`, `max`, `min`, `timeslice`, `transpose`, `top`, `bottom`, `pct`, `stddev`, or any `group by` / `| by` clause.

```http
GET /api/v1/search/jobs/{jobId}/records?offset=0&limit=10000
Authorization: Basic <base64(accessId:accessKey)>
```

**Response:**
```json
{
  "fields": [
    { "name": "_sourceHost", "fieldType": "string", "keyField": false },
    { "name": "_count", "fieldType": "int", "keyField": false }
  ],
  "records": [
    { "map": { "_sourceHost": "web-01", "_count": "1423" } },
    { "map": { "_sourceHost": "web-02", "_count": "987" } }
  ]
}
```

**Pagination:** If `recordCount` > `limit`, page through using `offset`:
```
GET /records?offset=0&limit=10000
GET /records?offset=10000&limit=10000
...until returned records < limit
```

---

## Step 3b: Fetch Raw Messages (for non-aggregated queries)

Use when the query does NOT have aggregation — you want raw log lines.

```http
GET /api/v1/search/jobs/{jobId}/messages?offset=0&limit=10000
Authorization: Basic <base64(accessId:accessKey)>
```

**Response:**
```json
{
  "fields": [
    { "name": "_raw", "fieldType": "string", "keyField": false },
    { "name": "_messagetime", "fieldType": "long", "keyField": false },
    { "name": "_sourceCategory", "fieldType": "string", "keyField": false }
  ],
  "messages": [
    { "map": { "_raw": "2024-05-01 12:00:00 ERROR NullPointerException...", "_messagetime": "1714564800000", "_sourceCategory": "prod/app" } }
  ]
}
```

Pagination works the same as records — use `offset` to page through `messageCount` results.

**Maximum recommended fetch per request:** 10,000 messages. For large result sets, page through and present summary statistics rather than raw dumps.

---

## Step 4: Delete the Job

Always delete jobs when done to release server-side resources.

```http
DELETE /api/v1/search/jobs/{jobId}
Authorization: Basic <base64(accessId:accessKey)>
```

Returns HTTP 200 on success. Safe to call even if the job already completed.

---

## Determining Records vs Messages Mode

Examine the query for these indicators:

**Use `/records`** if the query contains:
- `| count`, `| sum`, `| avg`, `| max`, `| min`
- `| timeslice`
- `| transpose`
- `| top N`, `| bottom N`
- `| pct()`
- Any `by <field>` aggregation clause
- `| fields` after an aggregation

**Use `/messages`** if:
- No aggregation operators present
- Query ends with `| limit N` or a pure filter/parse chain
- `recordCount` is 0 but `messageCount` > 0 in job status

When in doubt, check both `recordCount` and `messageCount` in the job status response and fetch from whichever is non-zero.

---

## Query Syntax Essentials

### Scope (always first)
```sumo
_sourceCategory=prod/app
_index=sec_record_*
_view=sumologic_search_usage_per_query
```

### Keyword and field filters
```sumo
_sourceCategory=prod/app error
| where status_code >= 500
| where _sourceHost matches "web-*"
```

### Parse operators
```sumo
| parse "user=*," as user
| parse regex "(?<ip>\d+\.\d+\.\d+\.\d+)"
| json field=_raw "message" as msg nodrop
| csv _raw extract 1 as col1, 2 as col2
| kv field=_raw "key1", "key2"
```

### `nodrop` keyword
Add `nodrop` to parse operators to retain records that don't match the pattern (instead of dropping them):
```sumo
| json field=_raw "optionalField" as val nodrop
```

### Aggregation
```sumo
| count by _sourceCategory
| sum(bytes) as total_bytes by _sourceHost
| timeslice 1h
| count by _timeslice, _sourceCategory
```

### Time operations
```sumo
| ((_messagetime - startTime) / 1000 / 60) as duration_min
| toMillis(timestamp, "yyyy-MM-dd HH:mm:ss") as epoch_ms
| formatDate(_messagetime, "yyyy-MM-dd") as date
```

---

## Common Pitfalls

- **Wrong result type**: If `recordCount` is 0 after an aggregation query, check `pendingErrors` — likely a syntax error in the aggregation clause
- **Empty results on messages**: Verify time range covers when the logs actually arrived
- **Quota exceeded**: The search job API has per-account quotas. If the account is heavily used, queries may be queued. Surface the `state` value in user feedback
- **Large scans**: Queries without a `_sourceCategory`, `_index`, or `_view` scope will scan all data and consume significant quota. Always scope queries
- **byReceiptTime**: Use `true` only when you know messages arrived late and the user wants to find them by when Sumo received them, not the log timestamp
