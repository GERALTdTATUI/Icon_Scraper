import { getBestIcon } from './icon-scraper.js';
import iconCache from "./icon-cache.js";
import express from 'express';
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stat } from 'node:fs';

const app = express();
const port = process.env.PORT || 3000;

// Cache type
const CACHE_TYPE = (process.env.CACHE_TYPE || "none").toLowerCase();

const VALID_TYPES = ["none", "url", "full"];

const cacheType = VALID_TYPES.includes(CACHE_TYPE)
  ? CACHE_TYPE
  : "none";




async function startServer() {
  try {
    console.log("Checking icon cache for pending migrations...");
    const stats = await iconCache.migrateCache({ concurrency: 5 });

    if (stats.total > 0) {
      console.log(
        `Cache migration completed: ${stats.migrated}/${stats.total} migrated (${stats.failed} failed).`
      );
    }
  } catch (error) {
    // Loga o erro mas não impede o servidor de subir caso haja falha inesperada
    console.error("Error during cache migration:", error);
  }

  app.listen(port, () => {
    console.log(`Server running on port ${port}`);

    cacheType !== "none" ?
      console.log(`Caching enabled (${cacheType} mode)`) :
      console.log("Caching disabled")
  });
} startServer();








app.get("/", async (req, res) => res.json({message: "Icon Scraper server running"}));

app.delete("/delete", async (req, res) => {
  let status = null

  await iconCache.delIcon(req.query.url) ?
    status = {id: 200, message: `${req.query.url} icon deleted successfully`} :
    status = {id: 200, message: `Error deleting ${req.query.url} icon (never cached ?)`}

  console.log(status.message)
  return res.status(status.id).json({message: status.message})
})

app.delete(["/deleteAll", "/resetCache"], async (req, res) => {
  let status = null

  await iconCache.resetCache() ?
    status = {id: 200, message: `All icon cache deleted successfully`} :
    status = {id: 200, message: `Error deleting icon`}

  console.log(status.message)
  return res.status(status.id).json({message: status.message})
})

app.get("/fetchIcon", async (req, res) => {
  var icon = null
  const params = {
    reject_search_downed_domains: req.query.rejectDown,
    try_path_guessing: req.query.pathGuess,
    use_external_apis: req.query.useAPI,
  };

  if (cacheType !== "none") {
    icon = await iconCache.getIcon(req.query.url)

    if (icon) {
      console.log("Cached icon found")

      if (icon.startsWith("http://") || icon.startsWith("https://")) {
        console.log(`redirecting to: ${icon}`)
        return res.redirect(icon);
      }

      else {
        let icon_file = path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          "icon-cache", icon
        )

        console.log(`sending icon: ${icon}`)
        return res.sendFile(icon_file);
      }
    }
  }

  icon = await getBestIcon(req.query.url, params)

  if (!Error.isError(icon)) {
    if (cacheType !== "none") {
      console.log(`Caching icon: ${icon}`)
      iconCache.cacheIcon(req.query.url, icon)
    }

    res.redirect(icon);
  } else {
    res.status(404).json({
      error: "Internal Server Error.",
      message: icon.message
    })
  }
});