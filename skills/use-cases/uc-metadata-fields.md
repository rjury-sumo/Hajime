---
name: uc-metadata-fields
description: Enumerate Sumo Logic custom fields, partitions, field extraction rules, and scheduled views — understand the metadata layer governing log routing, parsing, and indexing
---

# Use Case: Fields, Partitions, and Metadata

## When to use
- Admin wants to understand what custom fields are defined in the account
- Enumerate partitions to understand how data is tiered and routed
- Review field extraction rules (FERs) that parse data at ingest
- List scheduled views and their retention/query configurations
- Help users understand what `_index`, `_view`, and `_sourceCategory` values are available

**Prerequisite**: `sumo-general-best-practices.md`. Requires admin role for full access.

---

## API Reference

| Operation | Method | Endpoint |
|-----------|--------|----------|
| List custom fields | GET | `/api/v1/fields` |
| List partitions | GET | `/api/v1/partitions` |
| List field extraction rules | GET | `/api/v1/extractionRules` |
| Get field extraction rule | GET | `/api/v1/extractionRules/{id}` |
| List scheduled views | GET | `/api/v1/scheduledViews` |

---

## Custom Fields API

Custom fields are account-level metadata tags that can be attached to log messages by collectors and sources.

### List all custom fields

```http
GET /api/v1/fields
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "fieldId": "0000000000000001",
      "fieldName": "environment",
      "dataType": "String",
      "state": "Enabled"
    },
    {
      "fieldId": "0000000000000002",
      "fieldName": "team",
      "dataType": "String",
      "state": "Enabled"
    }
  ]
}
```

### Key field attributes

| Field | Description |
|-------|-------------|
| `fieldName` | The field name used in queries (e.g., `environment`, `team`) |
| `dataType` | `String` or `Long` |
| `state` | `Enabled` or `Disabled` |

Custom fields appear in log metadata and can be used in queries exactly like built-in metadata fields:
```sumo
_sourceCategory=prod/app environment=production
| count by team
```

---

## Partitions API

Partitions define how data is routed to different storage tiers. Each partition has a routing expression that determines which logs are indexed into it.

### List all partitions

```http
GET /api/v1/partitions
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "id": "0000000000000001",
      "name": "security_logs",
      "routingExpression": "_sourceCategory=security/*",
      "analyticsTier": "enhanced",
      "retentionPeriod": 365,
      "isActive": true,
      "isCompliant": false,
      "dataForwardingId": null,
      "totalBytes": 1073741824,
      "totalCount": 5000000
    }
  ]
}
```

### Key partition fields

| Field | Description |
|-------|-------------|
| `name` | Partition name — used as `_index` in queries |
| `routingExpression` | Log filter that routes matching logs into this partition |
| `analyticsTier` | `continuous`, `frequent`, `infrequent`, or `enhanced` |
| `retentionPeriod` | Days data is retained (-1 = account default) |
| `isActive` | `false` = partition is decommissioned |
| `totalBytes` | Current storage usage |
| `totalCount` | Total message count |

### Querying a partition directly

Once you know a partition name, use it as an index in queries:
```sumo
_index=security_logs
| count by _sourceCategory
```

### Understanding data tiers

| `analyticsTier` | Characteristics |
|-----------------|-----------------|
| `continuous` | Default tier — fast search, higher cost |
| `frequent` | Deprecated in most accounts |
| `infrequent` | Lower ingest cost, pay-per-scan |
| `enhanced` | Cloud SIEM / security analytics tier |

---

## Field Extraction Rules (FERs) API

FERs parse fields from raw log data at ingest time, making those fields available for search without needing parse operators in queries.

### List all FERs

```http
GET /api/v1/extractionRules
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "id": "0000000000000001",
      "name": "Apache Access Log Parser",
      "scope": "_sourceCategory=prod/web/apache",
      "parseExpression": "| parse regex \"(?<clientIp>[\\d.]+) .* \\\"(?<method>\\w+) (?<uri>\\S+)\" ",
      "enabled": true,
      "createdAt": "2023-06-15T10:00:00Z"
    }
  ]
}
```

