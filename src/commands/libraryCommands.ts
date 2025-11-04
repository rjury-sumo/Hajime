import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ProfileManager } from '../profileManager';
import { ContentClient } from '../api/content';
import { formatContentId, hexToDecimal } from '../utils/contentId';
import { LibraryCacheDB, createLibraryCacheDB } from '../database/libraryCache';
import { LibraryTreeItem } from '../views/libraryExplorer';

/**
 * Copy content ID (hex format) to clipboard
 */
export async function copyLibraryNodeIdCommand(treeItem: LibraryTreeItem): Promise<void> {
    await vscode.env.clipboard.writeText(treeItem.contentId);
    vscode.window.showInformationMessage(`Copied ID: ${treeItem.contentId}`);
}

/**
 * Copy content path to clipboard
 */
export async function copyLibraryNodePathCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    const profileManager = new ProfileManager(context);
    const profileDir = profileManager.getProfileDirectory(treeItem.profile);
    const db = createLibraryCacheDB(profileDir, treeItem.profile);

    try {
        const path = await buildContentPath(db, treeItem.contentId);
        await vscode.env.clipboard.writeText(path);
        vscode.window.showInformationMessage(`Copied path: ${path}`);
    } finally {
        db.close();
    }
}

/**
 * Build full path from root to item
 */
async function buildContentPath(db: LibraryCacheDB, contentId: string): Promise<string> {
    const pathParts: string[] = [];
    let currentId = contentId;

    // Walk up the tree to build path
    while (currentId && currentId !== '0000000000000000') {
        const item = db.getContentItem(currentId);
        if (!item) {
            break;
        }
        pathParts.unshift(item.name);
        currentId = item.parentId || '';
    }

    return '/' + pathParts.join('/');
}

/**
 * Open library node in Sumo Logic web UI
 */
export async function openLibraryNodeInWebCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    const profileManager = new ProfileManager(context);
    const profiles = await profileManager.getProfiles();
    const profile = profiles.find(p => p.name === treeItem.profile);

    if (!profile) {
        vscode.window.showErrorMessage(`Profile not found: ${treeItem.profile}`);
        return;
    }

    // Resolve alias to actual hex ID if needed
    const actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);

    // Check if we still have an alias (means Global node with no hex ID)
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    const hexIdPattern = /^[0-9A-Fa-f]{16}$/;

    if (specialNodes.includes(actualContentId) || !hexIdPattern.test(actualContentId)) {
        vscode.window.showWarningMessage(
            `Cannot open ${treeItem.label} in web UI. This is a special library node that doesn't have a direct web URL.`
        );
        return;
    }

    // Convert hex ID to decimal for web UI
    const decimalId = hexToDecimal(actualContentId);

    // Get instance name
    const instanceName = await profileManager.getInstanceName(profile);

    // Construct library URL
    const url = `https://${instanceName}/library/${decimalId}`;

    // Open in browser
    vscode.env.openExternal(vscode.Uri.parse(url));
}

/**
 * Refresh library node (re-fetch from API)
 */
