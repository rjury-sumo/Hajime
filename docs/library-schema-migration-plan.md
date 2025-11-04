# Library Database Schema Migration Plan

## Overview
Enhance the library cache database schema to include a `path` column for more efficient filtering and querying. The `parentId` column already exists but this plan includes migration strategy considerations.

## Current Schema Analysis

### Existing Schema (v1)
```sql
CREATE TABLE content_items (
    id TEXT PRIMARY KEY,
    profile TEXT NOT NULL,
    name TEXT NOT NULL,
    itemType TEXT NOT NULL,
    parentId TEXT,              -- Already exists
    description TEXT,
    createdAt TEXT,
    createdBy TEXT,
    modifiedAt TEXT,
    modifiedBy TEXT,
    hasChildren INTEGER DEFAULT 0,
    childrenFetched INTEGER DEFAULT 0,
    permissions TEXT,
    lastFetched TEXT NOT NULL
);

CREATE INDEX idx_profile_parent ON content_items(profile, parentId);
CREATE INDEX idx_profile_type ON content_items(profile, itemType);
CREATE INDEX idx_last_fetched ON content_items(lastFetched);
```

### Current Path Calculation
Currently, paths are calculated on-the-fly using `getContentPath(id)` which:
- Walks up the parent chain recursively
- Queries database for each parent item
- Reconstructs path from root to item
- O(depth) complexity for each query

**Files using `getContentPath`:**
- `src/commands/viewLibraryContent.ts` - For displaying breadcrumb paths
- `src/commands/personalFolder.ts` - For showing item locations
- `src/views/libraryNodeDetailsWebview.ts` - For detail views
- `src/views/dashboardsWebviewProvider.ts` - For import operations
- `src/api/content.ts` - For API path construction

## Proposed Schema (v2)

### New Schema
```sql
CREATE TABLE content_items (
    id TEXT PRIMARY KEY,
    profile TEXT NOT NULL,
    name TEXT NOT NULL,
    itemType TEXT NOT NULL,
    parentId TEXT,              -- Existing: null for root items
    path TEXT,                  -- NEW: Full path from root (e.g., "/Personal/Dashboards/MyDashboard")
    description TEXT,
    createdAt TEXT,
    createdBy TEXT,
    modifiedAt TEXT,
    modifiedBy TEXT,
    hasChildren INTEGER DEFAULT 0,
    childrenFetched INTEGER DEFAULT 0,
    permissions TEXT,
    lastFetched TEXT NOT NULL
);

-- Existing indexes
CREATE INDEX idx_profile_parent ON content_items(profile, parentId);
CREATE INDEX idx_profile_type ON content_items(profile, itemType);
CREATE INDEX idx_last_fetched ON content_items(lastFetched);

-- New indexes for path-based queries
CREATE INDEX idx_profile_path ON content_items(profile, path);
CREATE INDEX idx_path_search ON content_items(path);
```

### Path Field Specification
- **Format**: UNIX-style paths with forward slashes
- **Root items**: Start with `/` (e.g., `/Personal`, `/Global`)
- **Nested items**: Full hierarchical path (e.g., `/Personal/Dashboards/Q4 Analysis`)
- **Special nodes**:
  - Personal: `/Personal` or `/Library/Users/{email}`
  - Global: `/Global`
  - Installed Apps: `/Installed Apps`
- **Nullable**: Yes - null if path cannot be determined (for orphaned items)
- **Max length**: Approximately 1000 characters (Sumo Logic path limit)

### Benefits
1. **Performance**: O(1) path lookup instead of O(depth) traversal
2. **Filtering**: Direct SQL filtering by path prefix
3. **Searching**: Can search items by path pattern
4. **Sorting**: Can sort by path for hierarchical display
5. **Analytics**: Can analyze content distribution by path

## Migration Strategy

### Schema Versioning System

#### Version Tracking Table
```sql
CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL,
    description TEXT
);
```

#### Migration Files Structure
```
src/database/migrations/
  ├── 001_initial_schema.ts
  ├── 002_add_path_column.ts
  └── README.md
```

### Migration Implementation

#### 1. Database Version Manager
Create `src/database/migrationManager.ts`:

