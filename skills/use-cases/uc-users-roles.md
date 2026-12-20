---
name: uc-users-roles
description: Enumerate and inspect Sumo Logic users and roles — list all users, check role assignments, audit capabilities, and identify inactive or locked accounts
---

# Use Case: User and Role Management

## When to use
- Admin wants a roster of all users and their status
- Audit which users have which roles
- Review what capabilities a role grants
- Find inactive, locked, or MFA-disabled users
- Resolve user IDs to email addresses (common when enriching content library data)

**Prerequisite**: `sumo-general-best-practices.md`. Requires `Manage Users and Roles` capability or Admin role.

---

## API Reference

| Operation | Method | Endpoint |
|-----------|--------|----------|
| List all users | GET | `/api/v1/users?limit=1000` |
| Get user by ID | GET | `/api/v1/users/{userId}` |
| List all roles | GET | `/api/v2/roles?limit=1000` |
| Get role by ID | GET | `/api/v2/roles/{roleId}` |

Both endpoints use **token-based pagination** — see `sumo-general-best-practices.md`.

---

## Users API

### List all users (with pagination)

```http
GET /api/v1/users?limit=1000
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "id": "0000000000000001",
      "firstName": "Jane",
      "lastName": "Smith",
      "email": "jane@example.com",
      "roleIds": ["0000000000000010", "0000000000000011"],
      "isActive": true,
      "isMfaEnabled": true,
      "isLocked": false,
      "createdAt": "2023-01-15T10:00:00Z",
      "lastLoginTimestamp": "2024-05-01T08:30:00Z"
    }
  ],
  "next": "<paginationToken>"
}
```

Continue fetching with `?limit=1000&token=<paginationToken>` until `next` is absent.

### Get a specific user

```http
GET /api/v1/users/0000000000000001
```

Returns the same user object structure as the list.

### Key user fields

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Unique user ID |
| `email` | string | Login email (unique identifier) |
| `firstName`, `lastName` | string | Display name |
| `roleIds` | array | List of role IDs assigned to this user |
| `isActive` | bool | `false` = deactivated account |
| `isLocked` | bool | `true` = account locked (too many failed logins) |
| `isMfaEnabled` | bool | Whether MFA is configured |
| `lastLoginTimestamp` | string (ISO8601) | Last successful login |
| `createdAt` | string (ISO8601) | Account creation date |

---

## Roles API

### List all roles

```http
GET /api/v2/roles?limit=1000
Authorization: Basic <base64(accessId:accessKey)>
```

Response:
```json
{
  "data": [
    {
      "id": "0000000000000010",
      "name": "Administrator",
      "description": "Full access to all features",
      "filterPredicate": "",
      "capabilities": ["manageContent", "manageUsersAndRoles", "manageCollectors"],
      "users": ["0000000000000001", "0000000000000002"],
      "systemDefined": true,
      "createdAt": "2020-01-01T00:00:00Z",
      "modifiedAt": "2024-01-15T10:00:00Z"
    }
  ],
  "next": "<paginationToken>"
}
```

### Key role fields

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Unique role ID |
| `name` | string | Role display name |
| `capabilities` | array | List of granted capabilities |
| `filterPredicate` | string | Log filter applied to users in this role |
| `users` | array | User IDs assigned this role |
| `systemDefined` | bool | `true` = built-in role, cannot be deleted |

### Common capabilities

| Capability | Description |
|------------|-------------|
| `manageContent` | Create/edit/delete library content |
| `manageUsersAndRoles` | Create/modify users and roles |
| `manageCollectors` | Manage collectors and sources |
| `manageOrganization` | Account-level settings |
| `viewCollectors` | Read-only collector access |
| `downloadSearchResults` | Export search results |
| `manageDataVolumeQuota` | Set data ingest budgets |
| `viewAuditEventIndex` | Access audit logs |
| `manageIndexes` | Create/manage partitions |
| `viewFields` | View custom fields |
| `manageFields` | Create/manage custom fields |

---

## Common Administrative Queries

### Build a user → role mapping

1. Fetch all users (paginate to completion)
2. Fetch all roles (paginate to completion)
3. Build lookup: `roleId → role name + capabilities`
4. For each user, map their `roleIds` to role names

### Find users without MFA

Filter users where `isMfaEnabled === false` and `isActive === true`.

### Find inactive users (no login in 90 days)

```
lastLoginTimestamp < (now - 90 days)  AND  isActive === true
```

Flag these for review — they may be candidates for deactivation.

### Find locked accounts

Filter users where `isLocked === true`.

### Audit users with admin-level roles

1. Identify roles where `capabilities` includes `manageUsersAndRoles` or `manageOrganization`
2. Collect all `users` from those roles
3. Map user IDs to names/emails

### Find roles with a specific capability

```javascript
roles.filter(role => role.capabilities.includes("manageCollectors"))
```

### Resolve user ID to email (for content library enrichment)

Build a map from the users list:
```javascript
const userMap = {};
users.forEach(u => { userMap[u.id] = u.email; });
// then: userMap["0000000000000001"] → "jane@example.com"
```

---

## Presenting Results

**User table columns** (recommended order):
`email` | `firstName lastName` | `isActive` | `isMfaEnabled` | `isLocked` | `roles` (resolved names) | `lastLoginTimestamp`

**Role table columns**:
`name` | `description` | `userCount` | `capabilities` (comma-separated) | `filterPredicate`

For role capabilities, group them by category when displaying:
- **Content**: manageContent, viewContent
- **Administration**: manageUsersAndRoles, manageOrganization
- **Data**: manageCollectors, manageIndexes, manageDataVolumeQuota
- **Security**: viewAuditEventIndex, manageAccessKeys

---

## Common Pitfalls

- **`users` field in role objects may be paginated separately**: For very large roles, the `users` array may not contain all members — use the users list approach (check each user's `roleIds`) for complete membership
- **System-defined roles cannot be deleted**: Check `systemDefined` before attempting any modification
- **`filterPredicate` restricts data access**: Users in roles with a non-empty `filterPredicate` can only see logs matching that filter — relevant for multi-tenant setups
- **Role IDs vs role names**: API responses use IDs everywhere. Always resolve to names before presenting to users
- **Deactivated users still appear in lists**: `isActive: false` users are not deleted — filter them out for "active user" counts