export async function refreshLibraryNodeCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    // Check for special top-level nodes that need special handling
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    if (specialNodes.includes(treeItem.contentId)) {
        // For special nodes, clear the cache and refresh the tree
        await refreshSpecialTopLevelNode(context, treeItem);
        return;
    }

    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Refreshing ${treeItem.label}...`,
        cancellable: false
    }, async () => {
        const result = await fetchAndUpdateNode(context, treeItem);

        if (result.success) {
            vscode.window.showInformationMessage(`Refreshed: ${treeItem.label}`);
            // Trigger tree refresh
            vscode.commands.executeCommand('sumologic.refreshExplorer');
        } else {
            vscode.window.showErrorMessage(`Failed to refresh: ${result.error}`);
        }
    });
}

/**
 * Refresh special top-level nodes (Personal, Global, etc.)
 */
async function refreshSpecialTopLevelNode(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    const profileManager = new ProfileManager(context);
    const profileDir = profileManager.getProfileDirectory(treeItem.profile);
    const db = createLibraryCacheDB(profileDir, treeItem.profile);

    try {
        // Mark the node as not fetched so it will re-fetch on next expand
        const item = db.getContentItem(treeItem.contentId);
        if (item) {
            item.childrenFetched = false;
            db.upsertContentItem(item);
            console.log(`[libraryCommands] Marked ${treeItem.contentId} as not fetched`);
        }

        // Trigger tree refresh
        vscode.commands.executeCommand('sumologic.refreshExplorer');
        vscode.window.showInformationMessage(`${treeItem.label} will be refreshed on next expand`);
    } finally {
        db.close();
    }
}

/**
 * Get the actual hex ID for a content item, resolving aliases if needed
 */
async function getActualContentId(
    context: vscode.ExtensionContext,
    profileName: string,
    contentId: string
): Promise<string> {
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];

    // If not a special alias, return as-is
    if (!specialNodes.includes(contentId)) {
        return contentId;
    }

    // Look up the actual ID from the database
    const profileManager = new ProfileManager(context);
    const profileDir = profileManager.getProfileDirectory(profileName);
    const db = createLibraryCacheDB(profileDir, profileName);

    try {
        const item = db.getContentItem(contentId);
        if (!item) {
            throw new Error(`Content item not found for ${contentId}`);
        }

        // For special nodes, we need to find the entry with a valid hex ID
        // The database might have both the alias entry and the actual ID entry
        // We need the one with a hex ID (16 hex characters)
        const hexIdPattern = /^[0-9A-Fa-f]{16}$/;

        if (hexIdPattern.test(item.id)) {
            return item.id;
        }

        // If the stored ID is still an alias, try to find a sibling entry with the same name
        // that has a hex ID (this handles the dual-entry scenario)
        const allItems = db.getAllContentItems();
        const matchingItem = allItems.find(i =>
            i.name === item.name &&
            i.profile === profileName &&
            hexIdPattern.test(i.id)
        );

        if (matchingItem) {
            return matchingItem.id;
        }

        // Fall back to the original ID if we can't find a hex ID
        return item.id;
    } finally {
        db.close();
    }
}

/**
 * Fetch node from API and update cache
 */
async function fetchAndUpdateNode(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<{ success: boolean; error?: string }> {
    console.log(`[libraryCommands] fetchAndUpdateNode: ${treeItem.label} (ID: ${treeItem.contentId}, Type: ${treeItem.itemType})`);

    // Check for special top-level nodes that cannot be refreshed this way
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    if (specialNodes.includes(treeItem.contentId)) {
        console.log(`[libraryCommands] Cannot refresh special node ${treeItem.contentId} - this requires special export handling`);
        return {
            success: false,
            error: `Cannot refresh ${treeItem.label} using this command. Use the Library Explorer's expand/collapse to refresh.`
        };
    }

    const profileManager = new ProfileManager(context);

    // Get profile
    const profiles = await profileManager.getProfiles();
    const profile = profiles.find(p => p.name === treeItem.profile);
    if (!profile) {
        console.log(`[libraryCommands] Profile not found: ${treeItem.profile}`);
        return { success: false, error: `Profile not found: ${treeItem.profile}` };
    }

    // Get credentials
    const credentials = await profileManager.getProfileCredentials(treeItem.profile);
    if (!credentials) {
        console.log(`[libraryCommands] No credentials for profile: ${treeItem.profile}`);
        return { success: false, error: `No credentials for profile: ${treeItem.profile}` };
    }

    // Create client
    const client = new ContentClient({
        accessId: credentials.accessId,
        accessKey: credentials.accessKey,
        endpoint: profileManager.getProfileEndpoint(profile)
    });

    // Get database
    const profileDir = profileManager.getProfileDirectory(treeItem.profile);
    const db = createLibraryCacheDB(profileDir, treeItem.profile);

    try {
        // Fetch based on item type
        if (treeItem.itemType === 'Folder') {
            console.log(`[libraryCommands] Fetching folder: ${treeItem.contentId}`);
            const response = await client.getFolder(treeItem.contentId);
            if (response.error || !response.data) {
                console.log(`[libraryCommands] Folder fetch error: ${response.error}`, response);
                return { success: false, error: response.error || 'Unknown error' };
            }

            // Update database
            const folder = response.data;
            const now = new Date().toISOString();
            console.log(`[libraryCommands] Folder fetched successfully: ${folder.name}, children: ${folder.children?.length || 0}`);

            db.upsertContentItem({
                id: folder.id,
                profile: treeItem.profile,
                name: folder.name,
                itemType: folder.itemType,
                parentId: folder.parentId,
                description: folder.description,
                createdAt: folder.createdAt,
                createdBy: folder.createdBy,
                modifiedAt: folder.modifiedAt,
                modifiedBy: folder.modifiedBy,
                hasChildren: folder.children && folder.children.length > 0,
                childrenFetched: true,
                permissions: folder.permissions,
                lastFetched: now
            });

            // Update children
            if (folder.children) {
                const children = folder.children.map((child: any) => ({
                    id: child.id,
                    profile: treeItem.profile,
                    name: child.name,
                    itemType: child.itemType,
                    parentId: folder.id,
                    description: child.description,
                    createdAt: child.createdAt,
                    createdBy: child.createdBy,
                    modifiedAt: child.modifiedAt,
                    modifiedBy: child.modifiedBy,
                    hasChildren: child.itemType === 'Folder' || (child.children && child.children.length > 0),
                    childrenFetched: false,
                    permissions: child.permissions,
                    lastFetched: now
                }));
                db.upsertContentItems(children);
            }

            // Save JSON
            const contentDir = profileManager.getProfileLibraryContentDirectory(treeItem.profile);
            if (!fs.existsSync(contentDir)) {
                fs.mkdirSync(contentDir, { recursive: true });
            }
            const filePath = path.join(contentDir, `${folder.id}.json`);
            fs.writeFileSync(filePath, JSON.stringify(folder, null, 2), 'utf-8');
        } else {
            // Non-folder: export content
            console.log(`[libraryCommands] Exporting non-folder content: ${treeItem.contentId}`);
            const response = await client.exportContent(treeItem.contentId);
            if (response.error || !response.data) {
                console.log(`[libraryCommands] Export content error: ${response.error}`, response);
                return { success: false, error: response.error || 'Unknown error' };
            }

            console.log(`[libraryCommands] Content exported successfully: ${response.data.name || 'unnamed'}`);

            // Save JSON
            const contentDir = profileManager.getProfileLibraryContentDirectory(treeItem.profile);
            if (!fs.existsSync(contentDir)) {
                fs.mkdirSync(contentDir, { recursive: true });
            }
            const filePath = path.join(contentDir, `${treeItem.contentId}.json`);
            fs.writeFileSync(filePath, JSON.stringify(response.data, null, 2), 'utf-8');
            console.log(`[libraryCommands] Content saved to: ${filePath}`);

            // Update database timestamp
            const item = db.getContentItem(treeItem.contentId);
            if (item) {
                item.lastFetched = new Date().toISOString();
                db.upsertContentItem(item);
                console.log(`[libraryCommands] Updated database timestamp for: ${treeItem.contentId}`);
            } else {
                console.log(`[libraryCommands] Warning: Item not found in database: ${treeItem.contentId}`);
            }
        }

        console.log(`[libraryCommands] fetchAndUpdateNode completed successfully`);
        return { success: true };
    } catch (error) {
        console.error(`[libraryCommands] fetchAndUpdateNode error:`, error);
        return { success: false, error: String(error) };
    } finally {
        db.close();
    }
}

