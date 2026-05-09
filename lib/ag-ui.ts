import { EventType } from "@ag-ui/core";
import type { Message } from "@ag-ui/core";

export { EventType };
export type AgUiMessage = Message;

export type RunAgentInput = {
  threadId: string;
  runId: string;
  parentRunId?: string;
  state?: unknown;
  messages: AgUiMessage[];
  tools?: unknown[];
  context?: Array<{ description: string; value: string }>;
  forwardedProps?: Record<string, unknown>;
};

export type AgUiEvent =
  | {
      type: EventType.RUN_STARTED;
      threadId: string;
      runId: string;
      timestamp?: number;
    }
  | {
      type: EventType.RUN_FINISHED;
      threadId: string;
      runId: string;
      result?: unknown;
      timestamp?: number;
    }
  | {
      type: EventType.RUN_ERROR;
      message: string;
      code?: string;
      timestamp?: number;
    }
  | {
      type: EventType.TEXT_MESSAGE_START;
      messageId: string;
      role: "assistant";
      timestamp?: number;
    }
  | {
      type: EventType.TEXT_MESSAGE_CONTENT;
      messageId: string;
      delta: string;
      timestamp?: number;
    }
  | {
      type: EventType.TEXT_MESSAGE_END;
      messageId: string;
      timestamp?: number;
    }
  | {
      type: EventType.TOOL_CALL_START;
      toolCallId: string;
      toolCallName: string;
      parentMessageId?: string;
      timestamp?: number;
    }
  | {
      type: EventType.TOOL_CALL_ARGS;
      toolCallId: string;
      delta: string;
      timestamp?: number;
    }
  | {
      type: EventType.TOOL_CALL_END;
      toolCallId: string;
      timestamp?: number;
    }
  | {
      type: EventType.TOOL_CALL_RESULT;
      messageId: string;
      toolCallId: string;
      content: string;
      role?: "tool";
      timestamp?: number;
    }
  | {
      type: EventType.STATE_SNAPSHOT;
      snapshot: unknown;
      timestamp?: number;
    }
  | {
      type: EventType.CUSTOM;
      name: string;
      value: unknown;
      timestamp?: number;
    };

export function withTimestamp<T extends AgUiEvent>(event: T): T {
  return { ...event, timestamp: Date.now() };
}

export function encodeSseEvent(event: AgUiEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