```typescript
export interface Migration {
    version: number;
    description: string;
    up: (db: Database.Database) => void;
    down?: (db: Database.Database) => void;
}

export class MigrationManager {
    private db: Database.Database;
    private migrations: Migration[] = [];

    constructor(db: Database.Database) {
        this.db = db;
        this.initializeVersionTable();
        this.registerMigrations();
    }

    private initializeVersionTable(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL,
                description TEXT
            )
        `);
    }

    getCurrentVersion(): number {
        const row = this.db.prepare(
            'SELECT MAX(version) as version FROM schema_version'
        ).get() as any;
        return row?.version || 0;
    }

    migrate(targetVersion?: number): void {
        const currentVersion = this.getCurrentVersion();
        const target = targetVersion || this.getLatestVersion();

        if (currentVersion >= target) {
            console.log(`Already at version ${currentVersion}`);
            return;
        }

        // Run migrations in order
        const migrationsToRun = this.migrations
            .filter(m => m.version > currentVersion && m.version <= target)
            .sort((a, b) => a.version - b.version);

        this.db.transaction(() => {
            for (const migration of migrationsToRun) {
                console.log(`Applying migration ${migration.version}: ${migration.description}`);
                migration.up(this.db);

                this.db.prepare(`
                    INSERT INTO schema_version (version, applied_at, description)
                    VALUES (?, ?, ?)
                `).run(migration.version, new Date().toISOString(), migration.description);
            }
        })();

        console.log(`Migrated from version ${currentVersion} to ${target}`);
    }
}
```

#### 2. Migration: Add Path Column (Version 2)
Create `src/database/migrations/002_add_path_column.ts`:

```typescript
import { Migration } from '../migrationManager';
import Database from 'better-sqlite3';

export const addPathColumn: Migration = {
    version: 2,
    description: 'Add path column for efficient path-based queries',

    up: (db: Database.Database) => {
        // Add path column (nullable initially)
        db.exec(`
            ALTER TABLE content_items ADD COLUMN path TEXT;
        `);

        // Create index for path queries
        db.exec(`
            CREATE INDEX IF NOT EXISTS idx_profile_path ON content_items(profile, path);
            CREATE INDEX IF NOT EXISTS idx_path_search ON content_items(path);
        `);

        // Populate path for existing items
        // This requires a recursive query or procedural approach
        populatePathsForExistingItems(db);
    },

    down: (db: Database.Database) => {
        // Rollback: drop indexes and column
        db.exec(`
            DROP INDEX IF EXISTS idx_profile_path;
            DROP INDEX IF EXISTS idx_path_search;
        `);

        // Note: SQLite doesn't support DROP COLUMN in older versions
        // Would need to recreate table without path column
        // For simplicity, we won't implement rollback
        throw new Error('Rollback not supported for this migration');
    }
};

