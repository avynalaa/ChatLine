#!/usr/bin/env node

import * as readline from "node:readline";
import { stdin as input, stdout as output } from "node:process";

import { createAssistantResponse } from "./api.js";
import { pasteClipboardImage } from "./clipboard.js";
import { compactThread, estimateThreadSize, shouldCompact } from "./compaction.js";
import {
  loadConfig,
  resolveProviderConfig,
  resolveThreadModel,
  resolveThreadProvider,
  SUPPORTED_PROVIDERS
} from "./config.js";
import {
  createMessage,
  createThread,
  ensureStorage,
  importImageAsset,
  inferThreadTitle,
  listThreads,
  loadThread,
  saveThread,
  textPart
} from "./storage.js";

const SLASH_COMMANDS = Object.freeze([
  "/help",
  "/threads",
  "/resume",
  "/new",
  "/title",
  "/provider",
  "/model",
  "/status",
  "/attach",
  "/paste-image",
  "/compact",
  "/exit"
]);

const ANSI_RESET = "\u001b[0m";
const ANSI_DIM = "\u001b[2m";
const ANSI_COLORS = Object.freeze([
  "\u001b[38;5;45m",
  "\u001b[38;5;51m",
  "\u001b[38;5;213m",
  "\u001b[38;5;220m"
]);
const THINKING_WORDS = Object.freeze([
  "thinking",
  "drafting",
  "sparkling",
  "polishing"
]);
const THINKING_FRAMES = Object.freeze([
  "o . .",
  ". o .",
  ". . o",
  ". o ."
]);

function colorize(text, prefix) {
  return `${prefix}${text}${ANSI_RESET}`;
}

function createThinkingAnimation(config, thread) {
  const descriptor = `${getThreadProvider(config, thread)} / ${getThreadModel(config, thread)}`;

  if (!output.isTTY || process.env.NO_COLOR) {
    console.log(`[thinking with ${descriptor}]`);
    return () => {};
  }

  let frameIndex = 0;

  const render = () => {
    const color = ANSI_COLORS[frameIndex % ANSI_COLORS.length];
    const word = THINKING_WORDS[frameIndex % THINKING_WORDS.length];
    const frame = THINKING_FRAMES[frameIndex % THINKING_FRAMES.length];
    const line = `${colorize(frame, color)} ${colorize(word, color)} ${colorize(descriptor, ANSI_DIM)}`;
    readline.cursorTo(output, 0);
    readline.clearLine(output, 0);
    output.write(line);
    frameIndex += 1;
  };

  render();
  const timer = setInterval(render, 120);
  timer.unref?.();

  return () => {
    clearInterval(timer);
    readline.cursorTo(output, 0);
    readline.clearLine(output, 0);
  };
}

