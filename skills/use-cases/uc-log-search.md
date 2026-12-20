---
name: uc-log-search
description: Search raw Sumo Logic logs — find errors, trace requests, investigate incidents using the Search Job API in messages mode
---

# Use Case: Log Search and Message Retrieval

## When to use
- User wants to find specific log lines (errors, exceptions, events)
- Incident investigation — trace a request, find a failure, locate an anomaly
- User provides keywords, patterns, or time windows to search

**Prerequisite**: `sumo-search-job-api.md` — use `/messages` endpoint (not `/records`)

---

## Required Inputs

| Input | Example | Notes |
|-------|---------|-------|
| Scope | `_sourceCategory=prod/app` | Required — always scope queries |
| Time range | `-1h`, `-24h`, or absolute range | Confirm with user |
| Keywords or filters | `error`, `NullPointerException`, `userId=abc123` | Optional but recommended |
| Result limit | 100–1000 messages | Clarify — returning 10k raw logs is rarely useful |

---

## Procedure

1. Clarify scope, time range, and what the user is looking for
2. Build the query (see patterns below)
3. Execute via Search Job API — use `/messages` endpoint
4. Return key fields: `_messagetime`, `_sourceCategory`, `_sourceHost`, `_raw`
5. If results are large, summarize by host/category before presenting raw lines
6. Delete the job

---

## Query Patterns

### Basic keyword search
```sumo
_sourceCategory=prod/app error
```

### Find errors with context
```sumo
_sourceCategory=prod/application
| where _raw matches "*ERROR*" or _raw matches "*Exception*"
| fields _messagetime, _sourceHost, _raw
| limit 200
```

### Search by specific field value (after parse)
```sumo
_sourceCategory=prod/api
| json field=_raw "level" as log_level nodrop
| json field=_raw "userId" as user_id nodrop
| where log_level = "ERROR"
| where user_id = "{{userId}}"
| fields _messagetime, _sourceHost, user_id, _raw
| limit 100
```

### Trace a request by correlation ID
```sumo
_sourceCategory=prod/*
"{{correlationId}}"
| fields _messagetime, _sourceCategory, _sourceHost, _raw
| sort _messagetime asc
| limit 500
```

### Find recent exceptions with stack traces
```sumo
_sourceCategory=prod/app
| parse regex "(?<exception_type>\w+Exception)[:\s](?<exception_msg>[^\n]+)" nodrop
| where !isnull(exception_type)
| fields _messagetime, _sourceHost, exception_type, exception_msg, _raw
| limit 100
```

### Search within a specific time window around an incident
```sumo
_sourceCategory=prod/app
| where _messagetime >= {{incidentStartMs}} and _messagetime <= {{incidentEndMs}}
| where _raw matches "*FATAL*" or _raw matches "*ERROR*"
| sort _messagetime asc
| limit 200
```

### Find slow operations (parse duration from logs)
```sumo
_sourceCategory=prod/api
| parse "duration=* ms" as duration_ms
| where duration_ms > 5000
| fields _messagetime, _sourceHost, duration_ms, _raw
| sort duration_ms desc
| limit 100
```

### Search across multiple source categories
```sumo
(_sourceCategory=prod/app or _sourceCategory=prod/api or _sourceCategory=prod/worker)
"{{searchTerm}}"
| fields _messagetime, _sourceCategory, _sourceHost, _raw
| limit 200
```

### Find log lines NOT matching a pattern (negative filter)
```sumo
_sourceCategory=prod/app
| where !(_raw matches "*healthcheck*")
| where _raw matches "*ERROR*"
| limit 100
```

---

## Result Presentation Tips

- **For incident investigation**: Present messages sorted by `_messagetime` ascending — show the sequence of events
- **For error discovery**: Group by host or error type before showing raw lines
- **For large results**: Report the count first, then show a sample with the most relevant lines
- **Key fields to always include**: `_messagetime` (human-readable), `_sourceHost`, `_sourceCategory`, `_raw`

Convert `_messagetime` (epoch ms) to a human-readable format when presenting to users:
```
ISO 8601: new Date(parseInt(_messagetime)).toISOString()
```

---

## Common Pitfalls

- **Missing scope**: Never omit `_sourceCategory`, `_index`, or `_view` — an unscoped query scans all data and burns quota
- **Time range too broad**: More than 24h of raw messages is rarely useful without an aggregation. Suggest narrowing or pivoting to an aggregation query
- **Result set too large**: If `messageCount` > 10,000, recommend the user add more filters or switch to an aggregation query
- **byReceiptTime**: Only use `true` if the user specifically asks to search by when logs arrived, not when they occurred