/**
 * View library node details in Quick Pick
 */
export async function viewLibraryNodeDetailsCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    // Resolve alias to actual hex ID if needed
    const actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);

    // Check if we still have an alias (means Global node with no hex ID)
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    const hexIdPattern = /^[0-9A-Fa-f]{16}$/;

    if (specialNodes.includes(actualContentId) || !hexIdPattern.test(actualContentId)) {
        vscode.window.showWarningMessage(
            `${treeItem.label} has not been fetched yet. Please expand the node first to fetch its contents.`
        );
        return;
    }

    // Use the new webview provider to show library node details
    const { LibraryNodeDetailsWebviewProvider } = await import('../views/libraryNodeDetailsWebview');
    const provider = new LibraryNodeDetailsWebviewProvider(vscode.Uri.file(context.extensionPath), context);
    await provider.show(treeItem.profile, actualContentId, treeItem.label);
}

/**
 * Open library node JSON in editor
 */
export async function openLibraryNodeJsonCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    const profileManager = new ProfileManager(context);
    const contentDir = profileManager.getProfileLibraryContentDirectory(treeItem.profile);

    // For special nodes, try using the original ID first (might be cached with alias)
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    const isSpecialNode = specialNodes.includes(treeItem.contentId);

    let filePath = path.join(contentDir, `${treeItem.contentId}.json`);

    // If special node file doesn't exist with alias, try resolving to hex ID
    if (isSpecialNode && !fs.existsSync(filePath)) {
        const actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);
        filePath = path.join(contentDir, `${actualContentId}.json`);
    }

    // Check if cached
    if (!fs.existsSync(filePath)) {
        // Check if this is a special node that can't be fetched directly
        const hexIdPattern = /^[0-9A-Fa-f]{16}$/;
        if (isSpecialNode) {
            const actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);
            if (!hexIdPattern.test(actualContentId)) {
                vscode.window.showWarningMessage(
                    `${treeItem.label} has not been fetched yet. Please expand the node first to fetch its contents.`
                );
                return;
            }
        }

        const answer = await vscode.window.showInformationMessage(
            'Content not yet cached. Fetch it now?',
            'Yes', 'No'
        );

        if (answer !== 'Yes') {
            return;
        }

        // Fetch content
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Fetching ${treeItem.label}...`,
            cancellable: false
        }, async () => {
            return await fetchAndUpdateNode(context, treeItem);
        });

        if (!result.success) {
            vscode.window.showErrorMessage(`Failed to fetch content: ${result.error}`);
            return;
        }
    }

    // Open in editor
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc, { preview: false });
}

/**
 * Export library node to file
 */
export async function exportLibraryNodeToFileCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    // Check if this is a special node
    const specialNodes = ['personal', 'global', 'global_admin', 'adminRecommended', 'installedApps'];
    const isSpecialNode = specialNodes.includes(treeItem.contentId);

    // For special nodes, check if they've been fetched first
    const profileManager = new ProfileManager(context);
    const contentDir = profileManager.getProfileLibraryContentDirectory(treeItem.profile);
    const aliasFilePath = path.join(contentDir, `${treeItem.contentId}.json`);

    let actualContentId = treeItem.contentId;

    if (isSpecialNode && !fs.existsSync(aliasFilePath)) {
        // Try to resolve to hex ID
        actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);
        const hexIdPattern = /^[0-9A-Fa-f]{16}$/;

        if (!hexIdPattern.test(actualContentId)) {
            vscode.window.showWarningMessage(
                `${treeItem.label} has not been fetched yet. Please expand the node first to fetch its contents.`
            );
            return;
        }
    } else if (isSpecialNode) {
        // Use the alias ID since file exists with that name
        actualContentId = treeItem.contentId;
    } else {
        // Regular node - resolve alias if needed
        actualContentId = await getActualContentId(context, treeItem.profile, treeItem.contentId);
    }

    // Ask user for export format
    const format = await vscode.window.showQuickPick(['JSON', 'Markdown', 'Both'], {
        title: 'Select export format',
        placeHolder: 'Choose format for export'
    });

    if (!format) {
        return;
    }

    // Ask for save location
    const defaultName = `${treeItem.label.replace(/[^a-z0-9]/gi, '_')}`;
    const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultName),
        filters: format === 'JSON'
            ? { 'JSON': ['json'] }
            : format === 'Markdown'
            ? { 'Markdown': ['md'] }
            : { 'All': ['json', 'md'] }
    });

    if (!saveUri) {
        return;
    }

    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Exporting ${treeItem.label}...`,
        cancellable: false
    }, async () => {
        const filePath = path.join(contentDir, `${actualContentId}.json`);

        // Ensure content is cached
        if (!fs.existsSync(filePath)) {
            const result = await fetchAndUpdateNode(context, treeItem);
            if (!result.success) {
                vscode.window.showErrorMessage(`Failed to fetch content: ${result.error}`);
                return;
            }
        }

        // Read content
        const content = JSON.parse(fs.readFileSync(filePath, 'utf-8'));

        // Export based on format
        const savedFiles: string[] = [];

        if (format === 'JSON' || format === 'Both') {
            const jsonPath = format === 'Both'
                ? saveUri.fsPath.replace(/\.[^.]+$/, '.json')
                : saveUri.fsPath;
            fs.writeFileSync(jsonPath, JSON.stringify(content, null, 2), 'utf-8');
            savedFiles.push(jsonPath);
        }

        if (format === 'Markdown' || format === 'Both') {
            const mdPath = format === 'Both'
                ? saveUri.fsPath.replace(/\.[^.]+$/, '.md')
                : saveUri.fsPath;
            const markdown = generateMarkdown(content, treeItem);
            fs.writeFileSync(mdPath, markdown, 'utf-8');
            savedFiles.push(mdPath);
        }

        // Show success message with option to open file
        const message = savedFiles.length === 1
            ? `Exported to: ${path.basename(savedFiles[0])}`
            : `Exported ${savedFiles.length} files`;

        const action = await vscode.window.showInformationMessage(message, 'Open File', 'Show in Folder');

        if (action === 'Open File') {
            const fileToOpen = savedFiles[0];
            const doc = await vscode.workspace.openTextDocument(fileToOpen);
            await vscode.window.showTextDocument(doc);
        } else if (action === 'Show in Folder') {
            const folderUri = vscode.Uri.file(path.dirname(savedFiles[0]));
            await vscode.commands.executeCommand('revealFileInOS', folderUri);
        }
    });
}

