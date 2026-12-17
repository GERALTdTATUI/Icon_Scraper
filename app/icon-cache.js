import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// Current module directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Cache directories
const CACHE_DIR = path.join(__dirname, "icon-cache");
const IMAGE_DIR = path.join(CACHE_DIR, "images");
const CACHE_FILE = path.join(CACHE_DIR, "cache.json");

// Cache mode configuration
const CACHE_TYPE = (process.env.CACHE_TYPE || "none").toLowerCase();

const VALID_TYPES = ["none", "url", "full"];

const cacheType = VALID_TYPES.includes(CACHE_TYPE)
    ? CACHE_TYPE
    : "none";

// Supported icon file extensions and MIME types
const VALID_EXTENSIONS = new Set([
    ".ico",
    ".png",
    ".svg",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".avif",
    ".bmp"
]);

const MIME_TO_EXT = {
    "image/x-icon": ".ico",
    "image/vnd.microsoft.icon": ".ico",
    "image/png": ".png",
    "image/svg+xml": ".svg",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
    "image/bmp": ".bmp"
};

// Concurrency control and in-flight deduplication
let initPromise = null;
let operationQueue = Promise.resolve();
const inFlightRequests = new Map();

function enqueue(task) {
    const next = operationQueue.then(() => task());
    operationQueue = next.catch(() => {});
    return next;
}

// Initialize directory structure (runs only once)
async function initialize() {
    if (!initPromise) {
        initPromise = (async () => {
            await fs.mkdir(IMAGE_DIR, { recursive: true });

            try {
                await fs.access(CACHE_FILE);
            } catch {
                await fs.writeFile(CACHE_FILE, "[]", "utf8");
            }
        })();
    }

    return initPromise;
}

// Read cache JSON file
async function readCache() {
    await initialize();

    try {
        const data = await fs.readFile(CACHE_FILE, "utf8");
        return JSON.parse(data);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new Error("The JSON cache file is corrupted.");
        }

        throw error;
    }
}