function printHelp() {
  console.log("ChatLine");
  console.log("");
  console.log("Usage:");
  console.log("  chatline                  Start a new chat");
  console.log("  chatline list             List saved chats");
  console.log("  chatline resume ID        Resume a saved chat");
  console.log("  node src/cli.js           Start a new chat");
  console.log("  node src/cli.js list      List saved chats");
  console.log("  node src/cli.js resume ID Resume a saved chat");
  console.log("");
  console.log("Interactive commands:");
  console.log("  /help              Show commands");
  console.log("  /threads           List saved chats");
  console.log("  /resume [id|num]   Arrow-pick or switch to a saved chat");
  console.log("  /new [title]       Create and switch to a new chat");
  console.log("  /title <title>     Rename the current chat");
  console.log("  /provider [name]   Show or change the provider");
  console.log("  /model [name]      Show or change the model for this chat");
  console.log("  /status            Show thread and compaction status");
  console.log("  /attach <path>     Queue an image file for the next message");
  console.log("  /paste-image       Queue a clipboard image for the next message");
  console.log("  /compact           Compact older history now");
  console.log("  /exit              Leave the session");
  console.log("");
  console.log(`Providers: ${SUPPORTED_PROVIDERS.join(", ")}`);
  console.log("Shortcut: Alt+V queues a clipboard image on Windows.");
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

function formatPrompt(thread, pendingAttachments = []) {
  const attachmentLabel = pendingAttachments.length > 0 ? ` [${pendingAttachments.length} img]` : "";
  return `${thread.id.slice(-8)}${attachmentLabel} > `;
}

function formatResumePrompt(thread) {
  return `${thread.id.slice(-8)} [resume] > `;
}

function getThreadProvider(config, thread) {
  return resolveThreadProvider(config, thread);
}

function getThreadModel(config, thread) {
  return resolveThreadModel(config, thread);
}

function normalizeLoadedThread(config, thread) {
  if (!thread.provider) {
    thread.provider = config.defaultProvider;
  }

  if (!thread.model) {
    thread.model = getThreadModel(config, thread);
  }

  return thread;
}

function parseCommand(line) {
  const trimmed = line.trim();
  const firstSpace = trimmed.indexOf(" ");

  if (firstSpace === -1) {
    return {
      name: trimmed.toLowerCase(),
      rest: ""
    };
  }

  return {
    name: trimmed.slice(0, firstSpace).toLowerCase(),
    rest: trimmed.slice(firstSpace + 1).trim()
  };
}

function getSlashSuggestions(line) {
  const trimmed = line.trim();

  if (!trimmed.startsWith("/")) {
    return [];
  }

  if (trimmed.includes(" ")) {
    return [];
  }

  return SLASH_COMMANDS.filter((command) => command.startsWith(trimmed.toLowerCase()));
}

async function printThreadList(config) {
  const threads = await listThreads(config);

  if (threads.length === 0) {
    console.log("No saved chats.");
    return;
  }

  for (const thread of threads) {
    const provider = thread.provider || config.defaultProvider;
    console.log(`${thread.id}  ${provider}  ${formatDate(thread.updatedAt)}  ${thread.messageCount} msgs  ${thread.title}`);
  }
}

function printIntro(config, thread) {
  const provider = getThreadProvider(config, thread);
  console.log(`Chat ${thread.id}`);
  console.log(`Title: ${thread.title}`);
  console.log(`Provider: ${provider}`);
  console.log(`Model: ${getThreadModel(config, thread)}`);
  console.log("Type a message or use /help.");
  console.log("");
}

function renderMessageLines(message) {
  const label =
    message.role === "user"
      ? "You"
      : message.role === "assistant"
        ? "Assistant"
        : message.meta?.kind === "summary"
          ? "Summary"
          : "System";

  const lines = [`${label}:`];

  for (const part of message.content || []) {
    if (part.type === "text" && part.text) {
      for (const line of String(part.text).split(/\r?\n/)) {
        lines.push(line);
      }
      continue;
    }

    if (part.type === "image") {
      lines.push(`[image: ${part.sourceName || "attachment"}]`);
    }
  }

  return lines;
}

function printThreadHistory(thread, limit = 12) {
  const messages = Array.isArray(thread.messages) ? thread.messages : [];

  if (messages.length === 0) {
    return;
  }

  const visibleMessages = messages.slice(-limit);
  const hiddenCount = Math.max(0, messages.length - visibleMessages.length);

  console.log("Recent history:");
  if (hiddenCount > 0) {
    console.log(`[showing last ${visibleMessages.length} of ${messages.length} messages]`);
  }

  for (const message of visibleMessages) {
    for (const line of renderMessageLines(message)) {
      console.log(line);
    }
    console.log("");
  }
}

function getLatestSummaryMessage(thread) {
  return (thread.messages || []).find((message) => message?.meta?.kind === "summary") || null;
}

function printThreadStatus(config, thread) {
  const summaryMessage = getLatestSummaryMessage(thread);
  const summaryText = summaryMessage?.content?.find((part) => part.type === "text")?.text || "";
  const preview = summaryText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");

  console.log(`Thread: ${thread.id}`);
  console.log(`Title: ${thread.title}`);
  console.log(`Provider: ${getThreadProvider(config, thread)}`);
  console.log(`Model: ${getThreadModel(config, thread)}`);
  console.log(`Messages: ${(thread.messages || []).length}`);
  console.log(`Estimated size: ~${estimateThreadSize(thread)} chars`);
  console.log(`Compactions: ${thread.compactionCount || 0}`);
  console.log(`Last compacted: ${thread.lastCompactedAt ? formatDate(thread.lastCompactedAt) : "never"}`);

  if (!summaryMessage) {
    console.log("Stored summary: none");
    return;
  }

  console.log(`Stored summary: yes (${summaryText.length} chars)`);
  if (preview) {
    console.log(`Summary preview: ${preview}`);
  }
}

async function runCompactionIfNeeded(config, thread, label) {
  if (!shouldCompact(config, thread)) {
    return false;
  }

  console.log(`[compacting history: ~${estimateThreadSize(thread)} chars]`);
  const result = await compactThread(config, thread, label);
  if (result.compacted) {
    console.log(`[history compacted: summary ${result.summaryLength} chars]`);
    return true;
  }

  console.log(`[history not compacted: ${result.reason}]`);
  return false;
}

async function queueImageFromFile(config, thread, pendingAttachments, sourcePath) {
  const image = await importImageAsset(config, thread.id, sourcePath);
  pendingAttachments.push(image);
  return image;
}

async function queueImageFromClipboard(config, thread, pendingAttachments) {
  const image = await pasteClipboardImage(config, thread.id);
  pendingAttachments.push(image);
  return image;
}

async function handleSlashCommand(config, thread, pendingAttachments, line) {
  const command = parseCommand(line);

  switch (command.name) {
    case "/help":
      printHelp();
      return { thread };
    case "/threads":
      await printThreadList(config);
      return { thread };
    case "/resume": {
      if (!command.rest) {
        const threads = await listThreads(config);
        if (threads.length === 0) {
          console.log("No saved chats.");
          return { thread };
        }
        if (!input.isTTY) {
          for (const [index, entry] of threads.entries()) {
            console.log(`${index + 1}. ${entry.id}  ${entry.provider}  ${formatDate(entry.updatedAt)}  ${entry.messageCount} msgs  ${entry.title}`);
          }
          console.log("Type a number or thread id to switch. Press Enter to cancel.");
          return { thread, resumePicker: { threads, selectedIndex: 0 } };
        }
        return { thread, resumePicker: { threads, selectedIndex: 0 } };
      }

      const threads = await listThreads(config);
      let threadId = command.rest;

      if (/^\d+$/.test(command.rest)) {
        const selected = threads[Number.parseInt(command.rest, 10) - 1];
        if (!selected) {
          console.log("Invalid thread number.");
          return { thread };
        }
        threadId = selected.id;
      }

      const nextThread = await loadThread(config, threadId);
      pendingAttachments.length = 0;
      const normalizedThread = normalizeLoadedThread(config, nextThread);
      console.log(`Switched to ${normalizedThread.id} (${normalizedThread.title})`);
      return { thread: normalizedThread, showHistory: true };
    }
    case "/new": {
      const providerConfig = resolveProviderConfig(config);
      const nextThread = createThread(command.rest, providerConfig.provider, providerConfig.model);
      const savedThread = await saveThread(config, nextThread);
      pendingAttachments.length = 0;
      console.log(`Started ${savedThread.id} (${savedThread.title})`);
      return { thread: savedThread };
    }
    case "/title":
      if (!command.rest) {
        console.log("Usage: /title <new title>");
        return { thread };
      }
      thread.title = command.rest;
      thread = await saveThread(config, thread);
      console.log(`[renamed chat to "${thread.title}"]`);
      return { thread };
    case "/provider":
      if (!command.rest) {
        console.log(getThreadProvider(config, thread));
        return { thread };
      }
      try {
        const providerConfig = resolveProviderConfig(config, command.rest);
        thread.provider = providerConfig.provider;
        thread.model = providerConfig.model;
        thread = await saveThread(config, thread);
        console.log(`[provider set to ${thread.provider}; model reset to ${thread.model}]`);
      } catch (error) {
        console.log(`${error.message}. Supported providers: ${SUPPORTED_PROVIDERS.join(", ")}`);
      }
      return { thread };
    case "/model":
      if (!command.rest) {
        console.log(getThreadModel(config, thread));
        return { thread };
      }
      thread.model = command.rest;
      thread = await saveThread(config, thread);
      console.log(`[model set to ${thread.model}]`);
      return { thread };
    case "/status":
      printThreadStatus(config, thread);
      return { thread };
    case "/attach":
      if (!command.rest) {
        console.log("Usage: /attach <image-path>");
        return { thread };
      }
      {
        const image = await queueImageFromFile(config, thread, pendingAttachments, command.rest);
        console.log(`[queued image: ${image.sourceName}]`);
      }
      return { thread };
    case "/paste-image":
      await queueImageFromClipboard(config, thread, pendingAttachments);
      console.log("[queued image from clipboard]");
      return { thread };
    case "/compact": {
      const result = await compactThread(config, thread, "manual");
      if (result.compacted) {
        thread = await saveThread(config, thread);
        console.log(`[history compacted: summary ${result.summaryLength} chars]`);
      } else {
        console.log(`[history not compacted: ${result.reason}]`);
      }
      return { thread };
    }
    case "/exit":
    case "/quit":
      return { thread, exit: true };
    default:
      console.log("Unknown command. Use /help.");
      return { thread };
  }
}

async function sendMessage(config, thread, pendingAttachments, line) {
  const parts = [];

  if (line.trim()) {
    parts.push(textPart(line));
  }

  for (const attachment of pendingAttachments) {
    parts.push(attachment);
  }

  if (parts.length === 0) {
    throw new Error("Message is empty. Type text or queue an attachment first.");
  }

  pendingAttachments.length = 0;

  const userMessage = createMessage("user", parts);
  thread.messages.push(userMessage);

  if (thread.title === "Untitled chat" && line.trim()) {
    thread.title = inferThreadTitle(line);
  }

  await runCompactionIfNeeded(config, thread, "auto");
  thread = await saveThread(config, thread);

  const stopThinkingAnimation = createThinkingAnimation(config, thread);
  let assistant;
  try {
    assistant = await createAssistantResponse(config, thread);
  } finally {
    stopThinkingAnimation();
  }
  thread.messages.push(createMessage("assistant", [textPart(assistant.text || "(empty response)")]));
  thread = await saveThread(config, thread);

  console.log("");
  console.log(assistant.text || "(empty response)");
  console.log("");

  return thread;
}

async function createFreshThread(config, title = "") {
  const providerConfig = resolveProviderConfig(config);
  return saveThread(config, createThread(title, providerConfig.provider, providerConfig.model));
}

async function runSession(config, thread) {
  const rl = readline.createInterface({
    input,
    output,
    historySize: 500
  });

  const pendingAttachments = [];
  let closed = false;
  let processing = Promise.resolve();
  let pasteInFlight = false;
  let redrawScheduled = false;
  let resumePicker = null;
  let suppressNextLine = false;

  function currentPrompt() {
    if (resumePicker) {
      return formatResumePrompt(thread);
    }
    return formatPrompt(thread, pendingAttachments);
  }

  function currentTransientLines() {
    if (resumePicker) {
      return resumePicker.threads.map((entry, index) => {
        const marker = index === resumePicker.selectedIndex ? ">" : " ";
        return `${marker} ${index + 1}. ${entry.provider}  ${entry.messageCount} msgs  ${entry.title}`;
      }).concat("Use Up/Down + Enter, type a number/id, or Esc to cancel.");
    }

    const suggestions = getSlashSuggestions(rl.line);
    return suggestions.length > 0 ? [`[commands: ${suggestions.join(" ")}]`] : [];
  }

  function isSlashEditing() {
    return rl.line.trimStart().startsWith("/");
  }

  function clearTransientUi() {
    if (!input.isTTY || closed) {
      return;
    }

    readline.cursorTo(output, 0);
    readline.clearScreenDown(output);
  }

  function redrawInput() {
    if (!input.isTTY || closed) {
      return;
    }

    const prompt = currentPrompt();
    const transientLines = currentTransientLines();

    readline.cursorTo(output, 0);
    readline.clearScreenDown(output);
    output.write(`${prompt}${rl.line}`);

    if (transientLines.length > 0) {
      for (const line of transientLines) {
        output.write(`\n${line}`);
      }
      readline.moveCursor(output, 0, -transientLines.length);
    }

    readline.cursorTo(output, prompt.length + rl.cursor);
  }

  function scheduleRedraw() {
    if (!input.isTTY || redrawScheduled || closed) {
      return;
    }

    redrawScheduled = true;
    setImmediate(() => {
      redrawScheduled = false;
      redrawInput();
    });
  }

  function refreshPrompt() {
    if (!input.isTTY) {
      rl.setPrompt(currentPrompt());
      rl.prompt();
      return;
    }

    redrawInput();
  }

  function logAndRefresh(message) {
    if (!input.isTTY) {
      console.log(message);
      return;
    }

    const preservedLine = rl.line;
    const preservedCursor = rl.cursor;
    readline.cursorTo(output, 0);
    readline.clearScreenDown(output);
    console.log(message);
    rl.line = preservedLine;
    rl.cursor = preservedCursor;
    redrawInput();
  }

  async function switchToThread(threadId) {
    const nextThread = await loadThread(config, threadId);
    pendingAttachments.length = 0;
    thread = normalizeLoadedThread(config, nextThread);
    console.log(`Switched to ${thread.id} (${thread.title})`);
    printThreadHistory(thread);
  }

  printIntro(config, thread);
  printThreadHistory(thread);
  refreshPrompt();

  const handleKeypress = (character, key = {}) => {
    if (closed) {
      return;
    }

    if (key.meta && key.name === "v") {
      if (pasteInFlight) {
        return;
      }

      pasteInFlight = true;
      processing = processing.finally(async () => {
        try {
          await queueImageFromClipboard(config, thread, pendingAttachments);
          logAndRefresh("[queued image from clipboard]");
        } catch (error) {
          logAndRefresh(`Paste failed: ${error.message}`);
        } finally {
          pasteInFlight = false;
        }
      });
      return;
    }

    if (resumePicker) {
      if (key.name === "up") {
        resumePicker.selectedIndex =
          (resumePicker.selectedIndex - 1 + resumePicker.threads.length) % resumePicker.threads.length;
        rl.line = "";
        rl.cursor = 0;
        scheduleRedraw();
        return;
      }

      if (key.name === "down") {
        resumePicker.selectedIndex = (resumePicker.selectedIndex + 1) % resumePicker.threads.length;
        rl.line = "";
        rl.cursor = 0;
        scheduleRedraw();
        return;
      }

      if ((key.name === "return" || key.name === "enter") && !rl.line.trim()) {
        suppressNextLine = true;
        const selectedThread = resumePicker.threads[resumePicker.selectedIndex];
        resumePicker = null;
        processing = processing.finally(async () => {
          try {
            clearTransientUi();
            await switchToThread(selectedThread.id);
          } catch (error) {
            console.error(`Resume failed: ${error.message}`);
          }
          refreshPrompt();
        });
        return;
      }

      if (key.name === "escape") {
        resumePicker = null;
        rl.line = "";
        rl.cursor = 0;
        logAndRefresh("[resume cancelled]");
        return;
      }
    }

    if (key.ctrl || key.meta) {
      return;
    }

    if (resumePicker) {
      scheduleRedraw();
      return;
    }

    if (character === "/") {
      scheduleRedraw();
      return;
    }

    if (
      isSlashEditing() &&
      (
        key.name === "backspace" ||
        key.name === "delete" ||
        key.name === "left" ||
        key.name === "right" ||
        key.name === "home" ||
        key.name === "end"
      )
    ) {
      scheduleRedraw();
    }
  };

  if (input.isTTY) {
    readline.emitKeypressEvents(input, rl);
    input.on("keypress", handleKeypress);
  }

  try {
    rl.on("line", (line) => {
      processing = processing.finally(async () => {
        if (closed) {
          return;
        }

        if (suppressNextLine) {
          suppressNextLine = false;
          refreshPrompt();
          return;
        }

        if (resumePicker) {
          const choices = resumePicker.threads;
          resumePicker = null;

          let threadId = line.trim();
          if (!threadId) {
            const selected = choices[0];
            if (!selected) {
              console.log("[resume cancelled]");
              refreshPrompt();
              return;
            }
            threadId = selected.id;
          }

          if (/^\d+$/.test(threadId)) {
            const selected = choices[Number.parseInt(threadId, 10) - 1];
            if (!selected) {
              console.log("Invalid thread number.");
              refreshPrompt();
              return;
            }
            threadId = selected.id;
          }

          try {
            await switchToThread(threadId);
          } catch (error) {
            console.error(`Resume failed: ${error.message}`);
          }

          refreshPrompt();
          return;
        }

        if (!line.trim() && pendingAttachments.length === 0) {
          refreshPrompt();
          return;
        }

        clearTransientUi();

        if (line.startsWith("//")) {
          line = line.slice(1);
        }

        if (line.trim().startsWith("/")) {
          try {
            const result = await handleSlashCommand(config, thread, pendingAttachments, line);
            thread = result.thread;
            resumePicker = result.resumePicker || null;

            if (result.showHistory) {
              printThreadHistory(thread);
            }

            if (result.exit) {
              closed = true;
              rl.close();
              return;
            }
          } catch (error) {
            console.error(`Command failed: ${error.message}`);
          }

          refreshPrompt();
          return;
        }

        try {
          thread = await sendMessage(config, thread, pendingAttachments, line);
        } catch (error) {
          console.error(`Send failed: ${error.message}`);
        }

        refreshPrompt();
      });
    });

    await new Promise((resolve) => {
      rl.on("close", () => {
        closed = true;
        resolve();
      });
    });
  } finally {
    await processing.catch(() => {});
    if (input.isTTY) {
      input.off("keypress", handleKeypress);
    }
    rl.close();
  }
}

async function main() {
  const config = loadConfig();
  await ensureStorage(config);

  const [command, ...rest] = process.argv.slice(2);

  if (!command) {
    const thread = await createFreshThread(config);
    await runSession(config, thread);
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "list") {
    await printThreadList(config);
    return;
  }

  if (command === "new") {
    const thread = await createFreshThread(config, rest.join(" "));
    await runSession(config, thread);
    return;
  }

  if (command === "resume") {
    if (!rest[0]) {
      throw new Error("Missing thread id. Usage: node src/cli.js resume <thread-id>");
    }

    const thread = normalizeLoadedThread(config, await loadThread(config, rest[0]));
    await runSession(config, thread);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