/**
 * Generate markdown representation of content
 */
function generateMarkdown(content: any, treeItem: LibraryTreeItem): string {
    const lines: string[] = [];

    lines.push(`# ${content.name || treeItem.label}`);
    lines.push('');

    if (content.description) {
        lines.push(`**Description:** ${content.description}`);
        lines.push('');
    }

    lines.push('## Details');
    lines.push('');
    lines.push(`- **Type:** ${content.itemType}`);
    lines.push(`- **ID:** ${formatContentId(content.id || treeItem.contentId)}`);

    if (content.createdAt) {
        lines.push(`- **Created:** ${new Date(content.createdAt).toLocaleString()}`);
    }

    if (content.createdBy) {
        lines.push(`- **Created By:** ${content.createdBy}`);
    }

    if (content.modifiedAt) {
        lines.push(`- **Modified:** ${new Date(content.modifiedAt).toLocaleString()}`);
    }

    if (content.modifiedBy) {
        lines.push(`- **Modified By:** ${content.modifiedBy}`);
    }

    lines.push('');

    // Add children if present
    if (content.children && content.children.length > 0) {
        lines.push('## Children');
        lines.push('');
        for (const child of content.children) {
            lines.push(`- **${child.name}** (${child.itemType})`);
        }
        lines.push('');
    }

    // Add search query if present
    if (content.search && content.search.queryText) {
        lines.push('## Query');
        lines.push('');
        lines.push('```');
        lines.push(content.search.queryText);
        lines.push('```');
        lines.push('');
    }

    return lines.join('\n');
}

/**
 * Recursively fetch and save all folder children
 */