function populatePathsForExistingItems(db: Database.Database) {
    // Get all profiles
    const profiles = db.prepare(
        'SELECT DISTINCT profile FROM content_items'
    ).all() as Array<{ profile: string }>;

    for (const { profile } of profiles) {
        // Process items level by level, starting from root
        let processedCount = 0;
        let lastCount = -1;

        // Keep processing until no more items are updated
        while (processedCount !== lastCount) {
            lastCount = processedCount;

            // Update items whose parent already has a path (or is root)
            const result = db.prepare(`
                UPDATE content_items
                SET path = CASE
                    WHEN parentId = '0000000000000000' OR parentId IS NULL THEN '/' || name
                    ELSE (
                        SELECT parent.path || '/' || content_items.name
                        FROM content_items AS parent
                        WHERE parent.id = content_items.parentId
                            AND parent.profile = content_items.profile
                            AND parent.path IS NOT NULL
                    )
                END
                WHERE profile = ?
                    AND path IS NULL
                    AND (
                        parentId = '0000000000000000'
                        OR parentId IS NULL
                        OR EXISTS (
                            SELECT 1 FROM content_items AS parent
                            WHERE parent.id = content_items.parentId
                                AND parent.profile = content_items.profile
                                AND parent.path IS NOT NULL
                        )
                    )
            `).run(profile);

            processedCount += result.changes;

            console.log(`Populated ${processedCount} paths for profile ${profile}`);

            // Safety check to avoid infinite loop
            if (processedCount > 100000) {
                console.warn(`Too many items for profile ${profile}, stopping`);
                break;
            }
        }

        // Check for items that still don't have paths (orphaned items)
        const orphanedCount = db.prepare(`
            SELECT COUNT(*) as count
            FROM content_items
            WHERE profile = ? AND path IS NULL
        `).get(profile) as { count: number };

        if (orphanedCount.count > 0) {
            console.warn(`${orphanedCount.count} orphaned items found in profile ${profile} (no path)`);
        }
    }
}
```

### Updated LibraryCacheDB Class

#### Modified Interface
```typescript
export interface ContentItem {
    id: string;
    profile: string;
    name: string;
    itemType: string;
    parentId: string;
    path?: string;              // NEW: Full hierarchical path
    description?: string;
    createdAt?: string;
    createdBy?: string;
    modifiedAt?: string;
    modifiedBy?: string;
    hasChildren: boolean;
    childrenFetched: boolean;
    permissions?: string[];
    lastFetched: string;
}
```

#### Updated Methods

**Constructor Changes:**
```typescript
constructor(dbPath: string, profileName: string) {
    // ... existing code ...

    // Run migrations
    const migrationManager = new MigrationManager(this.db);
    migrationManager.migrate(); // Migrate to latest version
}
```

**New Helper Method:**
```typescript
/**
 * Calculate path for an item based on its parent chain
 */
private calculatePath(item: ContentItem, db: LibraryCacheDB): string {
    // If already has path, return it
    if (item.path) {
        return item.path;
    }

    // If root or no parent, path is just the name
    if (!item.parentId || item.parentId === '0000000000000000') {
        return '/' + item.name;
    }

    // Get parent and build path
    const parent = db.getContentItem(item.parentId);
    if (!parent) {
        // Orphaned item - return just name with warning
        console.warn(`Orphaned item ${item.id} - parent ${item.parentId} not found`);
        return '/' + item.name;
    }

    const parentPath = this.calculatePath(parent, db);
    return parentPath + '/' + item.name;
}
```

**Updated upsertContentItem:**
```typescript
upsertContentItem(item: ContentItem): void {
    // Calculate path if not provided
    if (!item.path && item.parentId) {
        item.path = this.calculatePath(item, this);
    } else if (!item.path) {
        item.path = '/' + item.name; // Root item
    }

    const stmt = this.db.prepare(`
        INSERT INTO content_items (
            id, profile, name, itemType, parentId, path, description,
            createdAt, createdBy, modifiedAt, modifiedBy,
            hasChildren, childrenFetched, permissions, lastFetched
        ) VALUES (
            @id, @profile, @name, @itemType, @parentId, @path, @description,
            @createdAt, @createdBy, @modifiedAt, @modifiedBy,
            @hasChildren, @childrenFetched, @permissions, @lastFetched
        )
        ON CONFLICT(id) DO UPDATE SET
            profile = @profile,
            name = @name,
            itemType = @itemType,
            parentId = @parentId,
            path = @path,
            description = @description,
            createdAt = @createdAt,
            createdBy = @createdBy,
            modifiedAt = @modifiedAt,
            modifiedBy = @modifiedBy,
            hasChildren = @hasChildren,
            childrenFetched = @childrenFetched,
            permissions = @permissions,
            lastFetched = @lastFetched
    `);

    stmt.run({
        id: item.id,
        profile: item.profile,
        name: item.name,
        itemType: item.itemType,
        parentId: item.parentId || null,
        path: item.path || null,
        description: item.description || null,
        // ... rest of fields
    });
}
```

**New Query Methods:**
```typescript
/**
 * Get items by path prefix (e.g., all items under /Personal/Dashboards)
 */
getItemsByPathPrefix(pathPrefix: string): ContentItem[] {
    const stmt = this.db.prepare(`
        SELECT * FROM content_items
        WHERE profile = ?
            AND path LIKE ?
        ORDER BY path ASC
    `);

    const rows = stmt.all(this.profileName, pathPrefix + '%') as any[];
    return rows.map(row => this.rowToContentItem(row));
}

