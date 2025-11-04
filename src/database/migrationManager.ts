import Database from 'better-sqlite3';

/**
 * Database migration definition
 */
export interface Migration {
    version: number;
    description: string;
    up: (db: Database.Database) => void;
}

/**
 * Manages database schema migrations with versioning
 */
export class MigrationManager {
    private db: Database.Database;
    private migrations: Migration[] = [];

    constructor(db: Database.Database) {
        this.db = db;
        this.initializeVersionTable();
        this.registerMigrations();
    }

    /**
     * Create schema_version table if it doesn't exist
     */
    private initializeVersionTable(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS schema_version (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL,
                description TEXT
            )
        `);
    }

    /**
     * Register all available migrations
     */
    private registerMigrations(): void {
        // Migration 1: Baseline - mark current schema as v1
        this.migrations.push({
            version: 1,
            description: 'Initial schema baseline',
            up: (db: Database.Database) => {
                // Current schema is already created by initializeSchema
                // This migration just marks it as version 1
                console.log('[Migration] Schema v1 baseline established');
            }
        });

        // Migration 2: Add path column
        this.migrations.push({
            version: 2,
            description: 'Add path column for efficient path-based queries',
            up: (db: Database.Database) => {
                console.log('[Migration] Adding path column...');

                // Add path column (nullable initially)
                db.exec(`
                    ALTER TABLE content_items ADD COLUMN path TEXT;
                `);

                // Create indexes for path queries
                db.exec(`
                    CREATE INDEX IF NOT EXISTS idx_profile_path ON content_items(profile, path);
                    CREATE INDEX IF NOT EXISTS idx_path_search ON content_items(path);
                `);

                console.log('[Migration] Path column and indexes created');

                // Populate paths for existing items
                this.populatePathsForExistingItems(db);

                console.log('[Migration] Path column migration completed');
            }
        });
    }

    /**
     * Get current schema version
     */
    getCurrentVersion(): number {
        const row = this.db.prepare(
            'SELECT MAX(version) as version FROM schema_version'
        ).get() as { version: number | null };
        return row?.version || 0;
    }

    /**
     * Get latest available migration version
     */
    getLatestVersion(): number {
        return Math.max(...this.migrations.map(m => m.version), 0);
    }

    /**
     * Run migrations to bring database up to target version
     */
    migrate(targetVersion?: number): void {
        const currentVersion = this.getCurrentVersion();
        const target = targetVersion || this.getLatestVersion();

        if (currentVersion >= target) {
            console.log(`[Migration] Already at version ${currentVersion}`);
            return;
        }

        console.log(`[Migration] Migrating from version ${currentVersion} to ${target}`);

        // Get migrations to run
        const migrationsToRun = this.migrations
            .filter(m => m.version > currentVersion && m.version <= target)
            .sort((a, b) => a.version - b.version);

        if (migrationsToRun.length === 0) {
            console.log('[Migration] No migrations to run');
            return;
        }

        // Run migrations in a transaction
        const migrationTransaction = this.db.transaction(() => {
            for (const migration of migrationsToRun) {
                console.log(`[Migration] Applying v${migration.version}: ${migration.description}`);

                try {
                    migration.up(this.db);

                    // Record migration
                    this.db.prepare(`
                        INSERT INTO schema_version (version, applied_at, description)
                        VALUES (?, ?, ?)
                    `).run(migration.version, new Date().toISOString(), migration.description);

                    console.log(`[Migration] v${migration.version} completed successfully`);
                } catch (error) {
                    console.error(`[Migration] Failed to apply v${migration.version}:`, error);
                    throw error; // This will rollback the transaction
                }
            }
        });

        try {
            migrationTransaction();
            console.log(`[Migration] Successfully migrated from v${currentVersion} to v${target}`);
        } catch (error) {
            console.error('[Migration] Migration failed, changes rolled back:', error);
            throw error;
        }
    }

    /**
     * Populate path column for existing items
     * Uses iterative level-by-level approach to handle parent dependencies
     */
    private populatePathsForExistingItems(db: Database.Database): void {
        console.log('[Migration] Populating paths for existing items...');

        // Get all profiles
        const profiles = db.prepare(
            'SELECT DISTINCT profile FROM content_items'
        ).all() as Array<{ profile: string }>;

        for (const { profile } of profiles) {
            console.log(`[Migration] Processing profile: ${profile}`);

            let totalProcessed = 0;
            let iteration = 0;
            const maxIterations = 100; // Safety limit for deep hierarchies

            // Process items level by level
            while (iteration < maxIterations) {
                iteration++;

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

                const changesThisIteration = result.changes;
                totalProcessed += changesThisIteration;

                console.log(`[Migration]   Iteration ${iteration}: ${changesThisIteration} items updated (total: ${totalProcessed})`);

                // If no changes, we're done with this profile
                if (changesThisIteration === 0) {
                    break;
                }
            }

            // Check for orphaned items (items without paths after all iterations)
            const orphanedResult = db.prepare(`
                SELECT COUNT(*) as count
                FROM content_items
                WHERE profile = ? AND path IS NULL
            `).get(profile) as { count: number };

            if (orphanedResult.count > 0) {
                console.warn(`[Migration]   ${orphanedResult.count} orphaned items found in profile ${profile} (no valid parent chain)`);

                // Set path for orphaned items to /Orphaned/{name}
                db.prepare(`
                    UPDATE content_items
                    SET path = '/Orphaned/' || name
                    WHERE profile = ? AND path IS NULL
                `).run(profile);

                console.log(`[Migration]   Orphaned items moved to /Orphaned/ path`);
            }

            console.log(`[Migration] Profile ${profile} completed: ${totalProcessed} paths populated`);
        }

        console.log('[Migration] Path population completed');
    }
}
