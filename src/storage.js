import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const SUPPORTED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function nowIso() {
  return new Date().toISOString();
}

function toPortablePath(relativePath) {
  return relativePath.split(path.sep).join("/");
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function defaultTitle() {
  return "Untitled chat";
}

export function inferThreadTitle(text) {
  const compact = String(text || "")
    .replace(/\s+/g, " ")
    .trim();

  if (!compact) {
    return defaultTitle();
  }

  return compact.length > 60 ? `${compact.slice(0, 57)}...` : compact;
}

export async function ensureStorage(config) {
  await fs.mkdir(config.threadsDir, { recursive: true });
  await fs.mkdir(config.assetsDir, { recursive: true });
}

export function createThread(title, provider, model) {
  const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  return {
    version: 1,
    id: `${timestamp}-${randomUUID().slice(0, 8)}`,
    title: title?.trim() || defaultTitle(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    provider,
    model,
    messages: [],
    compactionCount: 0,
    lastCompactedAt: null
  };
}

export function createMessage(role, content, meta = {}) {
  return {
    id: randomUUID(),
    role,
    createdAt: nowIso(),
    content,
    meta
  };
}

export function textPart(text) {
  return {
    type: "text",
    text
  };
}

export function imagePart(assetPath, mimeType, sourceName) {
  return {
    type: "image",
    assetPath,
    mimeType,
    sourceName
  };
}

function threadFilePath(config, threadId) {
  return path.join(config.threadsDir, `${threadId}.json`);
}

export async function saveThread(config, thread) {
  const output = {
    ...thread,
    updatedAt: nowIso()
  };

  await fs.writeFile(threadFilePath(config, output.id), `${JSON.stringify(output, null, 2)}\n`, "utf8");
  return output;
}

export async function loadThread(config, threadId) {
  const raw = await fs.readFile(threadFilePath(config, threadId), "utf8");
  return JSON.parse(raw);
}

export async function listThreads(config) {
  let entries = [];

  try {
    entries = await fs.readdir(config.threadsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const threads = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) {
      continue;
    }

    const fullPath = path.join(config.threadsDir, entry.name);
    const raw = await fs.readFile(fullPath, "utf8");
    const parsed = JSON.parse(raw);
    threads.push({
      id: parsed.id,
      title: parsed.title || defaultTitle(),
      updatedAt: parsed.updatedAt || parsed.createdAt,
      createdAt: parsed.createdAt,
      provider: parsed.provider || "",
      model: parsed.model,
      messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0
    });
  }

  return threads.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
}

function inferMimeType(filePath) {
  const extension = path.extname(filePath).toLowerCase();

  switch (extension) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    default:
      return "";
  }
}

export async function importImageAsset(config, threadId, sourcePath, sourceName = null) {
  const absoluteSource = path.resolve(config.cwd, sourcePath);
  const extension = path.extname(absoluteSource).toLowerCase();

  if (!SUPPORTED_IMAGE_EXTENSIONS.has(extension)) {
    throw new Error("Unsupported image type. Use PNG, JPG, JPEG, WEBP, or GIF.");
  }

  await fs.access(absoluteSource);

  const baseName = slugify(path.basename(sourceName || absoluteSource, extension)) || "image";
  const targetName = `${threadId}-${Date.now()}-${baseName}${extension}`;
  const absoluteTarget = path.join(config.assetsDir, targetName);

  await fs.copyFile(absoluteSource, absoluteTarget);

  return imagePart(toPortablePath(path.relative(config.dataDir, absoluteTarget)), inferMimeType(absoluteTarget), path.basename(sourceName || absoluteSource));
}

export function resolveAssetPath(config, assetPath) {
  return path.resolve(config.dataDir, assetPath);
}