/**
 * Get items by exact path
 */
getItemByPath(path: string): ContentItem | null {
    const stmt = this.db.prepare(`
        SELECT * FROM content_items
        WHERE profile = ? AND path = ?
    `);

    const row = stmt.get(this.profileName, path) as any;
    return row ? this.rowToContentItem(row) : null;
}

/**
 * Search items by path pattern
 */
searchByPath(pattern: string, limit: number = 50): ContentItem[] {
    const stmt = this.db.prepare(`
        SELECT * FROM content_items
        WHERE profile = ? AND path LIKE ?
        ORDER BY path ASC
        LIMIT ?
    `);

    const rows = stmt.all(this.profileName, `%${pattern}%`, limit) as any[];
    return rows.map(row => this.rowToContentItem(row));
}

/**
 * Get all items at a specific depth in the hierarchy
 */
getItemsByDepth(depth: number): ContentItem[] {
    const stmt = this.db.prepare(`
        SELECT * FROM content_items
        WHERE profile = ?
            AND path IS NOT NULL
            AND (LENGTH(path) - LENGTH(REPLACE(path, '/', ''))) = ?
        ORDER BY path ASC
    `);

    const rows = stmt.all(this.profileName, depth) as any[];
    return rows.map(row => this.rowToContentItem(row));
}
```

## Updates Required in Other Components

### 1. Library Explorer Caching
**File:** `src/views/libraryExplorer.ts`

Update `cacheChildren()` to pass path information:
```typescript
private cacheChildren(
    children: any[],
    parentId: string,
    parentPath: string,  // NEW parameter
    profileName: string,
    db: LibraryCacheDB,
    timestamp: string
): void {
    db.deleteChildren(parentId);

    const items: ContentItem[] = children.map(child => ({
        id: child.id,
        profile: profileName,
        name: child.name || child.id || 'Unnamed',
        itemType: child.itemType,
        parentId: parentId,
        path: parentPath + '/' + child.name,  // NEW: Calculate path
        description: child.description,
        // ... rest of fields
    }));

    db.upsertContentItems(items);
}
```

Update all calls to `cacheChildren()` to pass parent path.

### 2. Database Webview
**File:** `src/views/databaseWebviewProvider.ts`

**Add path column to display:**
```typescript
private static async loadProfileData(profileName: string) {
    // ... existing code ...

    const items = db.getAllContentItems();

    // Send to webview with path included
    DatabaseWebviewProvider.currentPanel?.webview.postMessage({
        type: 'dataLoaded',
        data: {
            profileName,
            items: items.map(item => ({
                id: item.id,
                name: item.name,
                type: item.itemType,
                parentId: item.parentId,
                path: item.path || 'Unknown',  // NEW
                hasChildren: item.hasChildren,
                childrenFetched: item.childrenFetched,
                lastFetched: item.lastFetched
            }))
        }
    });
}
```

**Add path filtering UI:**
- Add path column to table
- Add path filter input
- Add "Browse by Path" tree view option
- Add breadcrumb navigation

### 3. View Library Content
**File:** `src/commands/viewLibraryContent.ts`

Replace `getContentPath()` calls with direct path field access:
```typescript
// OLD:
const pathItems = db.getContentPath(contentId);
const libraryPath = pathItems.length > 0 ? '/' + pathItems.map(p => p.name).join('/') : '';

