#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const requiredFiles = [
  "public/index.html",
  "public/manifest.json",
  "public/service_worker.js",
  "public/pwa.js",
  "public/pwa.css",
  "public/offline.html",
  "public/chat-stability.js",
  "public/chat-features.js",
  "public/galaxy-ai.js",
  "public/chat-stability.css",
  "public/chat-composer.css",
  "public/chat-calls.js",
  "public/chat-calls.css",
  "public/global-experience.js",
  "public/global-experience.css",
  "server/index.js",
  "server/routes/admin.js",
  "server/admin/social.js",
  "server/admin/global-platform.js",
  "server/database/social_ecosystem.sql",
  "server/database/global_platform.sql",
  "capacitor.config.json",
  "android/app/build.gradle",
  "ios/App/App/Info.plist"
];

const failures = [];
for (const file of requiredFiles) {
  if (!fs.existsSync(path.join(root, file))) failures.push(`Missing ${file}`);
}

for (const file of ["public/manifest.json", "capacitor.config.json", "package.json"]) {
  const absolute = path.join(root, file);
  if (fs.existsSync(absolute)) {
    try { JSON.parse(fs.readFileSync(absolute, "utf8")); }
    catch (error) { failures.push(`Invalid JSON in ${file}: ${error.message}`); }
  }
}

const jsFiles = [
  "public/drawer.js",
  "public/social-feed.js",
  "public/pwa.js",
  "public/chat-stability.js",
  "public/chat-features.js",
  "public/galaxy-ai.js",
  "public/chat-calls.js",
  "public/global-experience.js",
  "public/service_worker.js",
  "server/routes/admin.js",
  "server/routes/search.js",
  "server/admin/social.js",
  "server/admin/global-platform.js"
];
for (const file of jsFiles) {
  try { execFileSync(process.execPath, ["--check", path.join(root, file)], { stdio: "pipe" }); }
  catch (error) { failures.push(`JavaScript syntax failed: ${file}: ${error.stderr?.toString().trim() || error.message}`); }
}

const manifestPath = path.join(root, "public/manifest.json");
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const icon of manifest.icons || []) {
    const iconPath = path.join(root, "public", icon.src.replace(/^\/+/, ""));
    if (!fs.existsSync(iconPath)) failures.push(`Missing manifest icon: ${icon.src}`);
  }

  const indexPath = path.join(root, "public/index.html");
  const workerPath = path.join(root, "public/service_worker.js");
  if (fs.existsSync(indexPath) && fs.existsSync(workerPath)) {
    const html = fs.readFileSync(indexPath, "utf8");
    const worker = fs.readFileSync(workerPath, "utf8");
    const assetBlock = worker.match(/const APP_FILES = \[([\s\S]*?)\];/);
    const precached = new Set((assetBlock?.[1].match(/"[^"]+"/g) || []).map((item) => item.slice(1, -1)));
    const appAssets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((match) => match[1]);
    for (const asset of appAssets) {
      if (!precached.has(asset)) failures.push(`App shell asset is not precached: ${asset}`);
    }
    if (!worker.includes('"/service_worker.js"')) {
      failures.push("Service worker must explicitly bypass its own fetch handler.");
    }
  }

  const pwaPath = path.join(root, "public/pwa.js");
  const manifestForShortcuts = path.join(root, "public/manifest.json");
  if (fs.existsSync(pwaPath) && fs.existsSync(manifestForShortcuts)) {
    const pwa = fs.readFileSync(pwaPath, "utf8");
    try {
      const shortcuts = JSON.parse(fs.readFileSync(manifestForShortcuts, "utf8")).shortcuts || [];
      const supportedTargets = new Set([...pwa.matchAll(/([a-z-]+):\s*"[^"]+"/g)].map((match) => match[1]));
      for (const shortcut of shortcuts) {
        const target = new URL(shortcut.url, "https://galaxy.invalid").searchParams.get("open");
        if (target && !supportedTargets.has(target) && !pwa.includes(`"${target}"`)) {
          failures.push(`Manifest shortcut has no PWA handler: ${target}`);
        }
      }
    } catch (error) { failures.push(`Could not validate manifest shortcuts: ${error.message}`); }
  }
  if (manifest.start_url !== "/" || manifest.display !== "standalone") {
    failures.push("Manifest must use start_url=/ and display=standalone");
  }
}

console.log("Galaxy release readiness");
for (const failure of failures) console.log(`[FAIL] ${failure}`);
console.log(failures.length ? `Release check failed (${failures.length}).` : "Release checks passed.");
process.exitCode = failures.length ? 1 : 0;
