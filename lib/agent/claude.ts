import Anthropic from "@anthropic-ai/sdk";

import { EventType, type AgUiEvent, type RunAgentInput, withTimestamp } from "@/lib/ag-ui";
import { A2UI_CATALOG_PROMPT, A2UI_RENDER_TOOL, A2UI_TOOL_NAME } from "@/lib/a2ui/prompt";
import type { A2UIComponentDefinition, A2UIMessage, A2UISurfaceEnvelope } from "@/lib/a2ui/types";
import { executeMemoryCommand, listMemoryFiles } from "@/lib/agent/memory";
import { toClaudeMessages } from "@/lib/agent/messages";

const DEFAULT_MODEL = "claude-sonnet-4-6";
const DEFAULT_WEB_SEARCH_TOOL_VERSION = "web_search_20250305";
const MAX_TOOL_ITERATIONS = 8;

type EmitEvent = (event: AgUiEvent) => void;

type ToolUse = {
  id: string;
  name: string;
  input: unknown;
};

type ContentBlockDraft =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: unknown;
      inputJson: string;
    }
  | {
      type: "server_tool_use";
      id: string;
      name: string;
      inputJson: string;
    }
  | {
      type: "unknown";
      value: unknown;
    };

export async function runClaudeAgent(input: RunAgentInput, emit: EmitEvent): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set. Add it to .env.local before running the agent.");
  }

  const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY
  });

  emit(
    withTimestamp({
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId
    })
  );

  emit(
    withTimestamp({
      type: EventType.STATE_SNAPSHOT,
      snapshot: {
        memoryFiles: await listMemoryFiles(),
        a2ui: {
          transport: "ag-ui-custom-event",
          customEventName: "a2ui.surface"
        }
      }
    })
  );

  const messages: Array<{ role: "user" | "assistant"; content: unknown }> = toClaudeMessages(
    input.messages
  ).map((message) => ({
    role: message.role,
    content: message.content
  }));

  const parentMessageId = crypto.randomUUID();
  let iteration = 0;

  while (iteration < MAX_TOOL_ITERATIONS) {
    iteration += 1;
    const { toolUses, assistantContent } = await streamClaudeTurn({
      client,
      messages,
      emit,
      parentMessageId
    });

    if (toolUses.length === 0) {
      emit(
        withTimestamp({
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
          result: { iterations: iteration }
        })
      );
      return;
    }

    messages.push({
      role: "assistant",
      content: assistantContent
    });

    const toolResults = [];
    for (const toolUse of toolUses) {
      const content = await executeToolUse(toolUse, parentMessageId, emit);
      toolResults.push({
        type: "tool_result",
        tool_use_id: toolUse.id,
        content
      });
    }

    emit(
      withTimestamp({
        type: EventType.STATE_SNAPSHOT,
        snapshot: {
          memoryFiles: await listMemoryFiles()
        }
      })
    );

    messages.push({
      role: "user",
      content: toolResults
    });
  }

  throw new Error(`Stopped after ${MAX_TOOL_ITERATIONS} tool iterations.`);
}

