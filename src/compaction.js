import { summarizeMessages } from "./api.js";
import { createMessage, textPart } from "./storage.js";

function estimatePartSize(part) {
  if (part.type === "text") {
    return part.text?.length || 0;
  }

  if (part.type === "image") {
    return 800;
  }

  return 0;
}

export function estimateThreadSize(thread) {
  return (thread.messages || []).reduce((total, message) => {
    const contentSize = (message.content || []).reduce((sum, part) => sum + estimatePartSize(part), 0);
    return total + contentSize + 32;
  }, 0);
}

export function shouldCompact(config, thread) {
  if (config.compactMode !== "auto") {
    return false;
  }

  if (!Array.isArray(thread.messages) || thread.messages.length <= config.compactKeepMessages + 2) {
    return false;
  }

  return estimateThreadSize(thread) >= config.compactThresholdChars;
}

export async function compactThread(config, thread, reason = "manual") {
  const keepCount = Math.max(2, config.compactKeepMessages);

  if (!Array.isArray(thread.messages) || thread.messages.length <= keepCount + 1) {
    return { compacted: false, reason: "Not enough history to compact." };
  }

  const splitIndex = Math.max(1, thread.messages.length - keepCount);
  const olderMessages = thread.messages.slice(0, splitIndex);
  const recentMessages = thread.messages.slice(splitIndex);

  if (olderMessages.length === 0) {
    return { compacted: false, reason: "Nothing to compact." };
  }

  const summary = await summarizeMessages(config, thread, olderMessages);
  const summaryMessage = createMessage(
    "system",
    [
      textPart(
        [
          `Conversation summary from earlier turns (${reason} compaction on ${new Date().toISOString()}):`,
          summary
        ].join("\n\n")
      )
    ],
    {
      kind: "summary",
      compactedMessageIds: olderMessages.map((message) => message.id)
    }
  );

  thread.messages = [summaryMessage, ...recentMessages];
  thread.compactionCount = (thread.compactionCount || 0) + 1;
  thread.lastCompactedAt = new Date().toISOString();

  return {
    compacted: true,
    summaryLength: summary.length
  };
}
