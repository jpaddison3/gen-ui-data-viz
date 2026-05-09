# Claude AG-UI A2UI Chatbot Scaffold

Basic Next.js + TypeScript chatbot scaffold for a Claude agent that can:

- stream assistant output as AG-UI events over SSE from `POST /api/agent`
- use Anthropic native web search
- save and read user memories through Claude's memory tool
- render declarative A2UI surfaces inside assistant messages

## Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Set `ANTHROPIC_API_KEY` in `.env.local`, then open `http://localhost:3000`.

## Architecture

- `app/api/agent/route.ts` exposes an AG-UI-style HTTP endpoint.
- `lib/agent/claude.ts` adapts Claude streaming events into AG-UI lifecycle, text, tool, state, and custom events.
- `lib/agent/memory.ts` implements the local side of Anthropic's memory tool under `data/memories`.
- `components/chat-app.tsx` consumes the SSE stream and renders chat state.
- `components/a2ui-renderer.tsx` renders a small A2UI catalog: `Text`, `Column`, `Row`, `Card`, `Button`, `Badge`, `Metric`, `LineChart`, `LogLineChart`, `AreaChart`, `ScatterPlot`, `LogScatterPlot`, and `BarChart`.

## Notes

- Web search defaults to `web_search_20250305` because it works without adding code execution. You can opt into a newer Anthropic web search tool version with `CLAUDE_WEB_SEARCH_TOOL_VERSION`.
- The A2UI transport is an AG-UI `CUSTOM` event named `a2ui.surface`.
- Charts support hover/focus readouts, keyboard-accessible marks, and linear/log toggles for positive line and scatter data.
- Memories are intentionally local and path-restricted to `/memories` in the tool API, backed by `data/memories` on disk.
- This is a scaffold, not a production auth/multi-tenant memory implementation.