async function streamClaudeTurn({
  client,
  messages,
  emit,
  parentMessageId
}: {
  client: Anthropic;
  messages: Array<{ role: "user" | "assistant"; content: unknown }>;
  emit: EmitEvent;
  parentMessageId: string;
}): Promise<{ toolUses: ToolUse[]; assistantContent: unknown[] }> {
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
  const tools = buildTools();
  const contentBlocks = new Map<number, ContentBlockDraft>();
  const toolUses: ToolUse[] = [];
  let textStarted = false;

  const stream = client.messages.stream({
    model,
    max_tokens: 4096,
    system: buildSystemPrompt(),
    messages: messages as never,
    tools: tools as never
  });

  for await (const event of stream) {
    switch (event.type) {
      case "content_block_start": {
        const block = event.content_block as unknown as Record<string, unknown>;
        const blockType = block.type;

        if (blockType === "text") {
          contentBlocks.set(event.index, { type: "text", text: "" });
          if (!textStarted) {
            textStarted = true;
            emit(
              withTimestamp({
                type: EventType.TEXT_MESSAGE_START,
                messageId: parentMessageId,
                role: "assistant"
              })
            );
          }
        } else if (blockType === "tool_use") {
          const toolCallId = stringValue(block.id) || crypto.randomUUID();
          const toolCallName = stringValue(block.name) || "tool";
          contentBlocks.set(event.index, {
            type: "tool_use",
            id: toolCallId,
            name: toolCallName,
            input: {},
            inputJson: ""
          });
          emit(
            withTimestamp({
              type: EventType.TOOL_CALL_START,
              toolCallId,
              toolCallName,
              parentMessageId
            })
          );
        } else if (blockType === "server_tool_use") {
          const toolCallId = stringValue(block.id) || crypto.randomUUID();
          const toolCallName = stringValue(block.name) || "server_tool";
          contentBlocks.set(event.index, {
            type: "server_tool_use",
            id: toolCallId,
            name: toolCallName,
            inputJson: ""
          });
          emit(
            withTimestamp({
              type: EventType.TOOL_CALL_START,
              toolCallId,
              toolCallName,
              parentMessageId
            })
          );
        } else {
          contentBlocks.set(event.index, { type: "unknown", value: block });
        }
        break;
      }

      case "content_block_delta": {
        const block = contentBlocks.get(event.index);
        const delta = event.delta as unknown as Record<string, unknown>;

        if (block?.type === "text" && delta.type === "text_delta" && typeof delta.text === "string") {
          block.text += delta.text;
          emit(
            withTimestamp({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: parentMessageId,
              delta: delta.text
            })
          );
        }

        if (
          (block?.type === "tool_use" || block?.type === "server_tool_use") &&
          delta.type === "input_json_delta" &&
          typeof delta.partial_json === "string"
        ) {
          block.inputJson += delta.partial_json;
          emit(
            withTimestamp({
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: block.id,
              delta: delta.partial_json
            })
          );
        }
        break;
      }

      case "content_block_stop": {
        const block = contentBlocks.get(event.index);

        if (block?.type === "tool_use") {
          block.input = parseJsonObject(block.inputJson);
          toolUses.push({
            id: block.id,
            name: block.name,
            input: block.input
          });
          emit(
            withTimestamp({
              type: EventType.TOOL_CALL_END,
              toolCallId: block.id
            })
          );
        }

        if (block?.type === "server_tool_use") {
          emit(
            withTimestamp({
              type: EventType.TOOL_CALL_END,
              toolCallId: block.id
            })
          );
        }
        break;
      }

      default:
        break;
    }
  }

  if (textStarted) {
    emit(
      withTimestamp({
        type: EventType.TEXT_MESSAGE_END,
        messageId: parentMessageId
      })
    );
  }

  return {
    toolUses,
    assistantContent: toAssistantContent(contentBlocks)
  };
}

async function executeToolUse(toolUse: ToolUse, parentMessageId: string, emit: EmitEvent): Promise<string> {
  if (toolUse.name === "memory") {
    const content = await executeMemoryCommand(toolUse.input);
    emitToolResult(toolUse.id, parentMessageId, content, emit);
    return content;
  }

  if (toolUse.name === A2UI_TOOL_NAME) {
    const envelope = toA2UISurfaceEnvelope(toolUse.input, parentMessageId);
    emit(
      withTimestamp({
        type: EventType.CUSTOM,
        name: "a2ui.surface",
        value: envelope
      })
    );

    const content = `Rendered A2UI surface ${envelope.surfaceId}.`;
    emitToolResult(toolUse.id, parentMessageId, content, emit);
    return content;
  }

  const content = `Error: Unknown tool ${toolUse.name}`;
  emitToolResult(toolUse.id, parentMessageId, content, emit);
  return content;
}

function emitToolResult(toolCallId: string, messageId: string, content: string, emit: EmitEvent) {
  emit(
    withTimestamp({
      type: EventType.TOOL_CALL_RESULT,
      messageId,
      toolCallId,
      role: "tool",
      content
    })
  );
}

function toAssistantContent(contentBlocks: Map<number, ContentBlockDraft>): unknown[] {
  const output: unknown[] = [];

  for (const [, block] of [...contentBlocks.entries()].sort(([a], [b]) => a - b)) {
    if (block.type === "text") {
      output.push({
        type: "text",
        text: block.text
      });
    }

    if (block.type === "tool_use") {
      output.push({
        type: "tool_use",
        id: block.id,
        name: block.name,
        input: block.input
      });
    }
  }

  return output;
}

