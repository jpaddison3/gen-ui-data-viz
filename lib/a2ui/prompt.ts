import { A2UI_STANDARD_CATALOG_ID } from "./types";

export const A2UI_TOOL_NAME = "render_a2ui";

export const A2UI_RENDER_TOOL = {
  name: A2UI_TOOL_NAME,
  description:
    "Render a declarative A2UI v0.8 surface inside the assistant message. Use this for charts, data comparisons, compact dashboards, plans, or structured summaries.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      surfaceId: {
        type: "string",
        description: "A stable id for this UI surface. Use kebab-case."
      },
      summary: {
        type: "string",
        description: "Short human-readable label for the rendered UI."
      },
      messages: {
        type: "array",
        description:
          "A2UI v0.8 JSON messages. Include surfaceUpdate messages and a beginRendering message.",
        items: {
          type: "object",
          additionalProperties: true
        }
      }
    },
    required: ["surfaceId", "messages"]
  }
} as const;

export const A2UI_CATALOG_PROMPT = `
A2UI rendering:
- When a UI would help, call the ${A2UI_TOOL_NAME} tool. Do not print A2UI JSON to the user.
- Use A2UI v0.8 style messages: surfaceUpdate, optional dataModelUpdate, then beginRendering.
- Use catalogId "${A2UI_STANDARD_CATALOG_ID}" when you begin rendering.
- The component list is flat. Containers reference children by id with { "explicitList": ["child-id"] }.
- Supported components:
  - Text: { "text": { "literalString": "..." }, "variant"?: "title" | "muted" | "body" }
  - Column: { "children": { "explicitList": ["..."] } }
  - Row: { "children": { "explicitList": ["..."] } }
  - Card: { "children": { "explicitList": ["..."] } }
  - Button: { "label": { "literalString": "..." }, "action": { "name": "...", "payload"?: {} } }
  - Badge: { "label": { "literalString": "..." }, "tone"?: "neutral" | "success" | "warning" | "danger" }
  - Metric: { "label": { "literalString": "..." }, "value": { "literalString": "..." } }
  - LineChart: { "title"?: { "literalString": "..." }, "xLabel"?: { "literalString": "..." }, "yLabel"?: { "literalString": "..." }, "unit"?: { "literalString": "..." }, "yScale"?: "linear" | "log", "allowScaleToggle"?: true, "data": { "literalArray": [{ "label": "2020", "value": 42 }] } }
  - LogLineChart: same as LineChart, but starts with a log y-axis. Use only for positive values.
  - AreaChart: same as LineChart, with an area fill under the trend line.
  - ScatterPlot: { "title"?: { "literalString": "..." }, "xLabel"?: { "literalString": "..." }, "yLabel"?: { "literalString": "..." }, "xUnit"?: { "literalString": "..." }, "yUnit"?: { "literalString": "..." }, "xScale"?: "linear" | "log", "yScale"?: "linear" | "log", "allowScaleToggle"?: true, "allowXScaleToggle"?: true, "data": { "literalArray": [{ "label": "Solar", "x": 10, "y": 42, "size"?: 6 }] } }
  - LogScatterPlot: same as ScatterPlot, but starts with a log y-axis. Use only for positive y values.
  - BarChart: { "title"?: { "literalString": "..." }, "unit"?: { "literalString": "..." }, "data": { "literalArray": [{ "label": "Solar", "value": 42 }] } }
- All charts are interactive in the client: users can hover or focus marks for readouts, and positive-valued line/scatter charts can expose a linear/log scale toggle.
- Use LineChart for normal trends over time, such as "price of solar power over time". If values span orders of magnitude, use LogLineChart or "yScale": "log".
- Use AreaChart for cumulative growth, capacity, adoption, or any trend where magnitude over time matters.
- Use ScatterPlot for relationships between two numeric variables. Use LogScatterPlot when the y-values span orders of magnitude.
- Use BarChart for category comparisons.
- If the user asks for current or historical real-world data, use web_search first and cite sources in text.
- Keep surfaces small: 3-10 components is usually enough.
- Use Button actions only for meaningful next steps. The client will send the action back as a user message.
`.trim();
