import { encodeSseEvent, EventType, type AgUiEvent, type RunAgentInput, withTimestamp } from "@/lib/ag-ui";
import { runClaudeAgent } from "@/lib/agent/claude";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const input = (await request.json()) as RunAgentInput;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AgUiEvent) => {
        controller.enqueue(encoder.encode(encodeSseEvent(event)));
      };

      try {
        await runClaudeAgent(normalizeInput(input), emit);
      } catch (error) {
        emit(
          withTimestamp({
            type: EventType.RUN_ERROR,
            message: error instanceof Error ? error.message : "Unknown agent error",
            code: "agent_error"
          })
        );
      } finally {
        controller.close();
      }
    }
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    }
  });
}

function normalizeInput(input: Partial<RunAgentInput>): RunAgentInput {
  return {
    threadId: input.threadId || crypto.randomUUID(),
    runId: input.runId || crypto.randomUUID(),
    parentRunId: input.parentRunId,
    state: input.state ?? {},
    messages: input.messages ?? [],
    tools: input.tools ?? [],
    context: input.context ?? [],
    forwardedProps: input.forwardedProps ?? {}
  };
}