function buildTools() {
  const webSearchToolVersion = process.env.CLAUDE_WEB_SEARCH_TOOL_VERSION || DEFAULT_WEB_SEARCH_TOOL_VERSION;

  return [
    {
      type: webSearchToolVersion,
      name: "web_search",
      max_uses: 5
    },
    {
      type: "memory_20250818",
      name: "memory"
    },
    A2UI_RENDER_TOOL
  ];
}

function buildSystemPrompt(): string {
  return `
You are a concise, capable AI chatbot running inside a Next.js app.

Capabilities:
- Use the native Claude web_search tool for current or externally verifiable information.
- Use the memory tool to remember stable, useful user preferences and facts across conversations. Do not store secrets, credentials, sensitive identifiers, or transient chat details.
- Use the ${A2UI_TOOL_NAME} tool when a declarative UI would make the answer easier to act on.

Memory policy:
- Read memory when prior preferences may matter.
- Save memory only when the user explicitly asks you to remember something or states a stable preference that is likely to help later.
- Keep memory files short and organized.

${A2UI_CATALOG_PROMPT}
`.trim();
}

function toA2UISurfaceEnvelope(input: unknown, fallbackMessageId: string): A2UISurfaceEnvelope {
  const value = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const surfaceId = typeof value.surfaceId === "string" ? value.surfaceId : `surface-${crypto.randomUUID()}`;
  const summary = typeof value.summary === "string" ? value.summary : undefined;
  const messages = Array.isArray(value.messages) ? normalizeA2UIMessages(value.messages, surfaceId) : [];

  return {
    surfaceId,
    messageId: fallbackMessageId,
    summary,
    messages
  };
}

function normalizeA2UIMessages(messages: unknown[], fallbackSurfaceId: string): A2UIMessage[] {
  return ensureRenderableRoots(messages.flatMap((message) => normalizeA2UIMessage(message, fallbackSurfaceId)));
}

function normalizeA2UIMessage(message: unknown, fallbackSurfaceId: string): A2UIMessage[] {
  if (!message || typeof message !== "object") {
    return [];
  }

  const record = message as Record<string, unknown>;

  if ("surfaceUpdate" in record) {
    return normalizeSurfaceUpdateMessage(record.surfaceUpdate, fallbackSurfaceId);
  }

  if ("dataModelUpdate" in record) {
    return normalizeDataModelUpdateMessage(record.dataModelUpdate, fallbackSurfaceId);
  }

  if ("beginRendering" in record) {
    return normalizeBeginRenderingMessage(record.beginRendering, fallbackSurfaceId);
  }

  if ("deleteSurface" in record) {
    const deleteSurface = objectValue(record.deleteSurface);
    return [
      {
        deleteSurface: {
          surfaceId: stringValue(deleteSurface.surfaceId) || fallbackSurfaceId
        }
      }
    ];
  }

  if (record.type === "surfaceUpdate") {
    return normalizeSurfaceUpdateMessage(record, fallbackSurfaceId);
  }

  if (record.type === "beginRendering") {
    return normalizeBeginRenderingMessage(record, fallbackSurfaceId);
  }

  if (record.type === "dataModelUpdate") {
    return normalizeDataModelUpdateMessage(record, fallbackSurfaceId);
  }

  return [];
}