// Write cache JSON file atomically
async function writeCache(data) {
    const tempFile = `${CACHE_FILE}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(
        tempFile,
        JSON.stringify(data, null, 2),
        "utf8"
    );
    await fs.rename(tempFile, CACHE_FILE);
}

// Validate whether the HTTP response represents a valid website icon
function isValidIconResponse(contentTypeHeader, iconurl) {
    const mimeType = (contentTypeHeader || "")
        .split(";")[0]
        .trim()
        .toLowerCase();

    if (mimeType.startsWith("image/")) {
        return true;
    }

    let urlExt = "";
    try {
        urlExt = path.extname(new URL(iconurl).pathname).toLowerCase();
    } catch {
        urlExt = "";
    }

    // Handle servers serving SVGs as XML or icons as generic binary streams
    if (
        (mimeType === "text/xml" || mimeType === "application/xml") &&
        urlExt === ".svg"
    ) {
        return true;
    }

    if (
        mimeType === "application/octet-stream" &&
        VALID_EXTENSIONS.has(urlExt)
    ) {
        return true;
    }

    return false;
}

// Generate hashed file name with proper extension fallback
function generateFileName(siteurl, iconurl, contentTypeHeader = "") {
    const hash = crypto
        .createHash("sha256")
        .update(siteurl)
        .digest("hex");

    const mimeType = (contentTypeHeader || "")
        .split(";")[0]
        .trim()
        .toLowerCase();

    let extension = "";
    try {
        extension = path.extname(new URL(iconurl).pathname).toLowerCase();
    } catch {
        extension = "";
    }

    if (!VALID_EXTENSIONS.has(extension)) {
        extension = MIME_TO_EXT[mimeType] || ".ico";
    }

    return `${hash}${extension}`;
}

// Remove cached image file safely
async function removeImage(file) {
    if (!file) return;

    const filePath = path.resolve(CACHE_DIR, file);

    if (!filePath.startsWith(IMAGE_DIR + path.sep)) {
        return;
    }

    await fs.rm(filePath, { force: true });
}

// Retrieve a cached icon (auto-upgrades URL-only entries when in "full" mode)
export async function getIcon(siteurl) {
    const item = await enqueue(async () => {
        const cache = await readCache();
        return cache.find(entry => entry.site_url === siteurl) || null;
    });

    if (!item) return false;

    // Upgrade URL-only entry to full local file if CACHE_TYPE switched to "full"
    if (cacheType === "full" && !item.icon_file && item.icon_url) {
        try {
            await cacheIcon(item.site_url, item.icon_url);

            return enqueue(async () => {
                const updatedCache = await readCache();
                const updatedItem = updatedCache.find(
                    entry => entry.site_url === siteurl
                );
                return updatedItem?.icon_file || item.icon_url || false;
            });
        } catch {
            // Fallback to remote URL if download fails during lazy migration
            return item.icon_url || false;
        }
    }

    switch (cacheType) {
        case "full": return item.icon_file || false;
        case "url": return item.icon_url || false;
        default: return false;
    }
}

// Save or update an icon (with in-flight request deduplication)
export async function cacheIcon(siteurl, iconurl) {
    if (cacheType === "none") {
        return false;
    }

    const requestKey = `${siteurl}::${iconurl}`;

    // Reuse active Promise if an identical request is already in flight
    if (inFlightRequests.has(requestKey)) {
        return inFlightRequests.get(requestKey);
    }

    const task = (async () => {
        const entry = {
            site_url: siteurl,
            icon_url: iconurl,
            icon_file: null
        };

        let imageBuffer = null;
        let fileName = null;

        // Download image outside the queue to avoid blocking other operations
        if (cacheType === "full") {
            const response = await fetch(iconurl);

            if (!response.ok) {
                throw new Error(
                    `Failed to download icon (${iconurl}): HTTP ${response.status}`
                );
            }

            const contentType = response.headers.get("content-type");

            if (!isValidIconResponse(contentType, iconurl)) {
                throw new Error(`URL did not return a valid image (${iconurl}).`);
            }

            imageBuffer = Buffer.from(
                await response.arrayBuffer()
            );

            fileName = generateFileName(siteurl, iconurl, contentType);
        }

        // Critical disk and JSON updates run sequentially inside the queue
        return enqueue(async () => {
            const cache = await readCache();

            const index = cache.findIndex(
                entry => entry.site_url === siteurl
            );

            if (cacheType === "full" && imageBuffer) {
                const filePath = path.join(IMAGE_DIR, fileName);
                await fs.writeFile(filePath, imageBuffer);
                entry.icon_file = `images/${fileName}`;
            }

            // Overwrite existing entry if present
            if (index !== -1) {
                const oldEntry = cache[index];

                cache[index] = entry;

                if (oldEntry.icon_file !== entry.icon_file) {
                    await removeImage(oldEntry.icon_file);
                }
            } else {
                cache.push(entry);
            }

            await writeCache(cache);

            return true;
        });
    })();

    inFlightRequests.set(requestKey, task);

    try {
        return await task;
    } finally {
        inFlightRequests.delete(requestKey);
    }
}

// Delete an icon from cache
export async function delIcon(siteurl) {
    return enqueue(async () => {
        const cache = await readCache();

        const index = cache.findIndex(
            entry => entry.site_url === siteurl
        );

        if (index === -1) return false;

        const entry = cache[index];

        // Remove JSON record
        cache.splice(index, 1);

        await writeCache(cache);

        // Remove physical image file if present
        if (entry.icon_file) {
            await removeImage(entry.icon_file);
        }

        return true;
    });
}

// Clear the entire cache
export async function resetCache() {
    return enqueue(async () => {
        await fs.rm(CACHE_DIR, {
            recursive: true,
            force: true
        });

        initPromise = null;
        await initialize();

        return true;
    });
}

// Migrate URL-only cache entries to local files when running in "full" mode
export async function migrateCache({ concurrency = 5 } = {}) {
    if (cacheType !== "full") {
        return { total: 0, migrated: 0, failed: 0 };
    }

    const pendingEntries = await enqueue(async () => {
        const cache = await readCache();
        return cache.filter(entry => !entry.icon_file && entry.icon_url);
    });

    if (pendingEntries.length === 0) {
        return { total: 0, migrated: 0, failed: 0 };
    }

    let migrated = 0;
    let failed = 0;
    let cursor = 0;

    // Worker pool to limit simultaneous HTTP downloads
    const workers = Array.from(
        { length: Math.min(concurrency, pendingEntries.length) },
        async () => {
            while (cursor < pendingEntries.length) {
                const current = pendingEntries[cursor++];

                try {
                    await cacheIcon(current.site_url, current.icon_url);
                    migrated++;
                } catch {
                    failed++;
                }
            }
        }
    );

    await Promise.all(workers);
    return {
        total: pendingEntries.length,
        migrated,
        failed
    };
}

// Optional default export
export default {
    getIcon,
    cacheIcon,
    delIcon,
    resetCache,
    migrateCache
};