export async function fetchRecursiveFolderCommand(
    context: vscode.ExtensionContext,
    treeItem: LibraryTreeItem
): Promise<void> {
    // Ensure this is a Folder type
    if (treeItem.itemType !== 'Folder') {
        vscode.window.showWarningMessage('This command only works with Folder items');
        return;
    }

    // Ask user to choose mode
    const mode = await vscode.window.showQuickPick(
        [
            {
                label: '📂 Fetch Metadata Only',
                description: 'Fetch folder structure and add items to library database (faster)',
                detail: 'This will only fetch folder structures and item metadata without exporting content',
                value: 'metadata'
            },
            {
                label: '📥 Fetch and Export All Content',
                description: 'Fetch metadata AND export all content items (searches, dashboards, etc.)',
                detail: 'This will fetch folders and export every content item to JSON files (slower, more complete)',
                value: 'full'
            }
        ],
        {
            title: 'Select Fetch Mode',
            placeHolder: 'Choose how to fetch content'
        }
    );

    if (!mode) {
        return;
    }

    const isFullExport = mode.value === 'full';

    const proceed = await vscode.window.showWarningMessage(
        isFullExport
            ? `This will recursively fetch and export all content under "${treeItem.label}". This may take considerable time. Continue?`
            : `This will recursively fetch all folders and items under "${treeItem.label}". This may take some time. Continue?`,
        'Yes', 'No'
    );

    if (proceed !== 'Yes') {
        return;
    }

    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: `Recursively fetching ${treeItem.label}...`,
        cancellable: false
    }, async (progress) => {
        const profileManager = new ProfileManager(context);
        const profiles = await profileManager.getProfiles();
        const profile = profiles.find(p => p.name === treeItem.profile);

        if (!profile) {
            vscode.window.showErrorMessage(`Profile not found: ${treeItem.profile}`);
            return;
        }

        const credentials = await profileManager.getProfileCredentials(treeItem.profile);
        if (!credentials) {
            vscode.window.showErrorMessage(`No credentials for profile: ${treeItem.profile}`);
            return;
        }

        const client = new ContentClient({
            accessId: credentials.accessId,
            accessKey: credentials.accessKey,
            endpoint: profileManager.getProfileEndpoint(profile)
        });

        const profileDir = profileManager.getProfileDirectory(treeItem.profile);
        const db = createLibraryCacheDB(profileDir, treeItem.profile);

        try {
            const stats = { folders: 0, items: 0, errors: 0, exported: 0, exportErrors: 0 };

            if (isFullExport) {
                // Full export mode: fetch folders and export all content
                await recursiveFetchAndExportFolder(
                    client,
                    db,
                    profileManager,
                    treeItem.profile,
                    treeItem.contentId,
                    progress,
                    stats
                );
            } else {
                // Metadata only mode: original behavior
                await recursiveFetchFolder(
                    client,
                    db,
                    profileManager,
                    treeItem.profile,
                    treeItem.contentId,
                    progress,
                    stats
                );
            }

            db.close();

            // Show completion report
            if (isFullExport) {
                const report = generateExportReport(stats);
                const action = await vscode.window.showInformationMessage(
                    `Export completed! ${stats.exported} items exported, ${stats.exportErrors} failed.`,
                    'View Report'
                );

                if (action === 'View Report') {
                    await showExportReport(context, report);
                }
            } else {
                vscode.window.showInformationMessage(
                    `Completed: ${stats.folders} folders, ${stats.items} items fetched. ${stats.errors} errors.`
                );
            }

            // Refresh tree
            vscode.commands.executeCommand('sumologic.refreshExplorer');
        } catch (error) {
            db.close();
            vscode.window.showErrorMessage(`Failed to fetch folder hierarchy: ${String(error)}`);
        }
    });
}

/**
 * Recursively fetch a folder and all its descendants
 */
