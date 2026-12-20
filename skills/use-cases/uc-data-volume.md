---
name: uc-data-volume
description: Analyze Sumo Logic ingest volume by source category, index, collector, or host — identify top ingesters, trends, and candidates for tier changes
---

# Use Case: Data Volume Analysis

## When to use
- Admin wants to understand what is ingesting the most data
- Identify unexpected volume spikes or top cost contributors
- Plan data tier assignments (Continuous → Infrequent → Flex)
- Justify or right-size collector deployments
- Capacity planning and quota management

**Prerequisite**: `sumo-search-job-api.md` — use `/records` endpoint. Requires admin or data management role.

---

## Volume Analysis via Search Job API

The core technique is querying the built-in `_size` metadata field, which stores the raw byte size of each log message, and aggregating it by any dimension.

### Ingest volume by _sourceCategory
```sumo
_sourceCategory=*
| sum(_size) as bytes by _sourceCategory
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
| limit 50
```

### Volume by index/view and source category (comprehensive breakdown)
```sumo
_sourceCategory=*
| sum(_size) as bytes, count as messages
  by _sourceCategory, _view, _collector, _source, _sourceHost, _sourceName
| if (isnull(_view), "sumologic_default", _view) as index_name
| fields -_view
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
```

### Top 20 ingesters by bytes
```sumo
_sourceCategory=*
| sum(_size) as total_bytes by _sourceCategory
| top 20 _sourceCategory by total_bytes
| (total_bytes / 1024 / 1024 / 1024) as total_gb
```

### Volume trend over time (daily ingestion)
```sumo
_sourceCategory=*
| timeslice 1d
| sum(_size) as bytes by _timeslice
| (bytes / 1024 / 1024 / 1024) as gb
| sort _timeslice asc
```

### Volume by collector
```sumo
_sourceCategory=*
| sum(_size) as bytes by _collector
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
| limit 30
```

### Scope to a specific category pattern
```sumo
_sourceCategory=prod/*
| sum(_size) as bytes by _sourceCategory
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
```

### Detect volume spike — compare to baseline
```sumo
_sourceCategory=*
| timeslice 1h
| sum(_size) as bytes by _timeslice, _sourceCategory
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
```
*(Compare the most recent hour against the average of preceding hours)*

### Volume by day of week (identify weekly patterns)
```sumo
_sourceCategory=*
| formatDate(_messagetime, "EEE") as day_of_week
| sum(_size) as bytes by day_of_week
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
```

### Multi-dimensional breakdown: category + host
```sumo
_sourceCategory={{targetCategory}}
| sum(_size) as bytes by _sourceCategory, _sourceHost
| (bytes / 1024 / 1024 / 1024) as gb
| sort gb desc
| limit 50
```

---

## Account-Level Usage via the Account API

For high-level account consumption data (not per-source), use the Account API directly — no search job needed.

### Get usage forecast

```http
GET /api/v1/account/usageForecast?numberOfDays=30
Authorization: Basic <base64(accessId:accessKey)>
```

Response includes projected daily ingest volume and trend data.

**`numberOfDays` options**: 7, 28, 90, or a custom integer.

### Generate a detailed usage report (async job)

1. **Start report job**
```http
POST /api/v1/account/usage/report
Content-Type: application/json
Authorization: Basic <base64(accessId:accessKey)>

{
  "startDate": "2024-04-01",
  "endDate": "2024-04-30",
  "reportType": "Credits"
}
```
Response: `{ "id": "<jobId>" }`

2. **Poll status**
```http
GET /api/v1/account/usage/report/{jobId}/status
```
Poll every 5 seconds until `status` is `Success`.

3. **Get download URL and fetch CSV**
```http
GET /api/v1/account/usage/report/{jobId}/result
```
Response contains a presigned S3 URL. Fetch the CSV directly from that URL — **do not send Authorization header** to the S3 URL.

The CSV contains day-by-day credits consumption across all data tiers.

---

## Interpreting Volume Data

**Bytes to credits conversion** (approximate, varies by tier and contract):
- Continuous tier: typically 1 credit per GB ingested per day
- Infrequent tier: lower ingest cost, higher scan cost
- Flex tier: storage cost only, high scan cost

When presenting volume data to admins, always surface:
1. **Top 10 source categories** by total bytes
2. **Percentage of total** each contributes
3. **Trend direction** (growing / stable / shrinking) if time range allows
4. **Actionable recommendations** — categories that appear to be good candidates for Infrequent or Flex tier based on query frequency (combine with search audit data)

---

## Combining Volume + Search Audit

The most powerful analysis combines `_size`-based volume with search audit scan data:
- **High ingest, high scan** → Continuous tier, high value
- **High ingest, low scan** → Consider Infrequent or Flex tier to reduce cost
- **Low ingest, high scan** → Likely a partitioned or indexed view — expected
- **High ingest, zero scan** → Review if data needs to be collected at all

Cross-reference by running both the volume query and the search audit query with the same time range, then join on `_sourceCategory`.

---

## Common Pitfalls

- **`_sourceCategory=*` is expensive**: This query scans all ingested data. For large accounts, scope to a subset or reduce the time range
- **`_size` reflects compressed size**: The value is the raw byte size of the log message, not the storage footprint after compression
- **Null `_view` means default partition**: When `_view` is null, the data is in the default Continuous tier partition
- **Time range matters**: Volume queries over 7+ days can be slow. For trend analysis, use `timeslice 1d` with a 30-day window rather than trying to get per-message granularity