// NEW:
const item = db.getContentItem(contentId);
const libraryPath = item?.path || '';
```

### 4. Recursive Export Reports
**File:** `src/commands/libraryCommands.ts`

Update export statistics to use path field:
```typescript
// When tracking exported items
stats.allItems.push({
    id: child.id,
    name: child.name,
    path: child.path || currentPath,  // Use stored path or calculated path
    itemType: child.itemType,
    status: 'exported'
});
```

## Testing Strategy

### 1. Unit Tests
Create `src/test/database/migration.test.ts`:
- Test migration from v1 to v2
- Test path population for various hierarchies
- Test orphaned item handling
- Test rollback scenarios (if implemented)

### 2. Integration Tests
- Test with real profile databases
- Test path calculation for complex hierarchies
- Test special node paths (Personal, Global, etc.)
- Test path-based queries and filtering

### 3. Migration Testing
1. Create test database with v1 schema and sample data
2. Run migration
3. Verify all items have correct paths
4. Verify queries work correctly
5. Verify webview displays correctly

## Implementation Phases

### Phase 1: Migration Infrastructure (Week 1)
- [ ] Create migration manager system
- [ ] Create schema version table
- [ ] Implement version checking
- [ ] Create migration #1 (initial schema baseline)
- [ ] Create migration #2 (add path column)
- [ ] Test migration on sample databases

### Phase 2: Database Layer (Week 1-2)
- [ ] Update ContentItem interface
- [ ] Update LibraryCacheDB constructor
- [ ] Implement path calculation logic
- [ ] Update upsertContentItem method
- [ ] Implement new path-based query methods
- [ ] Update rowToContentItem to include path
- [ ] Add unit tests for new methods

### Phase 3: Caching Updates (Week 2)
- [ ] Update libraryExplorer cacheChildren()
- [ ] Update cacheExportedContentWithAlias()
- [ ] Update cacheGlobalFolderFlat()
- [ ] Update recursive fetch functions
- [ ] Ensure paths are populated for all cache operations
- [ ] Test with various folder structures

### Phase 4: Command Updates (Week 3)
- [ ] Update viewLibraryContent command
- [ ] Update personalFolder commands
- [ ] Update export commands
- [ ] Remove old getContentPath() traversals
- [ ] Replace with direct path field access
- [ ] Test all commands with new schema

### Phase 5: Webview Updates (Week 3-4)
- [ ] Update database webview HTML/CSS
- [ ] Add path column to table
- [ ] Implement path filtering
- [ ] Add breadcrumb navigation
- [ ] Add "Browse by Path" tree view
- [ ] Update libraryNodeDetailsWebview
- [ ] Test all webview functionality

### Phase 6: Testing & Documentation (Week 4)
- [ ] Write migration tests
- [ ] Test with real production databases
- [ ] Create migration guide for users
- [ ] Update CHANGELOG
- [ ] Document new query methods
- [ ] Performance testing

## Rollout Strategy

### Development
1. Implement behind feature flag initially
2. Test with development databases
3. Create backup/restore utilities

### Beta Testing
1. Release to small group of users
2. Monitor for migration issues
3. Gather feedback on new features

### Production Release
1. Auto-backup existing databases before migration
2. Migration runs automatically on first use
3. Log migration results for debugging
4. Provide manual migration command if needed

## Performance Considerations

### Migration Performance
- Path population is O(n × depth) worst case
- Use transactions to ensure atomicity
- Batch updates where possible
- Estimate ~1000 items/second migration speed

### Query Performance
- Path-based queries are O(log n) with index
- Significantly faster than recursive traversal
- Enables new features like path autocomplete
- Better scalability for large libraries

## Risk Mitigation

### Risks
1. **Migration Failure**: Database corruption during migration
2. **Data Loss**: Items lose path information
3. **Performance**: Migration takes too long for large databases
4. **Compatibility**: Breaks existing installations

### Mitigations
1. **Automatic Backups**: Back up database before migration
2. **Transactional Migration**: Rollback on error
3. **Progress Tracking**: Show migration progress for large databases
4. **Version Compatibility**: Support reading v1 databases without migration (read-only mode)
5. **Manual Recovery**: Provide tools to rebuild paths if needed

## Future Enhancements

### Post-Migration Features
1. **Path Autocomplete**: In search and filter UIs
2. **Path-based Permissions**: Show only paths user has access to
3. **Path Analytics**: Content distribution by folder
4. **Bulk Operations**: Move/copy by path pattern
5. **Path Shortcuts**: Bookmark frequently used paths
6. **Virtual Folders**: Create views based on path filters

## Conclusion

This migration plan provides a robust, tested approach to enhancing the library database schema with path support while maintaining backward compatibility and data integrity. The phased implementation approach allows for incremental testing and reduces risk of breaking changes.