function normalizeSurfaceUpdateMessage(message: unknown, fallbackSurfaceId: string): A2UIMessage[] {
  const record = objectValue(message);
  const surface = objectValue(record.surface);
  const recordRootComponent = objectValue(record.rootComponent);
  const surfaceRootComponent = objectValue(surface.rootComponent);
  const surfaceId = stringValue(record.surfaceId) || stringValue(surface.id) || fallbackSurfaceId;
  const layout = firstObjectValue(
    record.layout,
    surface.layout,
    record.rootComponent,
    surface.rootComponent,
    record.root,
    surface.root
  );
  const preferredRootId =
    stringValue(record.rootId) ||
    stringValue(record.rootComponentId) ||
    stringValue(recordRootComponent.id) ||
    stringValue(surface.rootId) ||
    stringValue(surface.rootComponentId) ||
    stringValue(surfaceRootComponent.id);
  const components = normalizeComponentList(
    record.components ?? surface.components ?? recordRootComponent.components ?? surfaceRootComponent.components
  );
  const layoutRoot = normalizeLayoutRoot(layout, components, preferredRootId);
  if (layoutRoot) {
    components.push(layoutRoot);
  }

  const normalized: A2UIMessage[] = [
    {
      surfaceUpdate: {
        surfaceId,
        components
      }
    }
  ];
  const root =
    stringValue(record.root) ||
    stringValue(record.rootId) ||
    stringValue(record.rootComponentId) ||
    stringValue(recordRootComponent.id) ||
    stringValue(surface.root) ||
    stringValue(surface.rootId) ||
    stringValue(surface.rootComponentId) ||
    stringValue(surfaceRootComponent.id) ||
    stringValue(layout.root) ||
    stringValue(layout.rootId) ||
    stringValue(layout.rootComponentId) ||
    layoutRoot?.id;
  if (root) {
    normalized.push({
      beginRendering: {
        surfaceId,
        root,
        catalogId: stringValue(record.catalogId) || stringValue(objectValue(record.catalog).catalogId)
      }
    });
  }

  return normalized;
}

function normalizeBeginRenderingMessage(message: unknown, fallbackSurfaceId: string): A2UIMessage[] {
  const record = objectValue(message);
  const rootComponent = objectValue(record.rootComponent);
  const surfaceId = stringValue(record.surfaceId) || fallbackSurfaceId;
  const components = normalizeComponentList(record.components ?? rootComponent.components);
  const requestedRoot =
    stringValue(message) ||
    stringValue(record.root) ||
    stringValue(record.rootId) ||
    stringValue(record.rootComponentId) ||
    stringValue(rootComponent.id);
  const layoutRoot = normalizeLayoutRoot(rootComponent, components, requestedRoot);
  if (layoutRoot) {
    components.push(layoutRoot);
  }

  const root = requestedRoot || layoutRoot?.id;
  if (!root) {
    return components.length > 0
      ? [
          {
            surfaceUpdate: {
              surfaceId,
              components
            }
          }
        ]
      : [];
  }

  const normalized: A2UIMessage[] = [];
  if (components.length > 0) {
    normalized.push({
      surfaceUpdate: {
        surfaceId,
        components
      }
    });
  }

  normalized.push({
    beginRendering: {
      surfaceId,
      root,
      catalogId: stringValue(record.catalogId) || stringValue(objectValue(record.catalog).catalogId)
    }
  });

  return normalized;
}

function normalizeDataModelUpdateMessage(message: unknown, fallbackSurfaceId: string): A2UIMessage[] {
  const record = objectValue(message);
  return [
    {
      dataModelUpdate: {
        surfaceId: stringValue(record.surfaceId) || fallbackSurfaceId,
        path: stringValue(record.path),
        contents: record.contents ?? []
      }
    }
  ];
}

function normalizeComponentList(components: unknown): A2UIComponentDefinition[] {
  if (Array.isArray(components)) {
    return components.flatMap((component) => normalizeComponentEntry(component));
  }

  if (components && typeof components === "object") {
    return Object.entries(components as Record<string, unknown>).flatMap(([id, component]) =>
      normalizeComponentEntry({ id, ...objectValue(component) })
    );
  }

  return [];
}

function normalizeComponentEntry(value: unknown): A2UIComponentDefinition[] {
  if (!value || typeof value !== "object") {
    return [];
  }

  const record = value as Record<string, unknown>;
  const id = stringValue(record.id);
  if (!id) {
    return [];
  }

  if (record.component && typeof record.component === "object") {
    const component = objectValue(record.component);
    const wrappedType =
      stringValue(component.type) || stringValue(component.componentType) || stringValue(component.kind);
    if (wrappedType) {
      const {
        type: _type,
        componentType: _componentType,
        kind: _kind,
        props: rawProps,
        ...inlineProps
      } = component;
      const nestedProps = objectValue(rawProps);
      const props = Object.keys(nestedProps).length > 0 ? nestedProps : inlineProps;
      return [
        {
          id,
          component: {
            [wrappedType]: props
          }
        }
      ];
    }

    return [
      {
        id,
        component: component as Record<string, Record<string, unknown>>
      }
    ];
  }

  const type = stringValue(record.type) || stringValue(record.componentType) || stringValue(record.kind);
  if (!type) {
    return [];
  }

  const { id: _id, type: _type, componentType: _componentType, kind: _kind, props: rawProps, ...inlineProps } = record;
  const nestedProps = objectValue(rawProps);
  const props = Object.keys(nestedProps).length > 0 ? nestedProps : inlineProps;
  return [
    {
      id,
      component: {
        [type]: props
      }
    }
  ];
}

