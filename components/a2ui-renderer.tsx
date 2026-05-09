"use client";

import { useState, type CSSProperties, type ReactNode } from "react";

import type {
  A2UIAction,
  A2UIComponentDefinition,
  A2UIMessage,
  A2UISurfaceEnvelope,
  BoundValue
} from "@/lib/a2ui/types";

type A2UIRendererProps = {
  surface: A2UISurfaceEnvelope;
  onAction: (action: A2UIAction) => void;
};

type SurfaceState = {
  components: Map<string, A2UIComponentDefinition>;
  data: Record<string, unknown>;
  root?: string;
  ready: boolean;
};

type ChartDatum = {
  label: string;
  value: number;
};

type XYDatum = {
  label: string;
  x: number;
  y: number;
  size?: number;
};

type ChartScale = "linear" | "log";

const CHART_WIDTH = 520;
const CHART_HEIGHT = 300;
const CHART_PLOT = {
  left: 68,
  top: 24,
  width: 424,
  height: 210
} as const;

export function A2UIRenderer({ surface, onAction }: A2UIRendererProps) {
  const state = reduceSurface(surface.messages, surface.surfaceId);

  if (!state.ready || !state.root) {
    return (
      <div className="a2ui-surface">
        {surface.summary ? <div className="a2ui-summary">{surface.summary}</div> : null}
        <div className="empty-state">Waiting for A2UI render root.</div>
      </div>
    );
  }

  return (
    <div className="a2ui-surface">
      {surface.summary ? <div className="a2ui-summary">{surface.summary}</div> : null}
      <div className="a2ui-render-root">{renderComponent(state.root, state, onAction)}</div>
    </div>
  );
}

function reduceSurface(messages: A2UIMessage[], fallbackSurfaceId: string): SurfaceState {
  const state: SurfaceState = {
    components: new Map(),
    data: {},
    ready: false
  };

  for (const message of messages) {
    const record = objectRecord(message);

    if ("surfaceUpdate" in record) {
      const update = objectRecord(record.surfaceUpdate);
      const surface = objectRecord(update.surface);
      if (stringProp(update.surfaceId, stringProp(surface.id, fallbackSurfaceId)) !== fallbackSurfaceId) {
        continue;
      }

      const updateRootComponent = objectRecord(update.rootComponent);
      const surfaceRootComponent = objectRecord(surface.rootComponent);

      for (const component of componentDefinitionsFor(update.components ?? surface.components ?? updateRootComponent.components ?? surfaceRootComponent.components)) {
        if (component.id && component.component) {
          state.components.set(component.id, component);
        }
      }

      const preferredRootId = rootIdFor(update) || rootIdFor(surface);
      const layout = firstObjectRecord(update.layout, surface.layout, update.rootComponent, surface.rootComponent, update.root, surface.root);
      const layoutRoot = layoutRootDefinitionFor(layout, [...state.components.values()], preferredRootId);
      if (layoutRoot) {
        state.components.set(layoutRoot.id, layoutRoot);
      }

      const root =
        stringProp(update.root, "") ||
        rootIdFor(update) ||
        stringProp(surface.root, "") ||
        rootIdFor(surface) ||
        rootIdFor(layout) ||
        layoutRoot?.id;
      if (root) {
        state.root = root;
      }
    }

    if ("dataModelUpdate" in record) {
      const update = objectRecord(record.dataModelUpdate);
      if (stringProp(update.surfaceId, fallbackSurfaceId) !== fallbackSurfaceId) {
        continue;
      }

      applyDataModelUpdate(state.data, stringProp(update.path, ""), update.contents);
    }

    if ("beginRendering" in record) {
      const begin = objectRecord(record.beginRendering);
      if (stringProp(begin.surfaceId, fallbackSurfaceId) !== fallbackSurfaceId) {
        continue;
      }

      const rootComponent = objectRecord(begin.rootComponent);
      for (const component of componentDefinitionsFor(begin.components ?? rootComponent.components)) {
        if (component.id && component.component) {
          state.components.set(component.id, component);
        }
      }

      const layoutRoot = layoutRootDefinitionFor(rootComponent, [...state.components.values()], rootIdFor(begin));
      if (layoutRoot) {
        state.components.set(layoutRoot.id, layoutRoot);
      }

      const root = stringProp(record.beginRendering, "") || rootIdFor(begin);
      if (root) {
        state.root = root;
      } else if (layoutRoot) {
        state.root = layoutRoot.id;
      }
    }
  }

  if (state.root && !state.components.has(state.root) && state.components.size > 0) {
    state.components.set(state.root, {
      id: state.root,
      component: {
        Column: {
          children: {
            explicitList: topLevelComponentIds(state.components)
          }
        }
      }
    });
  }

  if (!state.root && state.components.size > 0) {
    state.root =
      [...state.components.keys()].find((componentId) => componentId.toLowerCase().includes("root")) ??
      [...state.components.keys()][0];
  }

  state.ready = Boolean(state.root);

  return state;
}

