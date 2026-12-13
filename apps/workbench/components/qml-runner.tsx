"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Play, Terminal } from "lucide-react";
import {
  parseQmlDocument,
  parseQmlHandler,
  resolveQmlBoolean,
  resolveQmlModel,
  resolveQmlNumber,
  resolveQmlValue,
  type QmlCommandInvocation,
  type QmlNode,
  type QmlTelemetryContext,
} from "@/lib/qml-runtime";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

type Props = {
  source: string;
  telemetry?: QmlTelemetryContext;
  onExecuteAction?: (action: QmlCommandInvocation) => Promise<string | void> | string | void;
};

export function QmlRunner({ source, telemetry = {}, onExecuteAction }: Props) {
  const parsed = useMemo(() => parseQmlDocument(source), [source]);
  const [vars, setVars] = useState<Record<string, string | number | boolean>>(() => {
    const initial: Record<string, string | number | boolean> = {};
    const collect = (node: QmlNode | null) => {
      if (!node) return;
      for (const [k, v] of Object.entries(node.properties)) {
        const cleaned = v.replace(/^["']|["']$/g, "");
        initial[k] = cleaned;
        if (node.id) initial[`${node.id}.${k}`] = cleaned;
      }
      node.children.forEach(collect);
    };
    collect(parsed.root);
    return initial;
  });
  const [logs, setLogs] = useState<string[]>([]);

  async function runHandler(code: string | undefined, extraVars?: Record<string, string | number | boolean>) {
    if (!code) return;
    const mergedVars = { ...vars, ...extraVars };
    const invocations = parseQmlHandler(code);
    for (const inv of invocations) {
      if (inv.kind === "assign") {
        const resolved = resolveQmlValue(inv.value, mergedVars, telemetry);
        setVars(prev => ({ ...prev, [inv.key]: resolved }));
        continue;
      }
      if (inv.kind === "status") {
        setLogs(prev => [`[QML] ${inv.message}`, ...prev].slice(0, 20));
        continue;
      }
      if (onExecuteAction) {
        try {
          const out = await onExecuteAction(inv);
          setLogs(prev => [`[QML → ${inv.kind}] ${out || "sent"}`, ...prev].slice(0, 20));
        } catch (err) {
          setLogs(prev => [`[QML error] ${err instanceof Error ? err.message : String(err)}`, ...prev].slice(0, 20));
        }
      } else {
        setLogs(prev => [`[QML sandbox] ${inv.kind}: ${JSON.stringify(inv)}`, ...prev].slice(0, 20));
      }
    }
  }

  function renderNode(node: QmlNode, key: string): React.ReactNode {
    const visible = resolveQmlBoolean(node.properties.visible, vars, telemetry, true);
    if (!visible) return null;
    const labelText = resolveQmlValue(node.properties.text ?? node.properties.title ?? node.properties.panelTitle, vars, telemetry);
    const idPrefix = node.id ? `${node.id}.` : "";

    switch (node.type) {
      case "Text":
      case "Label":
        return (
          <p key={key} className="text-sm text-foreground">
            {labelText || node.type}
          </p>
        );
      case "Button":
        return (
          <Button
            key={key}
            type="button"
            onClick={() => void runHandler(node.handlers.onClicked)}
          >
            {labelText || "Action"}
          </Button>
        );
      case "Switch":
      case "CheckBox": {
        const propKey = `${idPrefix}checked`;
        const checked = propKey in vars
          ? Boolean(vars[propKey])
          : resolveQmlBoolean(node.properties.checked, vars, telemetry, false);
        return (
          <label key={key} className="flex items-center gap-2 text-sm text-foreground">
            <Checkbox
              checked={checked}
              onChange={(e) => {
                const next = e.currentTarget.checked;
                setVars(prev => ({ ...prev, [propKey]: next }));
                void runHandler(node.handlers.onToggled ?? node.handlers.onCheckedChanged, { checked: next });
              }}
            />
            <span>{labelText || node.type}</span>
          </label>
        );
      }
      case "Slider":
      case "SpinBox": {
        const propKey = `${idPrefix}value`;
        const min = resolveQmlNumber(node.properties.from, vars, telemetry, 0);
        const max = resolveQmlNumber(node.properties.to, vars, telemetry, 100);
        const step = resolveQmlNumber(node.properties.stepSize, vars, telemetry, node.type === "SpinBox" ? 1 : 0.1);
        const current = propKey in vars
          ? Number(vars[propKey])
          : resolveQmlNumber(node.properties.value, vars, telemetry, min);
        return (
          <div key={key} className="space-y-1.5 rounded-lg border border-border bg-secondary/40 p-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{labelText || node.id || node.type}</span>
              <span className="font-mono text-foreground">{Number.isFinite(current) ? current.toFixed(step < 1 ? 2 : 0) : "0"}</span>
            </div>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              value={Number.isFinite(current) ? current : min}
              onChange={(e) => {
                const next = Number(e.target.value);
                setVars(prev => ({ ...prev, [propKey]: next }));
                void runHandler(node.handlers.onMoved ?? node.handlers.onValueChanged, { value: next });
              }}
              className="w-full accent-foreground"
            />
          </div>
        );
      }
      case "ComboBox": {
        const options = resolveQmlModel(node.properties.model);
        const propKey = `${idPrefix}currentIndex`;
        const idx = propKey in vars ? Number(vars[propKey]) : 0;
        const choices = options.length ? options : ["Option 1"];
        return (
          <div key={key} className="space-y-1">
            {labelText && <span className="text-xs text-muted-foreground">{labelText}</span>}
            <Select
              value={String(idx)}
              onChange={(e) => {
                const nextIdx = Number(e.currentTarget.value);
                setVars(prev => ({ ...prev, [propKey]: nextIdx, [`${idPrefix}currentText`]: choices[nextIdx] ?? "" }));
                void runHandler(node.handlers.onCurrentIndexChanged ?? node.handlers.onActivated, { currentIndex: nextIdx });
              }}
            >
              {choices.map((opt, i) => <option key={i} value={String(i)}>{opt}</option>)}
            </Select>
          </div>
        );
      }
      case "ProgressBar": {
        const min = resolveQmlNumber(node.properties.from, vars, telemetry, 0);
        const max = resolveQmlNumber(node.properties.to, vars, telemetry, 1);
        const current = resolveQmlNumber(node.properties.value, vars, telemetry, 0);
        const pct = max > min ? Math.max(0, Math.min(100, ((current - min) / (max - min)) * 100)) : 0;
        return (
          <div key={key} className="space-y-1">
            {labelText && <span className="text-xs text-muted-foreground">{labelText}</span>}
            <div className="h-2.5 w-full overflow-hidden rounded-lg bg-secondary">
              <div className="h-full bg-foreground transition-all" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      }
      case "TextField":
      case "TextArea": {
        const propKey = `${idPrefix}text`;
        const val = propKey in vars ? String(vars[propKey]) : labelText;
        return (
          <Input
            key={key}
            value={val}
            placeholder={resolveQmlValue(node.properties.placeholderText, vars, telemetry)}
            onChange={(e) => {
              setVars(prev => ({ ...prev, [propKey]: e.currentTarget.value }));
              void runHandler(node.handlers.onTextChanged, { text: e.currentTarget.value });
            }}
          />
        );
      }
      case "RowLayout":
      case "Row":
        return (
          <div key={key} className="flex flex-wrap items-center gap-2">
            {node.children.map((child, idx) => renderNode(child, `${key}-${idx}`))}
          </div>
        );
      case "GridLayout": {
        const cols = Math.max(1, Math.min(4, resolveQmlNumber(node.properties.columns, vars, telemetry, 2)));
        return (
          <div key={key} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {node.children.map((child, idx) => renderNode(child, `${key}-${idx}`))}
          </div>
        );
      }
      case "GroupBox":
      case "Rectangle":
      case "Frame":
        return (
          <div key={key} className="space-y-2.5 rounded-lg border border-border bg-card p-3.5">
            {labelText && <h4 className="text-xs font-semibold uppercase tracking-[0.06em] text-muted-foreground">{labelText}</h4>}
            {node.children.map((child, idx) => renderNode(child, `${key}-${idx}`))}
          </div>
        );
      default: {
        // Container (`Item`, `Page`, `ScrollView`, `ColumnLayout`, `Column`, etc.)
        const hasTitle = Boolean(node.properties.panelTitle || node.properties.title);
        return (
          <div key={key} className="space-y-3">
            {hasTitle && (
              <div className="flex items-center justify-between border-b border-border pb-2">
                <span className="text-sm font-medium text-foreground">{labelText}</span>
                <span className="font-mono text-xs text-muted-foreground">{node.type}</span>
              </div>
            )}
            {node.children.length > 0 ? (
              node.children.map((child, idx) => renderNode(child, `${key}-${idx}`))
            ) : !hasTitle ? (
              <p className="text-xs text-muted-foreground">
                Rendered <code className="font-mono">{node.type}</code> with {Object.keys(node.properties).length} properties.
              </p>
            ) : null}
          </div>
        );
      }
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Play className="h-3.5 w-3.5" aria-hidden />
          Sandboxed QML runtime · {parsed.nodeCount} element{parsed.nodeCount === 1 ? "" : "s"}
        </span>
        <span className="font-mono text-muted-foreground">
          {parsed.imports.length ? parsed.imports.join(" · ") : "No imports"}
        </span>
      </div>

      {parsed.unsupportedImports.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            Unsupported desktop Qt module(s) skipped in sandboxed web runner:{" "}
            <strong className="font-mono">{parsed.unsupportedImports.join(", ")}</strong>. Standard controls and VESC bindings remain active.
          </span>
        </div>
      )}

      {parsed.root ? (
        <div className="rounded-lg border border-border bg-background p-4">
          {renderNode(parsed.root, "root")}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {parsed.warnings[0] ?? "Provide valid QML source to preview and interact with this package UI."}
        </p>
      )}

      {logs.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Terminal className="h-3.5 w-3.5" aria-hidden />
            QML action log
          </div>
          <div className="max-h-28 overflow-auto font-mono text-xs text-foreground">
            {logs.map((line, i) => <div key={i}>{line}</div>)}
          </div>
        </div>
      )}
    </div>
  );
}