async function recursiveFetchFolder(
    client: ContentClient,
    db: LibraryCacheDB,
    profileManager: ProfileManager,
    profileName: string,
    folderId: string,
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    stats: { folders: number; items: number; errors: number }
): Promise<void> {
    try {
        // Check if this is already cached and has children
        const cachedItem = db.getContentItem(folderId);
        let folder: any;
        let now = new Date().toISOString();

        if (cachedItem && cachedItem.childrenFetched) {
            // Use cached data - don't fetch from API
            console.log(`[recursiveFetchFolder] Using cached data for: ${folderId}`);
            folder = {
                id: folderId,
                name: cachedItem.name,
                itemType: cachedItem.itemType,
                parentId: cachedItem.parentId,
                description: cachedItem.description,
                createdAt: cachedItem.createdAt,
                createdBy: cachedItem.createdBy,
                modifiedAt: cachedItem.modifiedAt,
                modifiedBy: cachedItem.modifiedBy,
                permissions: cachedItem.permissions,
                // Get children from database
                children: db.getChildren(folderId).map(child => ({
                    id: child.id,
                    name: child.name,
                    itemType: child.itemType,
                    description: child.description,
                    createdAt: child.createdAt,
                    createdBy: child.createdBy,
                    modifiedAt: child.modifiedAt,
                    modifiedBy: child.modifiedBy,
                    permissions: child.permissions
                }))
            };
        } else {
            // Fetch this folder from API
            const response = await client.getFolder(folderId);
            if (response.error || !response.data) {
                stats.errors++;
                return;
            }
            folder = response.data;
        }

        progress.report({ message: `Fetching: ${folder.name}` });

        // Only cache if we fetched from API (not from cache)
        if (!cachedItem || !cachedItem.childrenFetched) {
            // Cache the folder
            db.upsertContentItem({
                id: folder.id,
                profile: profileName,
                name: folder.name,
                itemType: folder.itemType,
                parentId: folder.parentId,
                description: folder.description,
                createdAt: folder.createdAt,
                createdBy: folder.createdBy,
                modifiedAt: folder.modifiedAt,
                modifiedBy: folder.modifiedBy,
                hasChildren: folder.children && folder.children.length > 0,
                childrenFetched: true,
                permissions: folder.permissions,
                lastFetched: now
            });

            // Cache all children
            if (folder.children && Array.isArray(folder.children)) {
                for (const child of folder.children) {
                    db.upsertContentItem({
                        id: child.id,
                        profile: profileName,
                        name: child.name,
                        itemType: child.itemType,
                        parentId: folder.id,
                        description: child.description,
                        createdAt: child.createdAt,
                        createdBy: child.createdBy,
                        modifiedAt: child.modifiedAt,
                        modifiedBy: child.modifiedBy,
                        hasChildren: child.itemType === 'Folder' || Boolean(child.children && child.children.length > 0),
                        childrenFetched: false,
                        permissions: child.permissions,
                        lastFetched: now
                    });

                    stats.items++;
                }
            }

            // Save JSON
            const contentDir = profileManager.getProfileLibraryContentDirectory(profileName);
            if (!fs.existsSync(contentDir)) {
                fs.mkdirSync(contentDir, { recursive: true });
            }
            const filePath = path.join(contentDir, `${folder.id}.json`);
            fs.writeFileSync(filePath, JSON.stringify(folder, null, 2), 'utf-8');
        }

        stats.folders++;

        // Count children (even if using cached data)
        if (folder.children && Array.isArray(folder.children)) {
            if (cachedItem && cachedItem.childrenFetched) {
                // Using cached data - children already counted
                stats.items += folder.children.length;
            }
        }

        // Recursively fetch child folders
        if (folder.children && Array.isArray(folder.children)) {
            for (const child of folder.children) {
                if (child.itemType === 'Folder') {
                    await recursiveFetchFolder(
                        client,
                        db,
                        profileManager,
                        profileName,
                        child.id,
                        progress,
                        stats
                    );
                }
            }
        }
    } catch (error) {
        stats.errors++;
        console.error(`Error fetching folder ${folderId}:`, error);
    }
}

/**
 * Statistics for export operations
 */
interface ExportStats {
    folders: number;
    items: number;
    errors: number;
    exported: number;
    exportErrors: number;
    failedItems?: Array<{ id: string; name: string; path: string; itemType: string; error: string }>;
    allItems?: Array<{ id: string; name: string; path: string; itemType: string; status: 'metadata' | 'exported' | 'failed' | 'folder' }>;
}

/**
 * Recursively fetch a folder and export all content items
 */
