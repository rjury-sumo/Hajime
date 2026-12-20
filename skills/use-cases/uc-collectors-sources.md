---
name: uc-collectors-sources
description: Enumerate and inspect Sumo Logic collectors and sources — list all deployed collectors, check source configurations, and audit data collection coverage
---

# Use Case: Collectors and Sources

## When to use
- Admin wants to inventory all data collection agents
- Verify which hosts are collecting logs and from which paths
- Audit source configurations for a specific collector
- Find collectors that are offline or not sending data
- Map collectors to source categories for data governance

**Prerequisite**: `sumo-general-best-practices.md`. Requires `View Collectors` or `Manage Collectors` capability.

---

## API Reference

| Operation | Method | Endpoint |
|-----------|--------|----------|
| List collectors | GET | `/api/v1/collectors?limit=1000&offset=0` |
| List collectors (filtered) | GET | `/api/v1/collectors?limit=1000&filter=Installed` |
| Get collector by ID | GET | `/api/v1/collectors/{collectorId}` |
| List sources for collector | GET | `/api/v1/collectors/{collectorId}/sources?limit=1000&offset=0` |

Uses **offset-based pagination** — see `sumo-general-best-practices.md`.

---

## Collectors API

### List all collectors

```http
GET /api/v1/collectors?limit=1000&offset=0
Authorization: Basic <base64(accessId:accessKey)>
```

**Filter options** (via `filter` query param):

| Filter value | Returns |
|-------------|---------|
| *(omit)* | All collectors (Installed + Hosted) |
| `Installed` | Only on-premise/agent-based collectors |
| `Hosted` | Only hosted (cloud-based) collectors |

Response:
```json
{
  "collectors": [
    {
      "id": 12345678,
      "name": "prod-web-01",
      "collectorType": "Installable",
      "osName": "Linux",
      "osVersion": "Ubuntu 22.04",
      "alive": true,
      "lastSeenAlive": 1715000000000,
      "category": "prod/web",
      "hostName": "web-01.prod.example.com",
      "timeZone": "UTC",
      "ephemeral": false,
      "sourceSyncMode": "UI",
      "collectorVersion": "19.431-12",
      "links": [
        { "rel": "sources", "href": "/api/v1/collectors/12345678/sources" }
      ]
    }
  ]
}
```

Paginate: increment `offset` by `limit` until the `collectors` array is empty.

### Key collector fields

| Field | Type | Description |
|-------|------|-------------|
| `id` | int | Unique collector ID |
| `name` | string | Collector display name |
| `collectorType` | string | `Installable` (agent) or `Hosted` (cloud) |
| `alive` | bool | `true` = collector recently contacted Sumo |
| `lastSeenAlive` | long (ms) | Last heartbeat timestamp |
| `hostName` | string | Fully qualified hostname of the collecting machine |
| `category` | string | Default source category for this collector |
| `osName` | string | Operating system |
| `collectorVersion` | string | Installed agent version |
| `ephemeral` | bool | `true` = collector auto-deletes when offline |

### Get a specific collector

```http
GET /api/v1/collectors/12345678
```

Returns:
```json
{
  "collector": { ...full collector object... }
}
```

Note: the response wraps the object in a `"collector"` key (singular).

---

## Sources API

### List sources for a collector

```http
GET /api/v1/collectors/12345678/sources?limit=1000&offset=0
```

Response:
```json
{
  "sources": [
    {
      "id": 98765432,
      "name": "Apache Access Logs",
      "sourceType": "LocalFile",
      "category": "prod/web/apache",
      "pathExpression": "/var/log/apache2/access.log*",
      "alive": true,
      "automaticDateParsing": true,
      "multilineProcessingEnabled": true,
      "encoding": "UTF-8",
      "filters": []
    }
  ]
}
```

### Key source fields

| Field | Type | Description |
|-------|------|-------------|
| `id` | int | Unique source ID |
| `name` | string | Source display name |
| `sourceType` | string | See source types below |
| `category` | string | Source category (overrides collector default if set) |
| `alive` | bool | `true` = source is actively collecting |
| `pathExpression` | string | File path or glob (LocalFile sources) |
| `url` | string | Endpoint URL (HTTP sources) |
| `filters` | array | Include/exclude rules applied to logs |
| `multilineProcessingEnabled` | bool | Whether multiline detection is on |
| `encoding` | string | Character encoding |

### Common source types

| sourceType | Description |
|------------|-------------|
| `LocalFile` | File-based collection via installed collector |
| `RemoteFileV2` | Remote file collection |
| `Syslog` | Syslog listener |
| `HTTP` | HTTP endpoint (logs POSTed to Sumo) |
| `DockerLog` | Docker container logs |
| `StreamingMetrics` | Metrics ingest |
| `LocalWindowsEventLog` | Windows Event Log |
| `Script` | Script output collection |

---

## Common Administrative Workflows

### Full inventory: all collectors and their sources

1. Fetch all collectors (paginate to completion)
2. For each collector, fetch its sources
3. Build a flat list: `collectorName | hostName | sourceName | sourceType | category | path | alive`

**Rate limit**: 1000+ collectors is possible. Use offset pagination and stay within 4 req/sec.

### Find offline collectors

```javascript
collectors.filter(c => !c.alive || (Date.now() - c.lastSeenAlive > 3600000))
```

Flag collectors with `alive: false` or last seen > 1 hour ago.

### Find collectors running old versions

```javascript
collectors.filter(c => c.collectorVersion < "19.400-0")
```

### Map source categories to hosts

Build a table: `category → [hostName, hostName, ...]` to understand where each `_sourceCategory` originates.

### Find sources with no category set

```javascript
sources.filter(s => !s.category)
```

These sources inherit the collector's default category — flag for review to ensure correct routing.

### Audit for broad path expressions

```javascript
sources.filter(s => s.pathExpression === "/*" || s.pathExpression === "/var/log/*")
```

Overly broad paths may collect unintended files.

---

## Presenting Results

**Collector summary table columns**:
`name` | `hostName` | `collectorType` | `alive` | `lastSeenAlive` (human time) | `osName` | `collectorVersion` | `category`

**Source detail table columns**:
`collectorName` | `sourceName` | `sourceType` | `category` | `pathExpression` | `alive`

Convert `lastSeenAlive` from epoch ms to human-readable format when displaying.

For large deployments, summarize first:
- Total collector count (Installed vs Hosted)
- Offline collector count
- Source count by type
Then offer to drill into specific collectors or categories.

---

## Common Pitfalls

- **Collector ID is an integer**: Unlike most Sumo Logic IDs which are hex strings, collector and source IDs are integers
- **Response wraps in singular key**: `GET /collectors/{id}` returns `{"collector": {...}}` not `{"collectors": [...]}`
- **Hosted collectors have no `hostName`**: Hosted (cloud) collectors don't represent physical machines — `hostName` may be empty
- **Sources `alive` ≠ collector `alive`**: A collector can be alive but an individual source can be failing (e.g., file not found)
- **Large deployments**: Orgs can have 10,000+ collectors. Always paginate fully and consider summarizing results rather than returning all raw data
- **`filter=Installed` is case-sensitive**: Use exactly `Installed` or `Hosted`
