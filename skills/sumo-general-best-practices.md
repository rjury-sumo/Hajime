---
name: sumo-general-best-practices
description: Authentication, regions, pagination, rate limiting, and error handling patterns for all Sumo Logic REST APIs
---

# Sumo Logic API General Best Practices

## When to use
Apply these patterns as the foundation for any Sumo Logic API interaction. All other Sumo Logic skill docs assume familiarity with these conventions.

---

## Authentication

All Sumo Logic APIs use **HTTP Basic Authentication** with an Access ID and Access Key.

```
Authorization: Basic base64(accessId:accessKey)
Content-Type: application/json
```

Access credentials are created in the Sumo Logic UI under **Administration > Security > Access Keys**. Always use credentials with the minimum required permissions for the task.

---

## API Base URLs by Region

| Region | Base URL |
|--------|----------|
| US1 (default) | `https://api.sumologic.com` |
| US2 | `https://api.us2.sumologic.com` |
| EU | `https://api.eu.sumologic.com` |
| AU | `https://api.au.sumologic.com` |
| DE | `https://api.de.sumologic.com` |
| JP | `https://api.jp.sumologic.com` |
| CA | `https://api.ca.sumologic.com` |
| IN | `https://api.in.sumologic.com` |

Always confirm the user's region before constructing API URLs. A request to the wrong regional endpoint will return an authentication error.

---

## Pagination

Two pagination styles are used across different APIs:

### Offset-based (Collectors, Sources)
```
GET /api/v1/collectors?limit=1000&offset=0
GET /api/v1/collectors?limit=1000&offset=1000
```
Continue incrementing `offset` by `limit` until the returned list is empty or shorter than `limit`.

### Token-based / Cursor-based (Users, Roles, Dashboards)
```
GET /api/v1/users?limit=1000
→ response: { "data": [...], "next": "<token>" }

GET /api/v1/users?limit=1000&token=<token>
```
Continue fetching until `next` is absent from the response.

Always page through all results unless the user explicitly requests a subset.

---

## Rate Limiting

- Most APIs allow **4 requests/second** per access credential
- The Search Job API has a separate quota based on account tier
- If you receive HTTP 429, back off and retry after the `Retry-After` header value (or 5 seconds if absent)
- For bulk content export operations, throttle to ≤4 requests/second proactively

---

## Async Job Pattern

Several operations (content export, usage reports) are asynchronous. The standard pattern is:

1. **Start job** — POST to initiate, receive a `jobId`
2. **Poll status** — GET status endpoint every 2 seconds
3. **Check terminal state** — stop polling when status is `Success`, `Failed`, or `Cancelled`
4. **Fetch result** — GET result endpoint once status is `Success`

```
POST  /api/v2/content/{id}/export           → { "id": "jobId" }
GET   /api/v2/content/{id}/export/{jobId}/status  → { "status": "InProgress"|"Success"|"Failed" }
GET   /api/v2/content/{id}/export/{jobId}/result  → <content JSON>
```

Apply a timeout of 5–10 minutes. Surface clear error messages if jobs fail.

---

## Error Handling

| HTTP Status | Meaning | Action |
|-------------|---------|--------|
| 400 | Bad request (malformed query, invalid params) | Report error details to user |
| 401 | Authentication failed | Check credentials and region |
| 403 | Insufficient permissions | Check role capabilities |
| 404 | Resource not found | Verify ID or path |
| 429 | Rate limit exceeded | Retry with backoff |
| 500/503 | Server error | Retry once after brief delay |

Always include the HTTP status code and response body when reporting errors to the user — Sumo Logic error responses contain actionable `message` fields.

---

## Content ID Formats

Sumo Logic content IDs appear in two formats:
- **Decimal**: `0000000000ABC123` (used in most API responses)
- **Hex**: `0000000000abc123` (used in some UI URLs)

Convert between them as needed. The APIs consistently use decimal IDs.

---

## Time Ranges

Search and analytics APIs accept time as **epoch milliseconds**.

Common relative conversions:
```
-15m  → now - 15 * 60 * 1000
-1h   → now - 3600 * 1000
-24h  → now - 86400 * 1000
-7d   → now - 7 * 86400 * 1000
```

Always confirm the intended timezone with the user. Use `UTC` unless the user specifies otherwise. The API accepts a `timeZone` parameter (IANA format, e.g. `America/New_York`).

---

## Common Query Modes

When using the Search Job API, specify `autoParsingMode`:

| Mode | Use case |
|------|----------|
| `AutoParse` | Default — Sumo Logic auto-detects JSON/CSV |
| `Performance` | Faster, less auto-parsing |
| `Intelligence` | Richer parsing, slower |

For most MCP use cases, `AutoParse` is the correct default.
