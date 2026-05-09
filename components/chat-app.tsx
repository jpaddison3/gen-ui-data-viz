"use client";

import { FormEvent, KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { A2UIRenderer } from "@/components/a2ui-renderer";
import { EventType, type AgUiEvent, type AgUiMessage, type RunAgentInput } from "@/lib/ag-ui";
import type { A2UIAction, A2UISurfaceEnvelope } from "@/lib/a2ui/types";

type ChatStatus = "idle" | "running" | "error";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  surfaces: A2UISurfaceEnvelope[];
};

type ToolActivity = {
  id: string;
  name: string;
  args: string;
  result?: string;
  status: "running" | "done";
};

type MessageBlock =
  | {
      type: "paragraph";
      text: string;
    }
  | {
      type: "heading";
      level: 1 | 2 | 3 | 4;
      text: string;
    }
  | {
      type: "code";
      code: string;
      language?: string;
    }
  | {
      type: "unorderedList";
      items: string[];
    }
  | {
      type: "orderedList";
      items: string[];
    }
  | {
      type: "blockquote";
      text: string;
    }
  | {
      type: "table";
      header: string[];
      rows: string[][];
      alignments: TableAlignment[];
    }
  | {
      type: "thematicBreak";
    };

type TableAlignment = "left" | "center" | "right" | "default";

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: "welcome",
    role: "assistant",
    content: "What data should we visualize?",
    surfaces: []
  }
];

const SUGGESTIONS = [
  "Show me data about the price of solar power over time.",
  "Make an interactive log plot of synthetic AI compute growth.",
  "Compare renewable energy costs with a bar chart.",
  "Make an interactive scatter plot comparing project ideas by impact and effort."
];

