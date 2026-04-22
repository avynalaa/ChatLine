import fs from "node:fs/promises";

import { resolveProviderConfig, resolveThreadModel, resolveThreadProvider } from "./config.js";
import { resolveAssetPath } from "./storage.js";

function joinTextContent(parts) {
  return parts
    .filter((part) => part.type === "text" && part.text?.trim())
    .map((part) => part.text.trim())
    .join("\n\n");
}

function extractOutputText(payload) {
  if (typeof payload?.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const chunks = [];

  for (const item of payload?.output || []) {
    if (item?.type !== "message") {
      continue;
    }

    for (const content of item.content || []) {
      if ((content?.type === "output_text" || content?.type === "text") && content.text) {
        chunks.push(content.text);
      }
    }
  }

  return chunks.join("\n").trim();
}

function extractChatCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;

  if (typeof content === "string") {
    return content.trim();
  }

  if (!Array.isArray(content)) {
    return "";
  }

  return content
    .map((part) => {
      if (part?.type === "text") {
        return part.text || "";
      }

      if (typeof part?.text === "string") {
        return part.text;
      }

      return "";
    })
    .join("\n")
    .trim();
}

function extractAnthropicText(payload) {
  return (payload?.content || [])
    .map((part) => (part?.type === "text" ? part.text || "" : ""))
    .join("\n")
    .trim();
}