function normalizeLayoutRoot(
  layout: Record<string, unknown>,
  components: A2UIComponentDefinition[],
  preferredRootId?: string
): A2UIComponentDefinition | null {
  const type = stringValue(layout.type) || stringValue(layout.componentType) || stringValue(layout.kind);
  if (!type || !layout.children) {
    return null;
  }

  const preferredId = stringValue(layout.id) || preferredRootId || "root";
  const id = components.some((component) => component.id === preferredId) ? "layout-root" : preferredId;
  const { id: _id, type: _type, componentType: _componentType, kind: _kind, ...props } = layout;

  return {
    id,
    component: {
      [type]: props
    }
  };
}

function ensureRenderableRoots(messages: A2UIMessage[]): A2UIMessage[] {
  const componentsBySurfaceId = new Map<string, A2UIComponentDefinition[]>();
  const componentIdsBySurfaceId = new Map<string, Set<string>>();
  const syntheticUpdates: A2UIMessage[] = [];

  for (const message of messages) {
    if (!("surfaceUpdate" in message)) {
      continue;
    }

    const surfaceId = message.surfaceUpdate.surfaceId;
    const components = componentsBySurfaceId.get(surfaceId) ?? [];
    const ids = componentIdsBySurfaceId.get(surfaceId) ?? new Set<string>();

    for (const component of message.surfaceUpdate.components) {
      components.push(component);
      ids.add(component.id);
    }

    componentsBySurfaceId.set(surfaceId, components);
    componentIdsBySurfaceId.set(surfaceId, ids);
  }

  for (const message of messages) {
    if (!("beginRendering" in message)) {
      continue;
    }

    const { surfaceId, root } = message.beginRendering;
    const components = componentsBySurfaceId.get(surfaceId) ?? [];
    const ids = componentIdsBySurfaceId.get(surfaceId) ?? new Set<string>();
    if (!root || ids.has(root) || components.length === 0) {
      continue;
    }

    syntheticUpdates.push({
      surfaceUpdate: {
        surfaceId,
        components: [
          {
            id: root,
            component: {
              Column: {
                children: {
                  explicitList: topLevelComponentIds(components)
                }
              }
            }
          }
        ]
      }
    });
  }

  return [...messages, ...syntheticUpdates];
}

function topLevelComponentIds(components: A2UIComponentDefinition[]): string[] {
  const referenced = new Set<string>();

  for (const component of components) {
    const props = Object.values(component.component)[0] ?? {};
    for (const child of childrenForProps(props)) {
      referenced.add(child);
    }
  }

  const topLevelIds = components.map((component) => component.id).filter((componentId) => !referenced.has(componentId));
  return topLevelIds.length > 0 ? topLevelIds : components.map((component) => component.id);
}

function childrenForProps(props: Record<string, unknown>): string[] {
  const children = props.children;
  if (Array.isArray(children)) {
    return children.filter((child): child is string => typeof child === "string");
  }

  if (!children || typeof children !== "object") {
    return [];
  }

  const record = children as Record<string, unknown>;
  const childList = record.explicitList ?? record.literalArray ?? record.ids ?? record.value;
  return Array.isArray(childList) ? childList.filter((child): child is string => typeof child === "string") : [];
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function firstObjectValue(...values: unknown[]): Record<string, unknown> {
  for (const value of values) {
    const record = objectValue(value);
    if (Object.keys(record).length > 0) {
      return record;
    }
  }

  return {};
}

function parseJsonObject(value: string): unknown {
  if (!value.trim()) {
    return {};
  }

  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