export function ChatApp() {
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<ChatStatus>("idle");
  const [activities, setActivities] = useState<ToolActivity[]>([]);
  const [memoryFiles, setMemoryFiles] = useState<string[]>([]);
  const [threadId, setThreadId] = useState("pending");
  const abortController = useRef<AbortController | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const transcriptMessages = useMemo(
    () =>
      messages.filter((message) => {
        return message.content.trim().length > 0 || message.surfaces.length > 0;
      }),
    [messages]
  );

  useEffect(() => {
    setThreadId(crypto.randomUUID());
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ block: "end" });
  }, [transcriptMessages, activities.length, status]);

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || status === "running") {
      return;
    }

    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: trimmed,
      surfaces: []
    };
    const nextMessages = [...messages, userMessage];

    setMessages(nextMessages);
    setInput("");
    setStatus("running");
    setActivities([]);

    const controller = new AbortController();
    abortController.current = controller;

    try {
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream"
        },
        body: JSON.stringify(toRunAgentInput(nextMessages, activeThreadId(threadId, setThreadId))),
        signal: controller.signal
      });

      if (!response.ok || !response.body) {
        throw new Error(`Agent request failed: ${response.status}`);
      }

      await readAgUiStream(response.body, handleEvent);
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        setStatus("error");
        appendAssistantError(error instanceof Error ? error.message : "Unknown request failure");
      }
    } finally {
      abortController.current = null;
      setStatus((current) => (current === "running" ? "idle" : current));
    }
  }

  function stopRun() {
    abortController.current?.abort();
    setStatus("idle");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendMessage(input);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(input);
    }
  }

  function handleA2UIAction(action: A2UIAction) {
    const payload = action.payload === undefined ? "" : ` with payload ${JSON.stringify(action.payload)}`;
    void sendMessage(`A2UI action selected: ${action.name}${payload}`);
  }

  function handleEvent(event: AgUiEvent) {
    switch (event.type) {
      case EventType.RUN_STARTED:
        setStatus("running");
        break;

      case EventType.RUN_FINISHED:
        setStatus("idle");
        break;

      case EventType.RUN_ERROR:
        setStatus("error");
        appendAssistantError(event.message);
        break;

      case EventType.STATE_SNAPSHOT:
        handleStateSnapshot(event.snapshot);
        break;

      case EventType.TEXT_MESSAGE_START:
        ensureAssistantMessage(event.messageId);
        break;

      case EventType.TEXT_MESSAGE_CONTENT:
        appendAssistantDelta(event.messageId, event.delta);
        break;

      case EventType.TOOL_CALL_START:
        setActivities((current) => [
          ...current,
          {
            id: event.toolCallId,
            name: event.toolCallName,
            args: "",
            status: "running"
          }
        ]);
        break;

      case EventType.TOOL_CALL_ARGS:
        setActivities((current) =>
          current.map((activity) =>
            activity.id === event.toolCallId ? { ...activity, args: activity.args + event.delta } : activity
          )
        );
        break;

      case EventType.TOOL_CALL_END:
        setActivities((current) =>
          current.map((activity) => (activity.id === event.toolCallId ? { ...activity, status: "done" } : activity))
        );
        break;

      case EventType.TOOL_CALL_RESULT:
        setActivities((current) =>
          current.map((activity) =>
            activity.id === event.toolCallId ? { ...activity, result: summarizeToolResult(event.content) } : activity
          )
        );
        break;

      case EventType.CUSTOM:
        if (event.name === "a2ui.surface") {
          appendA2UISurface(event.value as A2UISurfaceEnvelope);
        }
        break;

      default:
        break;
    }
  }

  function handleStateSnapshot(snapshot: unknown) {
    if (!snapshot || typeof snapshot !== "object" || !("memoryFiles" in snapshot)) {
      return;
    }

    const files = (snapshot as { memoryFiles?: unknown }).memoryFiles;
    if (Array.isArray(files)) {
      setMemoryFiles(files.filter((file): file is string => typeof file === "string"));
    }
  }

  function ensureAssistantMessage(messageId: string) {
    setMessages((current) => {
      if (current.some((message) => message.id === messageId)) {
        return current;
      }

      return [
        ...current,
        {
          id: messageId,
          role: "assistant",
          content: "",
          surfaces: []
        }
      ];
    });
  }

  function appendAssistantDelta(messageId: string, delta: string) {
    setMessages((current) => {
      const exists = current.some((message) => message.id === messageId);
      const base = exists
        ? current
        : [
            ...current,
            {
              id: messageId,
              role: "assistant" as const,
              content: "",
              surfaces: []
            }
          ];

      return base.map((message) =>
        message.id === messageId ? { ...message, content: message.content + delta } : message
      );
    });
  }

  function appendA2UISurface(surface: A2UISurfaceEnvelope) {
    setMessages((current) => {
      const exists = current.some((message) => message.id === surface.messageId);
      const base = exists
        ? current
        : [
            ...current,
            {
              id: surface.messageId,
              role: "assistant" as const,
              content: "",
              surfaces: []
            }
          ];

      return base.map((message) =>
        message.id === surface.messageId ? { ...message, surfaces: [...message.surfaces, surface] } : message
      );
    });
  }

  function appendAssistantError(message: string) {
    setMessages((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "assistant",
        content: `Error: ${message}`,
        surfaces: []
      }
    ]);
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            A2
          </span>
          <div>
            <h1>Agent Studio</h1>
            <p>Claude + data UI</p>
          </div>
        </div>

        <section className="sidebar-section">
          <div className="section-label">Session</div>
          <div className="session-card">
            <span>Thread</span>
            <strong>{threadId === "pending" ? "pending" : threadId.slice(0, 8)}</strong>
          </div>
        </section>

        <section className="sidebar-section">
          <div className="section-label">Memory</div>
          {memoryFiles.length > 0 ? (
            <ul className="memory-list">
              {memoryFiles.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          ) : (
            <div className="empty-state">No saved memories.</div>
          )}
        </section>

        <section className="sidebar-section activity-panel" aria-live="polite">
          <div className="section-label">Activity</div>
          {activities.length > 0 ? (
            <div className="activity-list">
              {activities.map((activity) => (
                <details className="activity-item" key={activity.id}>
                  <summary>
                    <span className="activity-dot" data-status={activity.status} />
                    <span>{activity.name}</span>
                    <small>{activity.status}</small>
                  </summary>
                  {activity.args ? <code>{activity.args}</code> : null}
                  {activity.result ? <p>{activity.result}</p> : null}
                </details>
              ))}
            </div>
          ) : (
            <div className="empty-state">No tool calls in the last run.</div>
          )}
        </section>
      </aside>

      <section className="main">
        <header className="topbar">
          <div className="topbar-title">
            <strong>Data Explorer</strong>
            <span>Search-backed charts and generated UI</span>
          </div>
          <div className="status-pill" data-status={status}>
            {formatStatus(status)}
          </div>
        </header>

        <div className="transcript">
          <div className="messages">
            {transcriptMessages.map((message) => (
              <article key={message.id} className="message" data-role={message.role}>
                <div className="message-header">{message.role === "assistant" ? "Claude" : "You"}</div>
                {message.content.trim() ? (
                  <MessageText
                    className={message.content.startsWith("Error:") ? "message-body error-text" : "message-body"}
                    text={message.content}
                  />
                ) : null}
                {message.surfaces.length > 0 ? (
                  <div className="a2ui-surfaces">
                    {message.surfaces.map((surface) => (
                      <A2UIRenderer
                        key={`${surface.messageId}-${surface.surfaceId}`}
                        surface={surface}
                        onAction={handleA2UIAction}
                      />
                    ))}
                  </div>
                ) : null}
              </article>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        </div>

        <form className="composer" onSubmit={handleSubmit}>
          <div className="composer-inner">
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask for a chart, trend, comparison, or data-backed visualization..."
              disabled={status === "running"}
            />
            {status === "running" ? (
              <button className="secondary-button" type="button" onClick={stopRun}>
                Stop
              </button>
            ) : (
              <button className="primary-button" type="submit" disabled={!input.trim()}>
                Send
              </button>
            )}
          </div>

          <div className="suggestions">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => void sendMessage(suggestion)}
                disabled={status === "running"}
              >
                {suggestion}
              </button>
            ))}
          </div>
        </form>
      </section>
    </main>
  );
}

