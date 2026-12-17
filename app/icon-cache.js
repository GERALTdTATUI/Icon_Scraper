
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// Diretório atual do módulo
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Diretórios do cache
const CACHE_DIR = path.join(__dirname, "icon-cache");
const IMAGE_DIR = path.join(CACHE_DIR, "images");
const CACHE_FILE = path.join(CACHE_DIR, "cache.json");

// Tipo de cache
const CACHE_TYPE = (process.env.CACHE_TYPE || "none").toLowerCase();

const VALID_TYPES = ["none", "url", "full"];

const cacheType = VALID_TYPES.includes(CACHE_TYPE)
    ? CACHE_TYPE
    : "none";

// Inicializa a estrutura de diretórios
async function initialize() {
    await fs.mkdir(IMAGE_DIR, { recursive: true });

    try {
        await fs.access(CACHE_FILE);
    } catch {
        await fs.writeFile(CACHE_FILE, "[]", "utf8");
    }
}

// Lê o JSON
async function readCache() {
    await initialize();

    try {
        const data = await fs.readFile(CACHE_FILE, "utf8");
        return JSON.parse(data);
    } catch (error) {
        if (error instanceof SyntaxError) {
            throw new Error("O arquivo de cache JSON está corrompido.");
        }

        throw error;
    }
}

// Salva o JSON
async function writeCache(data) {
    await fs.writeFile(
        CACHE_FILE,
        JSON.stringify(data, null, 2),
        "utf8"
    );
}

// Gera nome do arquivo
function generateFileName(siteurl, iconurl) {
    const hash = crypto
        .createHash("sha256")
        .update(siteurl)
        .digest("hex");

    let extension = path.extname(
        new URL(iconurl).pathname
    );

    if (!extension || extension.length > 10) {
        extension = ".ico";
    }

    return `${hash}${extension}`;
}

// Remove arquivo de imagem
async function removeImage(file) {
    if (!file) return;

    const filePath = path.resolve(CACHE_DIR, file);

    if (!filePath.startsWith(IMAGE_DIR + path.sep)) {
        return;
    }

    await fs.rm(filePath, { force: true });
}

// Recupera um ícone
export async function getIcon(siteurl) {
    const cache = await readCache();

    const item = cache.find(
        entry => entry.site_url === siteurl
    );

    if (!item) return false;

    return item.icon_file || item.icon_url || false;
}

// Salva ou atualiza um ícone
export async function cacheIcon(siteurl, iconurl) {
    if (cacheType === "none") {
        return false;
    }

    const cache = await readCache();

    const index = cache.findIndex(
        entry => entry.site_url === siteurl
    );

    const entry = {
        site_url: siteurl,
        icon_url: iconurl,
        icon_file: null
    };

    // Download da imagem no modo full
    if (cacheType === "full") {
        const response = await fetch(iconurl);

        if (!response.ok) {
            throw new Error(
                `Falha ao baixar ícone: HTTP ${response.status}`
            );
        }

        const contentType = response.headers.get("content-type");

        if (!contentType?.startsWith("image/")) {
            throw new Error("A URL não retornou uma imagem válida.");
        }

        const buffer = Buffer.from(
            await response.arrayBuffer()
        );

        const fileName = generateFileName(siteurl, iconurl);
        const filePath = path.join(IMAGE_DIR, fileName);

        await fs.writeFile(filePath, buffer);

        entry.icon_file = `images/${fileName}`;
    }

    // Sobrescreve o registro anterior
    if (index !== -1) {
        const oldEntry = cache[index];

        cache[index] = entry;

        await removeImage(oldEntry.icon_file);
    } else {
        cache.push(entry);
    }

    await writeCache(cache);

    return true;
}

// Deleta um ícone
export async function delIcon(siteurl) {
    const cache = await readCache();

    const index = cache.findIndex(
        entry => entry.site_url === siteurl
    );

    if (index === -1) return false;

    const entry = cache[index];

    // Remove registro JSON
    cache.splice(index, 1);

    await writeCache(cache);

    // Remove arquivo físico independentemente
    if (entry.icon_file) {
        await removeImage(entry.icon_file);
    }

    return true;
}

// Limpa todo o cache
export async function resetCache() {
    await fs.rm(CACHE_DIR, {
        recursive: true,
        force: true
    });

    await initialize();

    return true;
}

// Export default opcional
export default {
    getIcon,
    cacheIcon,
    delIcon,
    resetCache
};
