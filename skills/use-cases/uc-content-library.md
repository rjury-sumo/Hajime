---
name: uc-content-library
description: Navigate, inspect, and export Sumo Logic content library items — folders, saved searches, dashboards — using the Content Library API
---

# Use Case: Content Library Management

## When to use
- User wants to browse or find saved searches and dashboards in the library
- Export content for backup, migration, or review
- Get the path or ID of a specific content item
- Enumerate the Admin Recommended, Global, or Installed Apps folders

**Prerequisite**: `sumo-general-best-practices.md` — uses the async job pattern.

---

## API Reference

Base path: `/api/v2/content/`

| Operation | Method | Endpoint |
|-----------|--------|----------|
| Get personal folder | GET | `/api/v2/content/folders/personal` |
| Get folder by ID | GET | `/api/v2/content/folders/{folderId}` |
| Get content by path | GET | `/api/v2/content/path?path={encodedPath}` |
| Get path by content ID | GET | `/api/v2/content/{contentId}/path` |
| Start export | POST | `/api/v2/content/{contentId}/export` |
| Check export status | GET | `/api/v2/content/{contentId}/export/{jobId}/status` |
| Get export result | GET | `/api/v2/content/{contentId}/export/{jobId}/result` |
| Get Admin Recommended folder | GET | `/api/v2/content/folders/adminRecommended` |
| Get Global folder | GET | `/api/v2/content/folders/global` |
| Get Installed Apps folder | GET | `/api/v2/content/folders/installedApps` |

---

## Content Item Structure

All content items share a common envelope:

```json
{
  "id": "0000000000ABC123",
  "name": "My Dashboard",
  "itemType": "Dashboard",
  "description": "",
  "createdAt": "2024-01-15T10:00:00Z",
  "createdBy": "0000000000000001",
  "modifiedAt": "2024-03-20T14:30:00Z",
  "modifiedBy": "0000000000000002",
  "permissions": ["Read", "Write", "Manage"]
}
```

**`itemType` values**: `Folder`, `Search`, `Dashboard`, `Report`, `Lookups`

Folders additionally include:
```json
{
  "children": [ { ...item }, { ...item } ]
}
```

---

## Use Cases and Procedures

### Browse personal folder

```http
GET /api/v2/content/folders/personal
```

Returns the user's personal folder including immediate `children`. To traverse deeply, recursively call `GET /api/v2/content/folders/{folderId}` for each child folder.

**Rate limit consideration**: Apply 250ms delays between folder fetch calls when traversing deep hierarchies (≥4 req/sec limit).

### Find content by path

```http
GET /api/v2/content/path?path=%2FLibrary%2FUsers%2Fjane%40example.com%2FMy%20Dashboard
```

Path format: `/Library/Users/{email}/{folderOrItemName}`

URL-encode the path. Returns the full content item if found.

### Get the path for a known content ID

```http
GET /api/v2/content/0000000000ABC123/path
```

Returns: `{ "path": "/Library/Users/jane@example.com/My Dashboard" }`

### Export a content item (full JSON with all query/panel definitions)

This uses the async job pattern:

1. **Start export**
```http
POST /api/v2/content/0000000000ABC123/export
Content-Type: application/json

{}
```
Response: `{ "id": "exportJobId" }`

2. **Poll status** (every 2 seconds)
```http
GET /api/v2/content/0000000000ABC123/export/{exportJobId}/status
```
Response:
```json
{ "status": "InProgress" }
```
Terminal states: `Success`, `Failed`

3. **Fetch result**
```http
GET /api/v2/content/0000000000ABC123/export/{exportJobId}/result
```
Returns the full content definition as JSON (importable via the import API).

### Access special system folders

These folders use a slightly different async pattern — start the operation, then poll for result:

**Admin Recommended**:
```http
GET /api/v2/content/folders/adminRecommended
→ { "id": "jobId" }

GET /api/v2/content/folders/adminRecommended/{jobId}/status
GET /api/v2/content/folders/adminRecommended/{jobId}/result
```

Same pattern applies for `global` and `installedApps`.

---

## Recursive Folder Export

To export an entire folder tree:

1. Get the root folder and its `children`
2. For each child that is a `Folder`, recursively fetch its children
3. For each non-folder item, run the export job to get its full definition
4. Collect all definitions

**Rate limiting is critical**: Space requests at ≥250ms intervals. Large orgs can have thousands of content items.

```
for each item in folder.children:
  if item.itemType == "Folder":
    recurse into item
  else:
    export item (async job → poll → result)
  sleep(250ms)
```

---

## Content Item Metadata Summary

When presenting content items to users, include:

| Field | Display |
|-------|---------|
| `name` | Item name |
| `itemType` | Type (Dashboard, Search, etc.) |
| `createdAt` | Creation date |
| `modifiedAt` | Last modified date |
| `createdBy` | User ID → resolve to email via Users API |
| `id` | Content ID (for copy/export operations) |

Use the Users API (`GET /api/v1/users/{userId}`) to resolve user IDs to human-readable emails when displaying content ownership.

---

## Common Pitfalls

- **Paths are case-sensitive**: `/Library/Users/Jane@example.com` ≠ `/Library/Users/jane@example.com`
- **Personal folder path format**: The personal folder path is `/Library/Users/{email}/` — get the email from the current user's profile
- **Export result ≠ display format**: The exported JSON is the raw content definition for import/export. It is not the rendered dashboard view
- **Children are not recursive by default**: `GET /folders/{id}` returns only immediate children — you must recurse manually
- **Admin Recommended/Global require admin role**: Non-admin users will receive a permissions error
- **Export job IDs are scoped to the content item**: The `exportJobId` must be polled against the same `contentId` that initiated it