function MessageText({ className, text }: { className: string; text: string }) {
  const blocks = parseMessageBlocks(text);

  return (
    <div className={`${className} markdown-content`}>
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          return <MarkdownHeading block={block} key={`heading-${index}`} />;
        }

        if (block.type === "code") {
          return (
            <pre className="markdown-code" key={`code-${index}`}>
              <code>{block.code}</code>
            </pre>
          );
        }

        if (block.type === "unorderedList") {
          return (
            <ul className="markdown-list" key={`ul-${index}`}>
              {block.items.map((item, itemIndex) => (
                <li key={`item-${itemIndex}`}>{renderInlineMarkdown(item)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === "orderedList") {
          return (
            <ol className="markdown-list" key={`ol-${index}`}>
              {block.items.map((item, itemIndex) => (
                <li key={`item-${itemIndex}`}>{renderInlineMarkdown(item)}</li>
              ))}
            </ol>
          );
        }

        if (block.type === "blockquote") {
          return <blockquote key={`quote-${index}`}>{renderInlineMarkdown(block.text)}</blockquote>;
        }

        if (block.type === "table") {
          return <MarkdownTable block={block} key={`table-${index}`} />;
        }

        if (block.type === "thematicBreak") {
          return <hr key={`hr-${index}`} />;
        }

        return <p key={`paragraph-${index}`}>{renderInlineMarkdown(block.text)}</p>;
      })}
    </div>
  );
}

function MarkdownHeading({ block }: { block: Extract<MessageBlock, { type: "heading" }> }) {
  switch (block.level) {
    case 1:
      return <h1>{renderInlineMarkdown(block.text)}</h1>;
    case 2:
      return <h2>{renderInlineMarkdown(block.text)}</h2>;
    case 3:
      return <h3>{renderInlineMarkdown(block.text)}</h3>;
    default:
      return <h4>{renderInlineMarkdown(block.text)}</h4>;
  }
}

function MarkdownTable({ block }: { block: Extract<MessageBlock, { type: "table" }> }) {
  return (
    <div className="markdown-table-wrap">
      <table className="markdown-table">
        <thead>
          <tr>
            {block.header.map((cell, index) => (
              <th data-align={block.alignments[index] ?? "default"} key={`head-${index}`}>
                {renderInlineMarkdown(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={`row-${rowIndex}`}>
              {block.header.map((_, cellIndex) => (
                <td data-align={block.alignments[cellIndex] ?? "default"} key={`cell-${rowIndex}-${cellIndex}`}>
                  {renderInlineMarkdown(row[cellIndex] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function parseMessageBlocks(text: string): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const nextLine = lines[index + 1] ?? "";

    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    const codeFence = line.match(/^\s*```([A-Za-z0-9_-]+)?\s*$/);
    if (codeFence) {
      const code = readFencedCode(lines, index, codeFence[1]);
      blocks.push(code.block);
      index = code.nextIndex;
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4,
        text: heading[2]
      });
      index += 1;
      continue;
    }

    if (isThematicBreak(line)) {
      blocks.push({ type: "thematicBreak" });
      index += 1;
      continue;
    }

    if (isMarkdownTableStart(line, nextLine)) {
      const table = readMarkdownTable(lines, index);
      blocks.push(table.block);
      index = table.nextIndex;
      continue;
    }

    if (isBlockquoteLine(line)) {
      const quote = readBlockquote(lines, index);
      blocks.push(quote.block);
      index = quote.nextIndex;
      continue;
    }

    if (isUnorderedListLine(line)) {
      const list = readList(lines, index, "unorderedList");
      blocks.push(list.block);
      index = list.nextIndex;
      continue;
    }

    if (isOrderedListLine(line)) {
      const list = readList(lines, index, "orderedList");
      blocks.push(list.block);
      index = list.nextIndex;
      continue;
    }

    const paragraph = readParagraph(lines, index);
    blocks.push(paragraph.block);
    index = paragraph.nextIndex;
  }

  return blocks;
}

function readFencedCode(
  lines: string[],
  startIndex: number,
  language?: string
): { block: Extract<MessageBlock, { type: "code" }>; nextIndex: number } {
  const codeLines: string[] = [];
  let index = startIndex + 1;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (/^\s*```\s*$/.test(line)) {
      return {
        block: {
          type: "code",
          language,
          code: codeLines.join("\n")
        },
        nextIndex: index + 1
      };
    }

    codeLines.push(line);
    index += 1;
  }

  return {
    block: {
      type: "code",
      language,
      code: codeLines.join("\n")
    },
    nextIndex: index
  };
}

function readBlockquote(
  lines: string[],
  startIndex: number
): { block: Extract<MessageBlock, { type: "blockquote" }>; nextIndex: number } {
  const quoteLines: string[] = [];
  let index = startIndex;

  while (index < lines.length && isBlockquoteLine(lines[index] ?? "")) {
    quoteLines.push((lines[index] ?? "").replace(/^\s{0,3}>\s?/, ""));
    index += 1;
  }

  return {
    block: {
      type: "blockquote",
      text: quoteLines.join("\n").trim()
    },
    nextIndex: index
  };
}

function readList(
  lines: string[],
  startIndex: number,
  type: "unorderedList" | "orderedList"
): { block: Extract<MessageBlock, { type: "unorderedList" | "orderedList" }>; nextIndex: number } {
  const items: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const match = type === "unorderedList" ? line.match(/^\s*[-*+]\s+(.+)$/) : line.match(/^\s*\d+[.)]\s+(.+)$/);

    if (!match) {
      break;
    }

    items.push(match[1].trim());
    index += 1;
  }

  return {
    block: {
      type,
      items
    },
    nextIndex: index
  };
}

function readParagraph(
  lines: string[],
  startIndex: number
): { block: Extract<MessageBlock, { type: "paragraph" }>; nextIndex: number } {
  const paragraphLines: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const nextLine = lines[index + 1] ?? "";

    if (line.trim().length === 0 || startsMarkdownBlock(line, nextLine)) {
      break;
    }

    paragraphLines.push(line);
    index += 1;
  }

  return {
    block: {
      type: "paragraph",
      text: paragraphLines.join("\n").trim()
    },
    nextIndex: index
  };
}

function readMarkdownTable(lines: string[], startIndex: number): { block: Extract<MessageBlock, { type: "table" }>; nextIndex: number } {
  const header = splitMarkdownTableRow(lines[startIndex] ?? "");
  const alignments = splitMarkdownTableRow(lines[startIndex + 1] ?? "").map(tableAlignmentFor);
  const rows: string[][] = [];
  let index = startIndex + 2;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (!looksLikeTableRow(line)) {
      break;
    }

    const cells = splitMarkdownTableRow(line);
    if (cells.length === 0) {
      break;
    }

    rows.push(cells);
    index += 1;
  }

  return {
    block: {
      type: "table",
      header,
      rows,
      alignments
    },
    nextIndex: index
  };
}

function startsMarkdownBlock(line: string, nextLine: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^\s{0,3}#{1,4}\s+/.test(line) ||
    isThematicBreak(line) ||
    isMarkdownTableStart(line, nextLine) ||
    isBlockquoteLine(line) ||
    isUnorderedListLine(line) ||
    isOrderedListLine(line)
  );
}

function isThematicBreak(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isBlockquoteLine(line: string): boolean {
  return /^\s{0,3}>\s?/.test(line);
}

function isUnorderedListLine(line: string): boolean {
  return /^\s*[-*+]\s+/.test(line);
}

function isOrderedListLine(line: string): boolean {
  return /^\s*\d+[.)]\s+/.test(line);
}

function isMarkdownTableStart(line: string, nextLine: string): boolean {
  if (!looksLikeTableRow(line) || !looksLikeTableRow(nextLine)) {
    return false;
  }

  const header = splitMarkdownTableRow(line);
  const separator = splitMarkdownTableRow(nextLine);

  return header.length > 0 && separator.length >= header.length && separator.every(isTableSeparatorCell);
}

function looksLikeTableRow(line: string): boolean {
  return splitMarkdownTableRow(line).length > 1;
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  const bounded = trimmed.startsWith("|") || trimmed.endsWith("|");
  const content = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let escaped = false;
  let separatorCount = 0;

  for (const char of content) {
    if (escaped) {
      cell += char;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "|") {
      cells.push(cell.trim());
      cell = "";
      separatorCount += 1;
      continue;
    }

    cell += char;
  }

  if (escaped) {
    cell += "\\";
  }

  cells.push(cell.trim());
  return bounded || separatorCount > 0 ? cells : [];
}

function isTableSeparatorCell(cell: string): boolean {
  return /^:?-{3,}:?$/.test(cell.trim());
}

function tableAlignmentFor(cell: string): TableAlignment {
  const trimmed = cell.trim();
  const startsWithColon = trimmed.startsWith(":");
  const endsWithColon = trimmed.endsWith(":");

  if (startsWithColon && endsWithColon) {
    return "center";
  }

  if (endsWithColon) {
    return "right";
  }

  if (startsWithColon) {
    return "left";
  }

  return "default";
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;

  while (index < text.length) {
    const char = text[index];

    if (char === "\\") {
      nodes.push(text[index + 1] ?? "\\");
      index += text[index + 1] ? 2 : 1;
      continue;
    }

    if (char === "`") {
      const endIndex = text.indexOf("`", index + 1);
      if (endIndex > index) {
        nodes.push(
          <code className="markdown-inline-code" key={`code-${index}`}>
            {text.slice(index + 1, endIndex)}
          </code>
        );
        index = endIndex + 1;
        continue;
      }
    }

    if (text.startsWith("**", index)) {
      const endIndex = text.indexOf("**", index + 2);
      if (endIndex > index) {
        nodes.push(<strong key={`strong-${index}`}>{renderInlineMarkdown(text.slice(index + 2, endIndex))}</strong>);
        index = endIndex + 2;
        continue;
      }
    }

    if (char === "*") {
      const endIndex = text.indexOf("*", index + 1);
      if (endIndex > index) {
        nodes.push(<em key={`em-${index}`}>{renderInlineMarkdown(text.slice(index + 1, endIndex))}</em>);
        index = endIndex + 1;
        continue;
      }
    }

    if (char === "[") {
      const labelEndIndex = text.indexOf("]", index + 1);
      const hrefStartIndex = labelEndIndex >= 0 ? labelEndIndex + 1 : -1;
      if (hrefStartIndex >= 0 && text[hrefStartIndex] === "(") {
        const hrefEndIndex = text.indexOf(")", hrefStartIndex + 1);
        if (hrefEndIndex > hrefStartIndex) {
          const label = text.slice(index + 1, labelEndIndex);
          const href = text.slice(hrefStartIndex + 1, hrefEndIndex).trim();
          nodes.push(
            <a href={safeMarkdownHref(href)} key={`link-${index}`} rel="noreferrer" target="_blank">
              {renderInlineMarkdown(label)}
            </a>
          );
          index = hrefEndIndex + 1;
          continue;
        }
      }
    }

    const nextIndex = nextInlineMarkerIndex(text, index + 1);
    if (nextIndex === -1) {
      nodes.push(text.slice(index));
      break;
    }

    nodes.push(text.slice(index, nextIndex));
    index = nextIndex;
  }

  return nodes;
}

function nextInlineMarkerIndex(text: string, startIndex: number): number {
  const markerIndexes = ["\\", "`", "*", "["]
    .map((marker) => text.indexOf(marker, startIndex))
    .filter((markerIndex) => markerIndex >= 0);

  return markerIndexes.length > 0 ? Math.min(...markerIndexes) : -1;
}

function safeMarkdownHref(href: string): string {
  if (/^(https?:|mailto:|\/|#)/i.test(href)) {
    return href;
  }

  return "#";
}

function toRunAgentInput(messages: ChatMessage[], threadId: string): RunAgentInput {
  const aguiMessages: AgUiMessage[] = messages
    .filter((message) => message.id !== "welcome")
    .map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content
    }));

  return {
    threadId,
    runId: crypto.randomUUID(),
    state: {},
    messages: aguiMessages,
    tools: [],
    context: [],
    forwardedProps: {
      client: "nextjs-custom-chat"
    }
  };
}

function activeThreadId(threadId: string, setThreadId: (threadId: string) => void): string {
  if (threadId !== "pending") {
    return threadId;
  }

  const nextThreadId = crypto.randomUUID();
  setThreadId(nextThreadId);
  return nextThreadId;
}

async function readAgUiStream(body: ReadableStream<Uint8Array>, onEvent: (event: AgUiEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("\n");

      if (!data) {
        continue;
      }

      onEvent(JSON.parse(data) as AgUiEvent);
    }
  }
}

function summarizeToolResult(content: string): string {
  if (content.length <= 140) {
    return content;
  }

  return `${content.slice(0, 137)}...`;
}

function formatStatus(status: ChatStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}