async function fileToDataUrl(absolutePath, mimeType) {
  const buffer = await fs.readFile(absolutePath);
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

async function fileToBase64(absolutePath) {
  const buffer = await fs.readFile(absolutePath);
  return buffer.toString("base64");
}

async function buildOpenAIResponsesInput(config, messages) {
  const input = [];

  for (const message of messages) {
    if (!Array.isArray(message.content) || message.content.length === 0) {
      continue;
    }

    if (message.role === "user") {
      const content = [];

      for (const part of message.content) {
        if (part.type === "text" && part.text?.trim()) {
          content.push({
            type: "input_text",
            text: part.text
          });
        }

        if (part.type === "image") {
          const absolutePath = resolveAssetPath(config, part.assetPath);
          const imageUrl = await fileToDataUrl(absolutePath, part.mimeType);
          content.push({
            type: "input_image",
            image_url: imageUrl,
            detail: "auto"
          });
        }
      }

      if (content.length > 0) {
        input.push({
          role: "user",
          content
        });
      }

      continue;
    }

    const text = joinTextContent(message.content);
    if (!text) {
      continue;
    }

    input.push({
      role: message.role,
      content: text
    });
  }

  return input;
}

async function buildOpenAIChatMessages(config, messages, systemPrompt) {
  const mapped = [];

  if (systemPrompt?.trim()) {
    mapped.push({
      role: "system",
      content: systemPrompt
    });
  }

  for (const message of messages) {
    if (!Array.isArray(message.content) || message.content.length === 0) {
      continue;
    }

    if (message.role === "system") {
      const text = joinTextContent(message.content);
      if (text) {
        mapped.push({
          role: "system",
          content: text
        });
      }
      continue;
    }

    if (message.role === "user") {
      const content = [];

      for (const part of message.content) {
        if (part.type === "text" && part.text?.trim()) {
          content.push({
            type: "text",
            text: part.text
          });
        }

        if (part.type === "image") {
          const absolutePath = resolveAssetPath(config, part.assetPath);
          const imageUrl = await fileToDataUrl(absolutePath, part.mimeType);
          content.push({
            type: "image_url",
            image_url: {
              url: imageUrl,
              detail: "auto"
            }
          });
        }
      }

      if (content.length === 1 && content[0].type === "text") {
        mapped.push({
          role: "user",
          content: content[0].text
        });
      } else if (content.length > 0) {
        mapped.push({
          role: "user",
          content
        });
      }

      continue;
    }

    const text = joinTextContent(message.content);
    if (!text) {
      continue;
    }

    mapped.push({
      role: message.role,
      content: text
    });
  }

  return mapped;
}

async function buildAnthropicPayload(config, messages, systemPrompt) {
  const mappedMessages = [];
  const systemBlocks = [];

  if (systemPrompt?.trim()) {
    systemBlocks.push({
      type: "text",
      text: systemPrompt
    });
  }

  for (const message of messages) {
    if (!Array.isArray(message.content) || message.content.length === 0) {
      continue;
    }

    if (message.role === "system") {
      const text = joinTextContent(message.content);
      if (text) {
        systemBlocks.push({
          type: "text",
          text
        });
      }
      continue;
    }

    if (message.role === "user") {
      const content = [];

      for (const part of message.content) {
        if (part.type === "image") {
          const absolutePath = resolveAssetPath(config, part.assetPath);
          const base64 = await fileToBase64(absolutePath);
          content.push({
            type: "image",
            source: {
              type: "base64",
              media_type: part.mimeType,
              data: base64
            }
          });
        }

        if (part.type === "text" && part.text?.trim()) {
          content.push({
            type: "text",
            text: part.text
          });
        }
      }

      if (content.length > 0) {
        mappedMessages.push({
          role: "user",
          content
        });
      }

      continue;
    }

    const text = joinTextContent(message.content);
    if (!text) {
      continue;
    }

    mappedMessages.push({
      role: "assistant",
      content: text
    });
  }

  return {
    system: systemBlocks.length > 0 ? systemBlocks : undefined,
    messages: mappedMessages
  };
}

function buildOpenAIHeaders(apiKey) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`
  };
}

function buildAnthropicHeaders(providerConfig) {
  return {
    "Content-Type": "application/json",
    "x-api-key": providerConfig.apiKey,
    "anthropic-version": providerConfig.anthropicVersion
  };
}

function buildErrorMessage(status, payload) {
  const inner = payload?.error?.message || payload?.message || `HTTP ${status}`;
  return `${inner} (${status})`;
}

async function requestJson(url, init) {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(buildErrorMessage(response.status, payload));
  }

  return payload;
}

function assertApiConfig(providerConfig) {
  if (!providerConfig.apiKey) {
    switch (providerConfig.provider) {
      case "anthropic":
        throw new Error("Missing API key. Set ANTHROPIC_API_KEY or CHATLINE_ANTHROPIC_API_KEY in .env.");
      case "openai-chat":
        throw new Error("Missing API key. Set OPENAI_API_KEY or CHATLINE_OPENAI_CHAT_API_KEY in .env.");
      default:
        throw new Error("Missing API key. Set OPENAI_API_KEY or CHATLINE_OPENAI_API_KEY in .env.");
    }
  }
}

async function sendProviderRequest(config, thread, messages, systemPrompt) {
  const providerConfig = resolveProviderConfig(config, resolveThreadProvider(config, thread));
  const model = resolveThreadModel(config, thread);

  assertApiConfig(providerConfig);

  if (providerConfig.provider === "openai-responses") {
    const input = await buildOpenAIResponsesInput(config, messages);
    const payload = await requestJson(`${providerConfig.baseUrl}/responses`, {
      method: "POST",
      headers: buildOpenAIHeaders(providerConfig.apiKey),
      body: JSON.stringify({
        model,
        input,
        instructions: systemPrompt,
        store: false
      })
    });

    return {
      text: extractOutputText(payload),
      raw: payload
    };
  }

  if (providerConfig.provider === "openai-chat") {
    const chatMessages = await buildOpenAIChatMessages(config, messages, systemPrompt);
    const payload = await requestJson(`${providerConfig.baseUrl}/chat/completions`, {
      method: "POST",
      headers: buildOpenAIHeaders(providerConfig.apiKey),
      body: JSON.stringify({
        model,
        messages: chatMessages
      })
    });

    return {
      text: extractChatCompletionText(payload),
      raw: payload
    };
  }

  const anthropicPayload = await buildAnthropicPayload(config, messages, systemPrompt);
  const payload = await requestJson(`${providerConfig.baseUrl}/messages`, {
    method: "POST",
    headers: buildAnthropicHeaders(providerConfig),
    body: JSON.stringify({
      model,
      max_tokens: providerConfig.maxTokens,
      ...anthropicPayload
    })
  });

  return {
    text: extractAnthropicText(payload),
    raw: payload
  };
}

export async function createAssistantResponse(config, thread) {
  return sendProviderRequest(config, thread, thread.messages, config.systemPrompt);
}

export async function summarizeMessages(config, thread, messages) {
  const summaryMessages = [
    ...messages,
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            "Summarize the preceding conversation for future continuation.",
            "Preserve user preferences, decisions, unresolved questions, promised follow-ups, and any image-specific observations.",
            "Keep it compact, concrete, and no more than 14 bullets."
          ].join(" ")
        }
      ]
    }
  ];

  const response = await sendProviderRequest(
    config,
    thread,
    summaryMessages,
    `${config.systemPrompt}\n\nYou are compressing conversation state for a CLI chat app.`
  );

  return response.text;
}