async function recursiveFetchAndExportFolder(
    client: ContentClient,
    db: LibraryCacheDB,
    profileManager: ProfileManager,
    profileName: string,
    folderId: string,
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    stats: ExportStats,
    parentPath: string = ''
): Promise<void> {
    try {
        // Check if this is already cached and has children
        const cachedItem = db.getContentItem(folderId);
        let folder: any;
        let now = new Date().toISOString();

        if (cachedItem && cachedItem.childrenFetched) {
            // Use cached data - don't fetch from API
            console.log(`[recursiveFetchAndExportFolder] Using cached data for: ${folderId}`);
            folder = {
                id: folderId,
                name: cachedItem.name,
                itemType: cachedItem.itemType,
                parentId: cachedItem.parentId,
                description: cachedItem.description,
                createdAt: cachedItem.createdAt,
                createdBy: cachedItem.createdBy,
                modifiedAt: cachedItem.modifiedAt,
                modifiedBy: cachedItem.modifiedBy,
                permissions: cachedItem.permissions,
                // Get children from database
                children: db.getChildren(folderId).map(child => ({
                    id: child.id,
                    name: child.name,
                    itemType: child.itemType,
                    description: child.description,
                    createdAt: child.createdAt,
                    createdBy: child.createdBy,
                    modifiedAt: child.modifiedAt,
                    modifiedBy: child.modifiedBy,
                    permissions: child.permissions
                }))
            };
        } else {
            // Fetch this folder from API
            const response = await client.getFolder(folderId);
            if (response.error || !response.data) {
                stats.errors++;
                return;
            }
            folder = response.data;
        }

        const currentPath = parentPath + '/' + folder.name;

        progress.report({ message: `Fetching: ${folder.name}` });

        // Get content directory for saving files
        const contentDir = profileManager.getProfileLibraryContentDirectory(profileName);
        if (!fs.existsSync(contentDir)) {
            fs.mkdirSync(contentDir, { recursive: true });
        }

        // Only cache if we fetched from API (not from cache)
        if (!cachedItem || !cachedItem.childrenFetched) {
            // Cache the folder
            db.upsertContentItem({
                id: folder.id,
                profile: profileName,
                name: folder.name,
                itemType: folder.itemType,
                parentId: folder.parentId,
                description: folder.description,
                createdAt: folder.createdAt,
                createdBy: folder.createdBy,
                modifiedAt: folder.modifiedAt,
                modifiedBy: folder.modifiedBy,
                hasChildren: folder.children && folder.children.length > 0,
                childrenFetched: true,
                permissions: folder.permissions,
                lastFetched: now
            });

            // Cache all children metadata
            if (folder.children && Array.isArray(folder.children)) {
                for (const child of folder.children) {
                    db.upsertContentItem({
                        id: child.id,
                        profile: profileName,
                        name: child.name,
                        itemType: child.itemType,
                        parentId: folder.id,
                        description: child.description,
                        createdAt: child.createdAt,
                        createdBy: child.createdBy,
                        modifiedAt: child.modifiedAt,
                        modifiedBy: child.modifiedBy,
                        hasChildren: child.itemType === 'Folder' || Boolean(child.children && child.children.length > 0),
                        childrenFetched: false,
                        permissions: child.permissions,
                        lastFetched: now
                    });

                    stats.items++;
                }
            }

            // Save folder JSON
            const folderFilePath = path.join(contentDir, `${folder.id}.json`);
            fs.writeFileSync(folderFilePath, JSON.stringify(folder, null, 2), 'utf-8');
        }

        stats.folders++;

        // Count children (even if using cached data)
        if (folder.children && Array.isArray(folder.children)) {
            if (cachedItem && cachedItem.childrenFetched) {
                // Using cached data - children already counted
                stats.items += folder.children.length;
            }
        }

        // Track folder in all items
        if (!stats.allItems) {
            stats.allItems = [];
        }
        stats.allItems.push({
            id: folder.id,
            name: folder.name,
            path: currentPath,
            itemType: folder.itemType,
            status: 'folder'
        });

        // Process all children
        if (folder.children && Array.isArray(folder.children)) {
            // Now process children: export non-folders, recurse into folders
            for (const child of folder.children) {
                const childPath = currentPath + '/' + child.name;

                if (child.itemType === 'Folder') {
                    // Recurse into child folder
                    await recursiveFetchAndExportFolder(
                        client,
                        db,
                        profileManager,
                        profileName,
                        child.id,
                        progress,
                        stats,
                        currentPath
                    );
                } else {
                    // Export non-folder content item
                    progress.report({ message: `Exporting: ${child.name}` });

                    try {
                        const exportResponse = await client.exportContent(child.id);

                        if (exportResponse.error || !exportResponse.data) {
                            stats.exportErrors++;
                            if (!stats.failedItems) {
                                stats.failedItems = [];
                            }
                            stats.failedItems.push({
                                id: child.id,
                                name: child.name,
                                path: childPath,
                                itemType: child.itemType,
                                error: exportResponse.error || 'Unknown error'
                            });

                            // Track in all items as failed
                            stats.allItems!.push({
                                id: child.id,
                                name: child.name,
                                path: childPath,
                                itemType: child.itemType,
                                status: 'failed'
                            });

                            console.error(`Failed to export ${child.name} (${child.id}):`, exportResponse.error);
                        } else {
                            // Save exported content
                            const exportFilePath = path.join(contentDir, `${child.id}.json`);
                            fs.writeFileSync(exportFilePath, JSON.stringify(exportResponse.data, null, 2), 'utf-8');

                            // Update database timestamp
                            const item = db.getContentItem(child.id);
                            if (item) {
                                item.lastFetched = now;
                                db.upsertContentItem(item);
                            }

                            stats.exported++;

                            // Track in all items as exported
                            stats.allItems!.push({
                                id: child.id,
                                name: child.name,
                                path: childPath,
                                itemType: child.itemType,
                                status: 'exported'
                            });
                        }
                    } catch (error) {
                        stats.exportErrors++;
                        if (!stats.failedItems) {
                            stats.failedItems = [];
                        }
                        stats.failedItems.push({
                            id: child.id,
                            name: child.name,
                            path: childPath,
                            itemType: child.itemType,
                            error: String(error)
                        });

                        // Track in all items as failed
                        stats.allItems!.push({
                            id: child.id,
                            name: child.name,
                            path: childPath,
                            itemType: child.itemType,
                            status: 'failed'
                        });

                        console.error(`Exception while exporting ${child.name} (${child.id}):`, error);
                    }

                    // Rate limiting: wait between exports to avoid API throttling
                    await ContentClient.rateLimitDelay(250); // 4 requests/second
                }
            }
        }
    } catch (error) {
        stats.errors++;
        console.error(`Error fetching folder ${folderId}:`, error);
    }
}

