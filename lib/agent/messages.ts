import type { AgUiMessage } from "@/lib/ag-ui";

type ClaudeMessage = {
  role: "user" | "assistant";
  content: string;
};

export function toClaudeMessages(messages: AgUiMessage[]): ClaudeMessage[] {
  return messages
    .filter((message): message is Extract<AgUiMessage, { role: "user" | "assistant" }> => {
      return message.role === "user" || message.role === "assistant";
    })
    .map((message) => ({
      role: message.role,
      content: typeof message.content === "string" ? message.content : textFromInputContent(message.content)
    }))
    .filter((message) => message.content.trim().length > 0);
}

function textFromInputContent(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }

  return content
    .map((part) => {
      if (part && typeof part === "object" && "type" in part && part.type === "text" && "text" in part) {
        return typeof part.text === "string" ? part.text : "";
      }

      return "";
    })
    .filter(Boolean)
    .join("\n");
}