### Key FER fields

| Field | Description |
|-------|-------------|
| `name` | Display name for the rule |
| `scope` | Log filter that determines which logs this FER applies to |
| `parseExpression` | The parse/regex expression used to extract fields |
| `enabled` | Whether the rule is active |

### Get a specific FER

```http
GET /api/v1/extractionRules/0000000000000001
```

### Impact on queries

When a FER is applied, the extracted fields are available without explicit parsing in queries:
```sumo
// With FER in place:
_sourceCategory=prod/web/apache
| count by clientIp, method, uri

// Without FER (must parse manually):
_sourceCategory=prod/web/apache
| parse regex "(?<clientIp>[\d.]+) .* \"(?<method>\w+) (?<uri>\S+)"
| count by clientIp, method, uri
```

---

## Scheduled Views API

Scheduled views pre-aggregate query results on a schedule and store them in a dedicated index, enabling fast analytics on high-volume data.

### List all scheduled views

```http
GET /api/v1/scheduledViews
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "id": "0000000000000001",
      "indexName": "hourly_error_counts",
      "query": "_sourceCategory=prod/* | timeslice 1h | count by _timeslice, _sourceHost | sort _timeslice",
      "startTime": "2024-01-01T00:00:00Z",
      "retentionPeriod": 90,
      "dataForwardingId": null,
      "status": "Active",
      "totalBytes": 10240000,
      "createdAt": "2024-01-01T00:00:00Z"
    }
  ]
}
```

### Key scheduled view fields

| Field | Description |
|-------|-------------|
| `indexName` | Name used to query the view: `_view=hourly_error_counts` |
| `query` | The aggregation query that populates the view |
| `startTime` | When the view started collecting data |
| `retentionPeriod` | Days of pre-aggregated data retained |
| `status` | `Active`, `Building`, `Paused`, `Cancelled` |
| `totalBytes` | Current storage footprint |

### Querying a scheduled view

```sumo
_view=hourly_error_counts
| where _timeslice > "2024-05-01 00:00:00"
| sum(_count) by _sourceHost
```

---

## Common Administrative Workflows

### Understand what _index values are available

Fetch all partitions → extract `name` values → these are valid `_index=<name>` targets in queries.

### Audit data routing coverage

1. Fetch all partitions and their `routingExpression` values
2. Map source categories to which partition they route to
3. Identify source categories with no explicit partition → they land in the default partition

### Find FERs that affect a specific source category

```javascript
fers.filter(fer => fer.scope.includes("prod/app") && fer.enabled)
```

### Identify scheduled views as query optimization opportunities

When a user runs an expensive repeated aggregation query:
1. Check if a scheduled view already exists with that query (exact or equivalent)
2. If yes, rewrite the user's query to use `_view=<indexName>` instead
3. If no, recommend creating a scheduled view for frequently-run expensive queries

---

## Relationship Between Metadata Concepts

```
Log message arrives
    ↓
Custom Fields applied (from collector/source config)
    ↓
Field Extraction Rules evaluated (scope match → parse fields)
    ↓
Partition routing expression evaluated → stored in partition (_index)
    ↓
Scheduled views may aggregate and store in _view
    ↓
Search queries reference: _sourceCategory, _index, _view, custom fields
```

Understanding this pipeline helps users write efficient queries and admins govern data correctly.

---

## Common Pitfalls

- **`_index` vs `_view`**: `_index` queries a partition (raw data), `_view` queries a scheduled view (pre-aggregated). They serve different purposes
- **Partition `name` is the `_index` value**: The partition's `name` field becomes the value used in `_index=<name>` queries
- **FERs apply at ingest, not at search time**: If a FER was added after logs arrived, the old logs won't have the extracted fields
- **Scheduled view `startTime` limits history**: Queries against `_view=<name>` can only go back to `startTime`
- **`retentionPeriod: -1`**: Means the account-level default retention applies — not that data is kept forever
- **Disabled fields**: Custom fields with `state: "Disabled"` are not populated on new messages — existing log messages that had the field retain it