/**
 * Generate a report from export statistics
 */
function generateExportReport(stats: ExportStats): string {
    const lines: string[] = [];

    lines.push('# Content Export Report');
    lines.push('');
    lines.push(`**Date:** ${new Date().toLocaleString()}`);
    lines.push('');
    lines.push('## Summary');
    lines.push('');
    lines.push(`- **Folders processed:** ${stats.folders}`);
    lines.push(`- **Items discovered:** ${stats.items}`);
    lines.push(`- **Content items exported:** ${stats.exported}`);
    lines.push(`- **Export failures:** ${stats.exportErrors}`);
    lines.push(`- **Folder fetch errors:** ${stats.errors}`);
    lines.push('');

    const successRate = stats.items > 0
        ? ((stats.exported / stats.items) * 100).toFixed(1)
        : '0.0';

    lines.push('## Statistics');
    lines.push('');
    lines.push(`- **Success rate:** ${successRate}%`);
    lines.push(`- **Total items processed:** ${stats.allItems?.length || 0}`);
    lines.push('');

    // All content items table
    if (stats.allItems && stats.allItems.length > 0) {
        lines.push('## All Content Items');
        lines.push('');
        lines.push(`Total items: ${stats.allItems.length}`);
        lines.push('');
        lines.push('| Name | Type | Status | ID | Path |');
        lines.push('|------|------|--------|----|----|');

        // Sort by path for better readability
        const sortedItems = [...stats.allItems].sort((a, b) => a.path.localeCompare(b.path));

        for (const item of sortedItems) {
            const name = item.name.replace(/\|/g, '\\|');
            const itemType = item.itemType.replace(/\|/g, '\\|');
            const path = item.path.replace(/\|/g, '\\|');

            // Status badge with emoji
            let statusDisplay = '';
            switch (item.status) {
                case 'exported':
                    statusDisplay = '✅ Exported';
                    break;
                case 'folder':
                    statusDisplay = '📁 Folder';
                    break;
                case 'failed':
                    statusDisplay = '❌ Failed';
                    break;
                case 'metadata':
                    statusDisplay = '📝 Metadata';
                    break;
            }

            lines.push(`| ${name} | ${itemType} | ${statusDisplay} | ${item.id} | ${path} |`);
        }

        lines.push('');
    }

    // Failed exports section with error details
    if (stats.failedItems && stats.failedItems.length > 0) {
        lines.push('## Failed Exports');
        lines.push('');
        lines.push(`${stats.failedItems.length} items failed to export:`);
        lines.push('');
        lines.push('| Name | Type | Path | ID | Error |');
        lines.push('|------|------|------|----|-------|');

        for (const item of stats.failedItems) {
            const name = item.name.replace(/\|/g, '\\|');
            const itemType = item.itemType.replace(/\|/g, '\\|');
            const path = item.path.replace(/\|/g, '\\|');
            const error = item.error.substring(0, 80).replace(/\|/g, '\\|');
            lines.push(`| ${name} | ${itemType} | ${path} | ${item.id} | ${error} |`);
        }

        lines.push('');
    }

    // Summary by type
    if (stats.allItems && stats.allItems.length > 0) {
        lines.push('## Summary by Type');
        lines.push('');

        // Count by item type
        const typeCounts = new Map<string, { total: number; exported: number; failed: number; folder: number }>();

        for (const item of stats.allItems) {
            if (!typeCounts.has(item.itemType)) {
                typeCounts.set(item.itemType, { total: 0, exported: 0, failed: 0, folder: 0 });
            }
            const counts = typeCounts.get(item.itemType)!;
            counts.total++;

            switch (item.status) {
                case 'exported':
                    counts.exported++;
                    break;
                case 'failed':
                    counts.failed++;
                    break;
                case 'folder':
                    counts.folder++;
                    break;
            }
        }

        lines.push('| Type | Total | Exported | Failed | Folders |');
        lines.push('|------|-------|----------|--------|---------|');

        // Sort by type name
        const sortedTypes = Array.from(typeCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]));

        for (const [type, counts] of sortedTypes) {
            lines.push(`| ${type} | ${counts.total} | ${counts.exported} | ${counts.failed} | ${counts.folder} |`);
        }

        lines.push('');
    }

    return lines.join('\n');
}

/**
 * Show export report in a new editor
 */
async function showExportReport(context: vscode.ExtensionContext, report: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument({
        content: report,
        language: 'markdown'
    });
    await vscode.window.showTextDocument(doc, { preview: false });
}
