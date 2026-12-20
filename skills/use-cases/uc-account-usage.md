---
name: uc-account-usage
description: Retrieve Sumo Logic account status, ingest forecasts, and generate detailed credits usage reports using the Account Management API
---

# Use Case: Account and Usage Reporting

## When to use
- Admin wants to understand current account configuration and capabilities
- Generate a credits consumption report for a billing period
- Get an ingest forecast to project future usage
- Retrieve account subdomain and org URL
- Verify what account-level features are enabled

**Prerequisite**: `sumo-general-best-practices.md`. Most operations require Admin role.

---

## API Reference

| Operation | Method | Endpoint |
|-----------|--------|----------|
| Get account status | GET | `/api/v1/account/status` |
| Get account owner | GET | `/api/v1/account/accountOwner` |
| Get subdomain | GET | `/api/v1/account/subdomain` |
| Get usage forecast | GET | `/api/v1/account/usageForecast?numberOfDays={n}` |
| Start usage report | POST | `/api/v1/account/usage/report` |
| Check report status | GET | `/api/v1/account/usage/report/{jobId}/status` |
| Get report download URL | GET | `/api/v1/account/usage/report/{jobId}/result` |

---

## Account Status

```http
GET /api/v1/account/status
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "accountActivated": true,
  "planType": "Enterprise",
  "pricingModel": "Credits",
  "canUpdatePlan": false,
  "canManageCredits": true,
  "isOnboardingComplete": true,
  "capabilities": {
    "cloudSiem": true,
    "flex": true,
    "infrequentTier": true,
    "traces": false
  }
}
```

Use this to confirm:
- Which data tiers are available (`flex`, `infrequentTier`)
- Whether cloud SIEM is enabled
- The pricing model (`Credits` vs legacy `GB/day`)

---

## Account Owner

```http
GET /api/v1/account/accountOwner
```

Response:
```json
{
  "ownerId": "0000000000000001"
}
```

Resolve this to a name/email via `GET /api/v1/users/{ownerId}`.

---

## Subdomain / Org URL

```http
GET /api/v1/account/subdomain
```

Response:
```json
{
  "subdomain": "acme-corp",
  "url": "https://acme-corp.us2.sumologic.com"
}
```

Use this to construct web UI deep-links for users.

---

## Usage Forecast

```http
GET /api/v1/account/usageForecast?numberOfDays=30
Authorization: Basic <base64(accessId:accessKey)>
```

**`numberOfDays` options**: 7, 28, 90, or any positive integer.

Response structure (varies by account):
```json
{
  "forecastedUsage": 1250.5,
  "unit": "Credits",
  "forecastedDailyAverage": 41.7,
  "historicalDailyAverage": 38.2,
  "trendDirection": "Increasing",
  "projectedOverage": 50.5,
  "forecastedUsageByTier": {
    "Continuous": 800.0,
    "Infrequent": 300.0,
    "Flex": 150.5
  }
}
```

Present this to admins as:
- Current daily average vs. forecasted daily average
- Whether the account is trending toward quota overage
- Breakdown by data tier

---

## Credits Usage Report (Async Job)

Generates a detailed CSV breakdown of credits consumption. Uses the async job pattern.

### Step 1: Start the report job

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

Response: `{ "id": "reportJobId" }`

**Parameters:**

| Field | Required | Description |
|-------|----------|-------------|
| `startDate` | Yes | ISO date `YYYY-MM-DD` — start of billing period |
| `endDate` | Yes | ISO date `YYYY-MM-DD` — end of billing period |
| `reportType` | Yes | Always `"Credits"` for credits-based accounts |

### Step 2: Poll status

```http
GET /api/v1/account/usage/report/{reportJobId}/status
```

Poll every 5 seconds. Terminal states: `Success`, `Failed`.

### Step 3: Get download URL

```http
GET /api/v1/account/usage/report/{reportJobId}/result
```

Response:
```json
{
  "url": "https://s3.amazonaws.com/...presigned..."
}
```

### Step 4: Download the CSV

Fetch the presigned S3 URL directly. **Do NOT send the `Authorization` header** — the URL is pre-authenticated.

```http
GET {presignedS3Url}
```

The CSV contains day-by-day credits consumption broken down by:
- Data tier (Continuous, Infrequent, Flex)
- Feature area (log analytics, metrics, traces, etc.)

---

## Typical Admin Workflow

1. Get account status → confirm tier availability and pricing model
2. Get usage forecast (28 days) → identify trend
3. If over budget or trend is alarming:
   - Generate a credits report for the last 30 days
   - Cross-reference with data volume analysis (see `uc-data-volume.md`) to find top contributors
   - Cross-reference with search audit (see `uc-search-audit.md`) to identify expensive queries
4. Surface actionable findings: top ingest sources, expensive scheduled searches, underutilized data

---

## Common Pitfalls

- **Date format**: `startDate`/`endDate` must be `YYYY-MM-DD` — not epoch ms, not ISO8601 with time
- **S3 URL authentication**: The presigned URL expires (typically 1 hour). Do not cache it — use it immediately after fetching
- **Report covers the requested date range only**: If the billing period started before `startDate`, the report will not include earlier data
- **`numberOfDays` for forecast**: Longer windows give less reliable projections — 28 days is a good balance for monthly planning
- **`canManageCredits: false`**: If this is false in the account status, the user may not be able to view quota or report data — surface this as a permissions issue
