import fs from "node:fs";
import path from "node:path";

export const SUPPORTED_PROVIDERS = Object.freeze([
  "openai-responses",
  "openai-chat",
  "anthropic"
]);

const DEFAULT_MODELS = Object.freeze({
  "openai-responses": "gpt-4.1-mini",
  "openai-chat": "gpt-4.1-mini",
  anthropic: "claude-sonnet-4-20250514"
});

function parseEnvFile(text) {
  const values = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value.replace(/\\n/g, "\n");
  }

  return values;
}

function loadEnv(cwd) {
  const envPath = path.join(cwd, ".env");

  if (!fs.existsSync(envPath)) {
    return { ...process.env };
  }

  const fileValues = parseEnvFile(fs.readFileSync(envPath, "utf8"));
  return { ...process.env, ...fileValues };
}

function toPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeCompactMode(value) {
  const normalized = (value ?? "auto").trim().toLowerCase();
  if (normalized === "off" || normalized === "manual" || normalized === "auto") {
    return normalized;
  }

  return "auto";
}

function firstDefined(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  return "";
}

export function normalizeProvider(value) {
  const normalized = (value ?? "openai-responses").trim().toLowerCase();
  return SUPPORTED_PROVIDERS.includes(normalized) ? normalized : "";
}

export function resolveProviderConfig(config, providerName = config.defaultProvider) {
  const provider = normalizeProvider(providerName);

  if (!provider) {
    throw new Error(`Unsupported provider: ${providerName}`);
  }

  return {
    provider,
    ...config.providers[provider]
  };
}

export function resolveThreadProvider(config, thread) {
  return normalizeProvider(thread?.provider) || config.defaultProvider;
}

export function resolveThreadModel(config, thread) {
  const providerConfig = resolveProviderConfig(config, resolveThreadProvider(config, thread));
  return thread?.model || providerConfig.model;
}

export function loadConfig(cwd = process.cwd()) {
  const env = loadEnv(cwd);
  const dataDir = path.resolve(cwd, env.CHATLINE_DATA_DIR || ".chatline");
  const defaultProvider = normalizeProvider(env.CHATLINE_PROVIDER) || "openai-responses";
  const sharedSystemPrompt = env.CHATLINE_SYSTEM_PROMPT || "You are a concise, helpful AI assistant.";
  const sharedBaseUrl = env.CHATLINE_BASE_URL || "";
  const sharedModel = env.CHATLINE_MODEL || "";
  const sharedApiKey = env.CHATLINE_API_KEY || "";

  return {
    cwd,
    dataDir,
    threadsDir: path.join(dataDir, "threads"),
    assetsDir: path.join(dataDir, "assets"),
    defaultProvider,
    systemPrompt: sharedSystemPrompt,
    compactMode: normalizeCompactMode(env.CHATLINE_COMPACT_MODE),
    compactThresholdChars: toPositiveInteger(env.CHATLINE_COMPACT_THRESHOLD_CHARS, 24000),
    compactKeepMessages: toPositiveInteger(env.CHATLINE_COMPACT_KEEP_MESSAGES, 8),
    providers: {
      "openai-responses": {
        apiKey: firstDefined(env.CHATLINE_OPENAI_API_KEY, env.OPENAI_API_KEY, sharedApiKey),
        baseUrl: firstDefined(env.CHATLINE_OPENAI_BASE_URL, env.OPENAI_BASE_URL, sharedBaseUrl, "https://api.openai.com/v1").replace(/\/+$/, ""),
        model: firstDefined(env.CHATLINE_OPENAI_MODEL, env.OPENAI_MODEL, sharedModel, DEFAULT_MODELS["openai-responses"])
      },
      "openai-chat": {
        apiKey: firstDefined(env.CHATLINE_OPENAI_CHAT_API_KEY, env.CHATLINE_OPENAI_API_KEY, env.OPENAI_API_KEY, sharedApiKey),
        baseUrl: firstDefined(env.CHATLINE_OPENAI_CHAT_BASE_URL, env.CHATLINE_OPENAI_BASE_URL, env.OPENAI_BASE_URL, sharedBaseUrl, "https://api.openai.com/v1").replace(/\/+$/, ""),
        model: firstDefined(env.CHATLINE_OPENAI_CHAT_MODEL, env.CHATLINE_OPENAI_MODEL, env.OPENAI_MODEL, sharedModel, DEFAULT_MODELS["openai-chat"])
      },
      anthropic: {
        apiKey: firstDefined(env.CHATLINE_ANTHROPIC_API_KEY, env.ANTHROPIC_API_KEY, sharedApiKey),
        baseUrl: firstDefined(env.CHATLINE_ANTHROPIC_BASE_URL, env.ANTHROPIC_BASE_URL, sharedBaseUrl, "https://api.anthropic.com/v1").replace(/\/+$/, ""),
        model: firstDefined(env.CHATLINE_ANTHROPIC_MODEL, env.ANTHROPIC_MODEL, sharedModel, DEFAULT_MODELS.anthropic),
        anthropicVersion: firstDefined(env.CHATLINE_ANTHROPIC_VERSION, "2023-06-01"),
        maxTokens: toPositiveInteger(env.CHATLINE_ANTHROPIC_MAX_TOKENS, 2048)
      }
    }
  };
}