function componentDefinitionsFor(components: unknown): A2UIComponentDefinition[] {
  if (Array.isArray(components)) {
    return components.flatMap((component) => componentDefinitionFor(component));
  }

  if (components && typeof components === "object") {
    return Object.entries(components as Record<string, unknown>).flatMap(([id, component]) =>
      componentDefinitionFor({ id, ...objectRecord(component) })
    );
  }

  return [];
}

function componentDefinitionFor(value: unknown): A2UIComponentDefinition[] {
  const record = objectRecord(value);
  const id = stringProp(record.id, "");
  if (!id) {
    return [];
  }

  if (record.component && typeof record.component === "object") {
    const component = objectRecord(record.component);
    const wrappedType =
      stringProp(component.type, "") || stringProp(component.componentType, "") || stringProp(component.kind, "");
    if (wrappedType) {
      const {
        type: _type,
        componentType: _componentType,
        kind: _kind,
        props: rawProps,
        ...inlineProps
      } = component;
      const nestedProps = objectRecord(rawProps);
      return [
        {
          id,
          component: {
            [wrappedType]: Object.keys(nestedProps).length > 0 ? nestedProps : inlineProps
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

  const type = stringProp(record.type, "") || stringProp(record.componentType, "") || stringProp(record.kind, "");
  if (!type) {
    return [];
  }

  const { id: _id, type: _type, componentType: _componentType, kind: _kind, props: rawProps, ...inlineProps } = record;
  const nestedProps = objectRecord(rawProps);
  return [
    {
      id,
      component: {
        [type]: Object.keys(nestedProps).length > 0 ? nestedProps : inlineProps
      }
    }
  ];
}

function rootIdFor(value: Record<string, unknown>): string {
  const rootComponent = objectRecord(value.rootComponent);
  return (
    stringProp(value.root, "") ||
    stringProp(value.rootId, "") ||
    stringProp(value.rootComponentId, "") ||
    stringProp(rootComponent.id, "")
  );
}

function layoutRootDefinitionFor(
  layout: Record<string, unknown>,
  components: A2UIComponentDefinition[],
  preferredRootId?: string
): A2UIComponentDefinition | null {
  const type = stringProp(layout.type, "") || stringProp(layout.componentType, "") || stringProp(layout.kind, "");
  if (!type || !layout.children) {
    return null;
  }

  const preferredId = stringProp(layout.id, "") || preferredRootId || "root";
  const id = components.some((component) => component.id === preferredId) ? "layout-root" : preferredId;
  const { id: _id, type: _type, componentType: _componentType, kind: _kind, ...props } = layout;

  return {
    id,
    component: {
      [type]: props
    }
  };
}

function renderComponent(id: string, state: SurfaceState, onAction: (action: A2UIAction) => void): ReactNode {
  const definition = state.components.get(id);
  if (!definition) {
    return (
      <div key={id} className="empty-state">
        Missing component: {id}
      </div>
    );
  }

  const [type, props] = unwrapComponent(definition);

  switch (type) {
    case "Text": {
      const variant = stringProp(props.variant, "body");
      const className = ["a2ui-text", variant === "title" ? "a2ui-title" : "", variant === "muted" ? "a2ui-muted" : ""]
        .filter(Boolean)
        .join(" ");
      return (
        <p key={id} className={className}>
          {String(resolveBoundValue(props.text as BoundValue, state.data) ?? "")}
        </p>
      );
    }

    case "Column":
      return (
        <div key={id} className="a2ui-column">
          {childrenFor(props).map((childId) => renderComponent(childId, state, onAction))}
        </div>
      );

    case "Row":
      return (
        <div key={id} className="a2ui-row">
          {childrenFor(props).map((childId) => renderComponent(childId, state, onAction))}
        </div>
      );

    case "Card":
      return (
        <div key={id} className="a2ui-card">
          {childrenFor(props).map((childId) => renderComponent(childId, state, onAction))}
        </div>
      );

    case "Button": {
      const label = String(resolveBoundValue(props.label as BoundValue, state.data) ?? "Continue");
      const action = actionFor(props.action);
      return (
        <button key={id} className="a2ui-button" type="button" onClick={() => onAction(action)}>
          {label}
        </button>
      );
    }

    case "Badge": {
      const tone = stringProp(props.tone, "neutral");
      return (
        <span key={id} className="a2ui-badge" data-tone={tone}>
          {String(resolveBoundValue(props.label as BoundValue, state.data) ?? "")}
        </span>
      );
    }

    case "Metric":
      return (
        <div key={id} className="a2ui-metric">
          <div className="a2ui-metric-label">{String(resolveBoundValue(props.label as BoundValue, state.data) ?? "")}</div>
          <div className="a2ui-metric-value">{String(resolveBoundValue(props.value as BoundValue, state.data) ?? "")}</div>
        </div>
      );

    case "LineChart":
      return <LineChart key={id} props={props} data={state.data} />;

    case "LogLineChart":
      return <LineChart key={id} props={props} data={state.data} defaultScale="log" />;

    case "AreaChart":
      return <LineChart key={id} props={props} data={state.data} variant="area" />;

    case "BarChart":
      return <BarChart key={id} props={props} data={state.data} />;

    case "ScatterPlot":
    case "LogScatterPlot":
      return <ScatterPlot key={id} props={props} data={state.data} defaultYScale={type === "LogScatterPlot" ? "log" : "linear"} />;

    default:
      return (
        <div key={id} className="empty-state">
          Unsupported A2UI component: {type}
        </div>
      );
  }
}

function LineChart({
  props,
  data,
  defaultScale = "linear",
  variant = "line"
}: {
  props: Record<string, unknown>;
  data: Record<string, unknown>;
  defaultScale?: ChartScale;
  variant?: "line" | "area";
}) {
  const chartData = chartDataFor(props, data);
  const title = textValue(props.title, data);
  const xLabel = textValue(props.xLabel, data);
  const yLabel = textValue(props.yLabel, data);
  const unit = textValue(props.unit, data);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [scale, setScale] = useState<ChartScale>(chartScaleFor(props.yScale ?? props.scale, data, defaultScale));
  const canLog = canUseLogScale(chartData.map((datum) => datum.value));
  const activeScale = scale === "log" && canLog ? "log" : "linear";

  if (chartData.length < 2) {
    return <div className="empty-state">LineChart needs at least two data points.</div>;
  }

  const geometry = chartGeometry(chartData, activeScale);
  const points = chartData
    .map((datum, index) => `${geometry.xFor(index)},${geometry.yFor(datum.value)}`)
    .join(" ");
  const firstX = geometry.xFor(0);
  const lastX = geometry.xFor(chartData.length - 1);
  const baselineY = geometry.yFor(geometry.min);
  const areaPath = `M ${firstX},${baselineY} L ${points} L ${lastX},${baselineY} Z`;
  const activeDatum = activeIndex === null ? null : chartData[activeIndex] ?? null;
  const activeX = activeIndex === null ? null : geometry.xFor(activeIndex);
  const activeY = activeDatum ? geometry.yFor(activeDatum.value) : null;

  return (
    <figure className="a2ui-chart" onMouseLeave={() => setActiveIndex(null)}>
      <ChartTopline
        canToggle={canLog && props.allowScaleToggle !== false}
        scale={activeScale}
        setScale={setScale}
        title={title}
      />
      <div className="a2ui-chart-stage">
        <svg
          className="a2ui-chart-svg"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={title || `${variant} chart`}
        >
          {geometry.yTicks.map((tick) => (
            <g key={`y-${tick.value}`}>
              <line
                className="a2ui-chart-grid"
                x1={geometry.left}
                y1={tick.y}
                x2={geometry.right}
                y2={tick.y}
              />
              <text className="a2ui-chart-tick" x={geometry.left - 10} y={tick.y + 4} textAnchor="end">
                {formatChartValue(tick.value, unit)}
              </text>
            </g>
          ))}
          {geometry.xTicks.map((tick) => (
            <g key={`x-${tick.index}`}>
              <line
                className="a2ui-chart-grid a2ui-chart-grid-vertical"
                x1={tick.x}
                y1={geometry.top}
                x2={tick.x}
                y2={geometry.bottom}
              />
              <text className="a2ui-chart-tick" x={tick.x} y={geometry.bottom + 25} textAnchor="middle">
                {shortLabel(tick.label)}
              </text>
            </g>
          ))}
          <line className="a2ui-chart-axis" x1={geometry.left} y1={geometry.bottom} x2={geometry.right} y2={geometry.bottom} />
          <line className="a2ui-chart-axis" x1={geometry.left} y1={geometry.top} x2={geometry.left} y2={geometry.bottom} />
          {variant === "area" ? <path className="a2ui-area-fill" d={areaPath} /> : null}
          <polyline className="a2ui-line-path" points={points} fill="none" />
          {activeX !== null && activeY !== null ? (
            <g className="a2ui-chart-crosshair">
              <line x1={activeX} y1={geometry.top} x2={activeX} y2={geometry.bottom} />
              <line x1={geometry.left} y1={activeY} x2={geometry.right} y2={activeY} />
            </g>
          ) : null}
          {chartData.map((datum, index) => (
            <g aria-hidden="true" className="a2ui-chart-mark" data-active={activeIndex === index} key={`${datum.label}-${index}`}>
              <circle
                className="a2ui-line-point"
                cx={geometry.xFor(index)}
                cy={geometry.yFor(datum.value)}
                r={activeIndex === index ? "6" : "4"}
              />
            </g>
          ))}
        </svg>
        <div className="a2ui-chart-overlays">
          {chartData.map((datum, index) => (
            <button
              aria-label={`${datum.label}: ${formatChartValue(datum.value, unit)}`}
              className="a2ui-chart-overlay-point"
              data-active={activeIndex === index}
              key={`${datum.label}-${index}-hit`}
              onClick={() => setActiveIndex(index)}
              onFocus={() => setActiveIndex(index)}
              onMouseEnter={() => setActiveIndex(index)}
              style={chartOverlayStyle(geometry.xFor(index), geometry.yFor(datum.value))}
              type="button"
            />
          ))}
        </div>
      </div>
      {xLabel || yLabel ? (
        <div className="a2ui-chart-caption">
          {xLabel ? <span>{xLabel}</span> : null}
          {yLabel ? <span>{yLabel}</span> : null}
          {activeScale === "log" ? <span>Log scale</span> : null}
        </div>
      ) : null}
      <ChartReadout
        label={activeDatum?.label}
        primary={activeDatum ? formatChartValue(activeDatum.value, unit) : undefined}
        prompt="Hover or focus a point for details."
      />
    </figure>
  );
}

function BarChart({ props, data }: { props: Record<string, unknown>; data: Record<string, unknown> }) {
  const chartData = chartDataFor(props, data);
  const title = textValue(props.title, data);
  const unit = textValue(props.unit, data);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (chartData.length === 0) {
    return <div className="empty-state">BarChart needs data points.</div>;
  }

  const max = Math.max(...chartData.map((datum) => datum.value), 1);
  const activeDatum = activeIndex === null ? null : chartData[activeIndex] ?? null;

  return (
    <figure className="a2ui-chart" onMouseLeave={() => setActiveIndex(null)}>
      <ChartTopline title={title} />
      <div className="a2ui-bars" role="img" aria-label={title || "Bar chart"}>
        {chartData.map((datum, index) => (
          <button
            aria-label={`${datum.label}: ${formatChartValue(datum.value, unit)}`}
            className="a2ui-bar-row"
            data-active={activeIndex === index}
            key={`${datum.label}-${index}`}
            onClick={() => setActiveIndex(index)}
            onFocus={() => setActiveIndex(index)}
            onMouseEnter={() => setActiveIndex(index)}
            type="button"
          >
            <div className="a2ui-bar-label">{datum.label}</div>
            <div className="a2ui-bar-track">
              <div className="a2ui-bar-fill" style={{ width: `${Math.max(3, (datum.value / max) * 100)}%` }} />
            </div>
            <div className="a2ui-bar-value">{formatChartValue(datum.value, unit)}</div>
          </button>
        ))}
      </div>
      <ChartReadout
        label={activeDatum?.label}
        primary={activeDatum ? formatChartValue(activeDatum.value, unit) : undefined}
        prompt="Hover or focus a bar for details."
      />
    </figure>
  );
}

function ScatterPlot({
  props,
  data,
  defaultYScale = "linear"
}: {
  props: Record<string, unknown>;
  data: Record<string, unknown>;
  defaultYScale?: ChartScale;
}) {
  const chartData = xyDataFor(props, data);
  const title = textValue(props.title, data);
  const xLabel = textValue(props.xLabel, data);
  const yLabel = textValue(props.yLabel, data);
  const xUnit = textValue(props.xUnit, data);
  const yUnit = textValue(props.yUnit ?? props.unit, data);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [xScale, setXScale] = useState<ChartScale>(chartScaleFor(props.xScale, data, "linear"));
  const [yScale, setYScale] = useState<ChartScale>(chartScaleFor(props.yScale ?? props.scale, data, defaultYScale));

  if (chartData.length === 0) {
    return <div className="empty-state">ScatterPlot needs data points with x and y values.</div>;
  }

  const canLogX = canUseLogScale(chartData.map((datum) => datum.x));
  const canLogY = canUseLogScale(chartData.map((datum) => datum.y));
  const activeXScale = xScale === "log" && canLogX ? "log" : "linear";
  const activeYScale = yScale === "log" && canLogY ? "log" : "linear";
  const geometry = xyGeometry(chartData, activeXScale, activeYScale);
  const displayPoints = scatterDisplayPoints(chartData, geometry);
  const activeDatum = activeIndex === null ? null : chartData[activeIndex] ?? null;
  const activePoint = activeIndex === null ? null : displayPoints[activeIndex] ?? null;
  const activeX = activePoint?.displayX ?? null;
  const activeY = activePoint?.displayY ?? null;

  return (
    <figure className="a2ui-chart" onMouseLeave={() => setActiveIndex(null)}>
      <ChartTopline
        canToggle={canLogY && props.allowScaleToggle !== false}
        scale={activeYScale}
        setScale={setYScale}
        title={title}
      />
      {canLogX && props.allowXScaleToggle === true ? (
        <div className="a2ui-chart-secondary-toggle">
          <span>X axis</span>
          <ScaleToggle scale={activeXScale} setScale={setXScale} />
        </div>
      ) : null}
      <div className="a2ui-chart-stage">
        <svg className="a2ui-chart-svg" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} role="img" aria-label={title || "Scatter plot"}>
          {geometry.yTicks.map((tick) => (
            <g key={`y-${tick.value}`}>
              <line
                className="a2ui-chart-grid"
                x1={geometry.left}
                y1={tick.y}
                x2={geometry.right}
                y2={tick.y}
              />
              <text className="a2ui-chart-tick" x={geometry.left - 10} y={tick.y + 4} textAnchor="end">
                {formatChartValue(tick.value, yUnit)}
              </text>
            </g>
          ))}
          {geometry.xTicks.map((tick) => (
            <g key={`x-${tick.value}`}>
              <line
                className="a2ui-chart-grid a2ui-chart-grid-vertical"
                x1={tick.x}
                y1={geometry.top}
                x2={tick.x}
                y2={geometry.bottom}
              />
              <text className="a2ui-chart-tick" x={tick.x} y={geometry.bottom + 25} textAnchor="middle">
                {formatChartValue(tick.value, xUnit)}
              </text>
            </g>
          ))}
          <line className="a2ui-chart-axis" x1={geometry.left} y1={geometry.bottom} x2={geometry.right} y2={geometry.bottom} />
          <line className="a2ui-chart-axis" x1={geometry.left} y1={geometry.top} x2={geometry.left} y2={geometry.bottom} />
          {activeX !== null && activeY !== null ? (
            <g className="a2ui-chart-crosshair">
              <line x1={activeX} y1={geometry.top} x2={activeX} y2={geometry.bottom} />
              <line x1={geometry.left} y1={activeY} x2={geometry.right} y2={activeY} />
            </g>
          ) : null}
          {displayPoints.map((point, index) => (
            <g aria-hidden="true" className="a2ui-chart-mark" data-active={activeIndex === index} key={`${point.label}-${index}`}>
              <circle
                className="a2ui-scatter-point"
                cx={point.displayX}
                cy={point.displayY}
                r={activeIndex === index ? "7" : scatterRadius(point)}
              />
            </g>
          ))}
        </svg>
        <div className="a2ui-chart-overlays">
          {displayPoints.map((point, index) => (
            <button
              aria-label={`${point.label}: ${formatChartValue(point.x, xUnit)}, ${formatChartValue(point.y, yUnit)}`}
              className="a2ui-chart-overlay-point"
              data-active={activeIndex === index}
              key={`${point.label}-${index}-hit`}
              onClick={() => setActiveIndex(index)}
              onFocus={() => setActiveIndex(index)}
              onMouseEnter={() => setActiveIndex(index)}
              style={chartOverlayStyle(point.displayX, point.displayY)}
              type="button"
            />
          ))}
        </div>
      </div>
      {xLabel || yLabel ? (
        <div className="a2ui-chart-caption">
          {xLabel ? <span>{xLabel}</span> : null}
          {yLabel ? <span>{yLabel}</span> : null}
          {activeXScale === "log" || activeYScale === "log" ? (
            <span>
              {[activeXScale === "log" ? "x log" : "", activeYScale === "log" ? "y log" : ""]
                .filter(Boolean)
                .join(", ")}
            </span>
          ) : null}
        </div>
      ) : null}
      <ChartReadout
        label={activeDatum?.label}
        primary={
          activeDatum
            ? `${xLabel || "x"}: ${formatChartValue(activeDatum.x, xUnit)}; ${yLabel || "y"}: ${formatChartValue(activeDatum.y, yUnit)}`
            : undefined
        }
        prompt="Hover or focus a point for details."
      />
    </figure>
  );
}

function ChartTopline({
  title,
  canToggle = false,
  scale = "linear",
  setScale
}: {
  title?: string;
  canToggle?: boolean;
  scale?: ChartScale;
  setScale?: (scale: ChartScale) => void;
}) {
  if (!title && (!canToggle || !setScale)) {
    return null;
  }

  return (
    <div className="a2ui-chart-topline">
      {title ? <figcaption className="a2ui-chart-title">{title}</figcaption> : <span />}
      {canToggle && setScale ? <ScaleToggle scale={scale} setScale={setScale} /> : null}
    </div>
  );
}

function ScaleToggle({ scale, setScale }: { scale: ChartScale; setScale: (scale: ChartScale) => void }) {
  return (
    <div className="a2ui-chart-scale-toggle" aria-label="Chart scale">
      <button aria-pressed={scale === "linear"} onClick={() => setScale("linear")} type="button">
        Linear
      </button>
      <button aria-pressed={scale === "log"} onClick={() => setScale("log")} type="button">
        Log
      </button>
    </div>
  );
}

function ChartReadout({ label, primary, prompt }: { label?: string; primary?: string; prompt: string }) {
  return (
    <div className="a2ui-chart-readout" aria-live="polite">
      {label && primary ? (
        <>
          <span>{label}</span>
          <strong>{primary}</strong>
        </>
      ) : (
        <span>{prompt}</span>
      )}
    </div>
  );
}

function chartOverlayStyle(x: number, y: number): CSSProperties {
  return {
    left: `${(x / CHART_WIDTH) * 100}%`,
    top: `${(y / CHART_HEIGHT) * 100}%`
  };
}

function unwrapComponent(definition: A2UIComponentDefinition): [string, Record<string, unknown>] {
  const entries = Object.entries(definition.component ?? {});
  const [type, props] = entries[0] ?? ["Unknown", {}];
  return [type, props ?? {}];
}

function childrenFor(props: Record<string, unknown>): string[] {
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

function topLevelComponentIds(components: Map<string, A2UIComponentDefinition>): string[] {
  const referenced = new Set<string>();

  for (const component of components.values()) {
    const [_type, props] = unwrapComponent(component);
    for (const child of childrenFor(props)) {
      referenced.add(child);
    }
  }

  const topLevelIds = [...components.keys()].filter((componentId) => !referenced.has(componentId));
  return topLevelIds.length > 0 ? topLevelIds : [...components.keys()];
}

function resolveBoundValue(value: BoundValue, data: Record<string, unknown>): unknown {
  if (!value || typeof value !== "object") {
    return value;
  }

  if ("literalString" in value && value.literalString !== undefined) {
    return value.literalString;
  }

  if ("literalNumber" in value && value.literalNumber !== undefined) {
    return value.literalNumber;
  }

  if ("literalBoolean" in value && value.literalBoolean !== undefined) {
    return value.literalBoolean;
  }

  if ("literalArray" in value && value.literalArray !== undefined) {
    return value.literalArray;
  }

  if ("path" in value && typeof value.path === "string") {
    return getPath(data, value.path);
  }

  return undefined;
}

function getPath(data: Record<string, unknown>, path: string): unknown {
  const parts = path.replace(/^\//, "").split("/").filter(Boolean);
  let cursor: unknown = data;

  for (const part of parts) {
    if (!cursor || typeof cursor !== "object" || !(part in cursor)) {
      return undefined;
    }

    cursor = (cursor as Record<string, unknown>)[part];
  }

  return cursor;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function firstObjectRecord(...values: unknown[]): Record<string, unknown> {
  for (const value of values) {
    const record = objectRecord(value);
    if (Object.keys(record).length > 0) {
      return record;
    }
  }

  return {};
}

function applyDataModelUpdate(target: Record<string, unknown>, updatePath: string | undefined, contents: unknown) {
  const value = Array.isArray(contents) ? entriesToObject(contents) : contents;

  if (!updatePath) {
    Object.assign(target, value);
    return;
  }

  const parts = updatePath.replace(/^\//, "").split("/").filter(Boolean);
  let cursor = target;

  for (const part of parts.slice(0, -1)) {
    if (!cursor[part] || typeof cursor[part] !== "object") {
      cursor[part] = {};
    }
    cursor = cursor[part] as Record<string, unknown>;
  }

  cursor[parts[parts.length - 1] ?? updatePath] = value;
}

function entriesToObject(entries: unknown[]): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || !("key" in entry) || typeof entry.key !== "string") {
      continue;
    }

    const record = entry as Record<string, unknown>;
    if ("valueString" in record) {
      output[entry.key] = record.valueString;
    } else if ("valueNumber" in record) {
      output[entry.key] = record.valueNumber;
    } else if ("valueBoolean" in record) {
      output[entry.key] = record.valueBoolean;
    } else if ("valueMap" in record && Array.isArray(record.valueMap)) {
      output[entry.key] = entriesToObject(record.valueMap);
    } else if ("valueList" in record && Array.isArray(record.valueList)) {
      output[entry.key] = record.valueList;
    }
  }

  return output;
}

function actionFor(value: unknown): A2UIAction {
  if (!value || typeof value !== "object") {
    return { name: "a2ui_action" };
  }

  const record = value as Record<string, unknown>;
  return {
    name: typeof record.name === "string" ? record.name : "a2ui_action",
    payload: record.payload
  };
}

function stringProp(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function textValue(value: unknown, data: Record<string, unknown>): string {
  const resolved = resolveBoundValue(value as BoundValue, data);
  return typeof resolved === "string" ? resolved : "";
}

function arrayValue(value: unknown, data: Record<string, unknown>): unknown[] {
  const resolved = resolveBoundValue(value as BoundValue, data);
  return Array.isArray(resolved) ? resolved : [];
}

function chartDataFor(props: Record<string, unknown>, data: Record<string, unknown>): ChartDatum[] {
  const rows = arrayValue(props.data ?? props.points, data);
  const labelKey = stringProp(props.labelKey, "label");
  const valueKey = stringProp(props.valueKey, "value");

  return rows.flatMap((row, index) => {
    if (!row || typeof row !== "object") {
      return [];
    }

    const record = row as Record<string, unknown>;
    const label = record[labelKey] ?? record.x ?? record.year ?? record.name ?? String(index + 1);
    const value = numberValue(record[valueKey] ?? record.y ?? record.price ?? record.cost);

    if (value === null) {
      return [];
    }

    return [
      {
        label: String(label),
        value
      }
    ];
  });
}

function xyDataFor(props: Record<string, unknown>, data: Record<string, unknown>): XYDatum[] {
  const rows = arrayValue(props.data ?? props.points, data);
  const labelKey = stringProp(props.labelKey, "label");
  const xKey = stringProp(props.xKey, "x");
  const yKey = stringProp(props.yKey, "y");

  return rows.flatMap((row, index) => {
    if (!row || typeof row !== "object") {
      return [];
    }

    const record = row as Record<string, unknown>;
    const x = numberValue(record[xKey] ?? record.x ?? record.year ?? index + 1);
    const y = numberValue(record[yKey] ?? record.y ?? record.value ?? record.price ?? record.cost);

    if (x === null || y === null) {
      return [];
    }

    const label = record[labelKey] ?? record.label ?? record.name ?? record.year ?? `${x}, ${y}`;
    const size = numberValue(record.size ?? record.radius);

    return [
      {
        label: String(label),
        x,
        y,
        size: size ?? undefined
      }
    ];
  });
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function chartGeometry(data: ChartDatum[], scale: ChartScale) {
  const values = data.map((datum) => datum.value);
  const { min, max } = chartDomain(values, scale);
  const { left, top, width, height } = CHART_PLOT;
  const right = left + width;
  const bottom = top + height;
  const denominator = Math.max(1, data.length - 1);
  const scaledMin = scaledChartValue(min, scale);
  const scaledMax = scaledChartValue(max, scale);
  const span = Math.max(0.000001, scaledMax - scaledMin);

  return {
    bottom,
    height,
    left,
    min,
    max,
    right,
    top,
    width,
    xTicks: lineLabelTicks(data),
    yTicks: valueTicks(min, max, scale, 5).map((value) => ({
      value,
      y: top + height - ((scaledChartValue(value, scale) - scaledMin) / span) * height
    })),
    xFor: (index: number) => left + (index / denominator) * width,
    yFor: (value: number) => top + height - ((scaledChartValue(value, scale) - scaledMin) / span) * height
  };
}

function xyGeometry(data: XYDatum[], xScale: ChartScale, yScale: ChartScale) {
  const xValues = data.map((datum) => datum.x);
  const yValues = data.map((datum) => datum.y);
  const yearAxis = xScale === "linear" && isYearAxis(xValues);
  const { min: xMin, max: xMax } = yearAxis ? exactDomain(xValues) : chartDomain(xValues, xScale);
  const { min: yMin, max: yMax } = chartDomain(yValues, yScale);
  const { left, top, width, height } = CHART_PLOT;
  const right = left + width;
  const bottom = top + height;
  const scaledXMin = scaledChartValue(xMin, xScale);
  const scaledXMax = scaledChartValue(xMax, xScale);
  const scaledYMin = scaledChartValue(yMin, yScale);
  const scaledYMax = scaledChartValue(yMax, yScale);
  const xSpan = Math.max(0.000001, scaledXMax - scaledXMin);
  const ySpan = Math.max(0.000001, scaledYMax - scaledYMin);

  return {
    bottom,
    height,
    left,
    right,
    top,
    width,
    xMin,
    xMax,
    yMin,
    yMax,
    xTicks: (yearAxis ? yearTicks(xMin, xMax, 5) : valueTicks(xMin, xMax, xScale, 5)).map((value) => ({
      value,
      x: left + ((scaledChartValue(value, xScale) - scaledXMin) / xSpan) * width
    })),
    yTicks: valueTicks(yMin, yMax, yScale, 5).map((value) => ({
      value,
      y: top + height - ((scaledChartValue(value, yScale) - scaledYMin) / ySpan) * height
    })),
    xFor: (value: number) => left + ((scaledChartValue(value, xScale) - scaledXMin) / xSpan) * width,
    yFor: (value: number) => top + height - ((scaledChartValue(value, yScale) - scaledYMin) / ySpan) * height
  };
}

function exactDomain(values: number[]): { min: number; max: number } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) {
    return {
      min: min - 1,
      max: max + 1
    };
  }

  return { min, max };
}

function chartDomain(values: number[], scale: ChartScale): { min: number; max: number } {
  const min = Math.min(...values);
  const max = Math.max(...values);

  if (scale === "log") {
    const logMin = Math.log10(min);
    const logMax = Math.log10(max);
    if (logMin === logMax) {
      return {
        min: Math.pow(10, logMin - 0.5),
        max: Math.pow(10, logMax + 0.5)
      };
    }

    const pad = (logMax - logMin) * 0.08;
    return {
      min: Math.pow(10, logMin - pad),
      max: Math.pow(10, logMax + pad)
    };
  }

  if (min === max) {
    const span = Math.abs(max) || 1;
    return {
      min: min - span * 0.5,
      max: max + span * 0.5
    };
  }

  const span = max - min;
  let domainMin = min - span * 0.08;
  let domainMax = max + span * 0.08;

  if (min >= 0 && domainMin < 0) {
    domainMin = 0;
  }

  if (max <= 0 && domainMax > 0) {
    domainMax = 0;
  }

  return {
    min: domainMin,
    max: domainMax
  };
}

function valueTicks(min: number, max: number, scale: ChartScale, count: number): number[] {
  if (count <= 1) {
    return [min];
  }

  if (scale === "log") {
    return logPowerTicks(min, max, count);
  }

  return Array.from({ length: count }, (_, index) => min + ((max - min) * index) / (count - 1));
}

function logPowerTicks(min: number, max: number, count: number): number[] {
  const minExponent = Math.ceil(Math.log10(min));
  const maxExponent = Math.floor(Math.log10(max));
  if (minExponent > maxExponent) {
    return valueTicks(min, max, "linear", count);
  }

  const exponentSpan = Math.max(1, maxExponent - minExponent);
  const step = Math.max(1, Math.ceil(exponentSpan / Math.max(1, count - 1)));
  const ticks: number[] = [];

  for (let exponent = minExponent; exponent <= maxExponent; exponent += step) {
    ticks.push(Math.pow(10, exponent));
  }

  if (ticks.length < Math.min(3, count)) {
    return geometricTicks(min, max, count);
  }

  return ticks.length > 0 ? ticks : [min, max];
}

function geometricTicks(min: number, max: number, count: number): number[] {
  const logMin = Math.log10(min);
  const logMax = Math.log10(max);
  return Array.from({ length: count }, (_, index) =>
    Math.pow(10, logMin + ((logMax - logMin) * index) / (count - 1))
  );
}

function isYearAxis(values: number[]): boolean {
  return values.every((value) => Number.isInteger(value) && value >= 1800 && value <= 2200);
}

function yearTicks(min: number, max: number, count: number): number[] {
  const tickCount = Math.min(count, Math.max(2, Math.round(max - min) + 1));
  const ticks = new Set<number>();

  for (let index = 0; index < tickCount; index += 1) {
    ticks.add(Math.round(min + ((max - min) * index) / Math.max(1, tickCount - 1)));
  }

  return [...ticks].sort((a, b) => a - b);
}

function lineLabelTicks(data: ChartDatum[]) {
  const maxTicks = 6;
  const lastIndex = data.length - 1;
  const count = Math.min(maxTicks, data.length);
  const indexes = new Set<number>();

  for (let tick = 0; tick < count; tick += 1) {
    indexes.add(Math.round((lastIndex * tick) / Math.max(1, count - 1)));
  }

  return [...indexes].sort((a, b) => a - b).map((index) => ({
    index,
    label: data[index]?.label ?? String(index + 1),
    x: CHART_PLOT.left + (index / Math.max(1, lastIndex)) * CHART_PLOT.width
  }));
}

function scaledChartValue(value: number, scale: ChartScale): number {
  return scale === "log" ? Math.log10(Math.max(value, Number.MIN_VALUE)) : value;
}

function chartScaleFor(value: unknown, data: Record<string, unknown>, fallback: ChartScale): ChartScale {
  const resolved = resolveBoundValue(value as BoundValue, data);
  return resolved === "log" || resolved === "linear" ? resolved : fallback;
}

function canUseLogScale(values: number[]): boolean {
  return values.length > 0 && values.every((value) => value > 0);
}

function scatterRadius(datum: XYDatum): number {
  if (datum.size === undefined) {
    return 5;
  }

  return Math.max(4, Math.min(9, datum.size));
}

function scatterDisplayPoints(
  data: XYDatum[],
  geometry: ReturnType<typeof xyGeometry>
): Array<XYDatum & { displayX: number; displayY: number }> {
  const basePoints = data.map((datum) => ({
    ...datum,
    displayX: geometry.xFor(datum.x),
    displayY: geometry.yFor(datum.y)
  }));
  const buckets = new Map<string, number[]>();

  for (const [index, point] of basePoints.entries()) {
    const key = `${Math.round(point.displayX / 16)}:${Math.round(point.displayY / 16)}`;
    buckets.set(key, [...(buckets.get(key) ?? []), index]);
  }

  for (const indexes of buckets.values()) {
    if (indexes.length < 2) {
      continue;
    }

    const radius = Math.min(11, 5 + indexes.length * 1.5);
    indexes.forEach((pointIndex, offsetIndex) => {
      const point = basePoints[pointIndex];
      const angle = -Math.PI / 2 + (offsetIndex / indexes.length) * Math.PI * 2;
      point.displayX = clamp(point.displayX + Math.cos(angle) * radius, geometry.left, geometry.right);
      point.displayY = clamp(point.displayY + Math.sin(angle) * radius, geometry.top, geometry.bottom);
    });
  }

  return basePoints;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function shortLabel(label: string): string {
  return label.length > 8 ? `${label.slice(0, 7)}.` : label;
}

function formatChartValue(value: number, unit: string): string {
  const absoluteValue = Math.abs(value);
  const formatted =
    absoluteValue >= 1_000_000 || (absoluteValue > 0 && absoluteValue < 0.01)
      ? value.toExponential(1).replace(".0e", "e")
      : absoluteValue >= 100
        ? value.toFixed(0)
        : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const trimmedUnit = unit.trim();
  if (!trimmedUnit) {
    return formatted;
  }

  if (trimmedUnit === "%") {
    return `${formatted}%`;
  }

  const currency = trimmedUnit.match(/^([$])(.+)?$/);
  if (currency) {
    return `${currency[1]}${formatted}${currency[2] ?? ""}`;
  }

  return `${formatted} ${trimmedUnit}`;
}
