// SPDX-License-Identifier: GPL-3.0-or-later
// Sandboxed, static-safe VESC QML parser & expression evaluator (no eval / new Function).

export type QmlNode = {
  type: string;
  id?: string;
  properties: Record<string, string>;
  handlers: Record<string, string>;
  children: QmlNode[];
};

export type ParsedQmlDocument = {
  imports: string[];
  unsupportedImports: string[];
  root: QmlNode | null;
  nodeCount: number;
  warnings: string[];
};

const SUPPORTED_IMPORT_PREFIXES = [
  "QtQuick",
  "QtQuick.Controls",
  "QtQuick.Layouts",
  "QtQuick.Window",
  "Vedder.vesc",
];

function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let inStr: string | null = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === inStr) inStr = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function countNodes(node: QmlNode | null): number {
  if (!node) return 0;
  return 1 + node.children.reduce((acc, child) => acc + countNodes(child), 0);
}

function parseBlock(type: string, body: string, warnings: string[]): QmlNode {
  const node: QmlNode = { type, properties: {}, handlers: {}, children: [] };
  let i = 0;
  const len = body.length;

  const skipWs = () => {
    while (i < len && /[\s;]/.test(body[i])) i += 1;
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;

    // Match `property <type> <name>: <expr>` or `readonly property <type> <name>: <expr>`
    const propMatch = body.slice(i).match(/^(?:readonly\s+)?property\s+[A-Za-z0-9_<>.]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/);
    if (propMatch) {
      const name = propMatch[1];
      i += propMatch[0].length;
      const val = readPropertyValue(body, i);
      node.properties[name] = val.text;
      i = val.nextIndex;
      continue;
    }

    // Skip `function foo(...) { ... }` or `signal foo(...)`
    const fnMatch = body.slice(i).match(/^function\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*\)\s*\{/);
    if (fnMatch) {
      const openIdx = i + fnMatch[0].length - 1;
      const closeIdx = findMatchingBrace(body, openIdx);
      if (closeIdx < 0) break;
      i = closeIdx + 1;
      continue;
    }
    const sigMatch = body.slice(i).match(/^signal\s+[A-Za-z_][A-Za-z0-9_]*[^\n;]*/);
    if (sigMatch) {
      i += sigMatch[0].length;
      continue;
    }

    // Match child element `TypeName { ... }` (starts with uppercase identifier, optional dot prefix like Controls.Button)
    const childMatch = body.slice(i).match(/^([A-Z][A-Za-z0-9_.]*)\s*\{/);
    if (childMatch) {
      const childType = childMatch[1].split(".").pop() ?? childMatch[1];
      const openIdx = i + childMatch[0].length - 1;
      const closeIdx = findMatchingBrace(body, openIdx);
      if (closeIdx < 0) {
        warnings.push(`Unclosed block for ${childType}`);
        break;
      }
      const childBody = body.slice(openIdx + 1, closeIdx);
      node.children.push(parseBlock(childType, childBody, warnings));
      i = closeIdx + 1;
      continue;
    }

    // Match property or handler assignment: `key: value` or `onClicked: { ... }`
    const assignMatch = body.slice(i).match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*:/);
    if (assignMatch) {
      const key = assignMatch[1];
      i += assignMatch[0].length;
      skipWs();
      if (body[i] === "{") {
        const closeIdx = findMatchingBrace(body, i);
        if (closeIdx < 0) break;
        const block = body.slice(i + 1, closeIdx).trim();
        if (key.startsWith("on") && key.length > 2 && /[A-Z]/.test(key[2])) {
          node.handlers[key] = block;
        } else {
          node.properties[key] = `{ ${block} }`;
        }
        i = closeIdx + 1;
        continue;
      }
      const val = readPropertyValue(body, i);
      if (key === "id") {
        node.id = val.text.trim();
      } else if (key.startsWith("on") && key.length > 2 && /[A-Z]/.test(key[2])) {
        node.handlers[key] = val.text.trim();
      } else {
        node.properties[key] = val.text.trim();
      }
      i = val.nextIndex;
      continue;
    }

    // Skip unknown token to next line
    const nextNl = body.indexOf("\n", i);
    if (nextNl < 0) break;
    i = nextNl + 1;
  }

  return node;
}

function readPropertyValue(body: string, start: number): { text: string; nextIndex: number } {
  let i = start;
  let paren = 0;
  let bracket = 0;
  let inStr: string | null = null;
  while (i < body.length) {
    const ch = body[i];
    if (inStr) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === inStr) inStr = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; i += 1; continue; }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (paren === 0 && bracket === 0 && (ch === "\n" || ch === ";")) {
      return { text: body.slice(start, i).trim(), nextIndex: i + 1 };
    }
    i += 1;
  }
  return { text: body.slice(start).trim(), nextIndex: body.length };
}

export function parseQmlDocument(source: string): ParsedQmlDocument {
  const clean = stripComments(source);
  const imports: string[] = [];
  const unsupportedImports: string[] = [];
  const warnings: string[] = [];

  for (const line of clean.split(/\r?\n/)) {
    const m = line.trim().match(/^import\s+([^\s;]+)(?:\s+([^\s;]+))?/);
    if (m) {
      const mod = m[1];
      imports.push(m[2] ? `${mod} ${m[2]}` : mod);
      if (!SUPPORTED_IMPORT_PREFIXES.some(prefix => mod === prefix || mod.startsWith(prefix + "."))) {
        unsupportedImports.push(mod);
      }
    }
  }

  // Locate first root element (`UpperIdent { ... }`)
  const rootMatch = clean.match(/(?:^|\n)\s*([A-Z][A-Za-z0-9_.]*)\s*\{/);
  if (!rootMatch || rootMatch.index === undefined) {
    warnings.push("No root QML element found in source.");
    return { imports, unsupportedImports, root: null, nodeCount: 0, warnings };
  }
  const openIdx = clean.indexOf("{", rootMatch.index);
  const closeIdx = findMatchingBrace(clean, openIdx);
  if (closeIdx < 0) {
    warnings.push("Root QML element is missing a closing brace.");
    return { imports, unsupportedImports, root: null, nodeCount: 0, warnings };
  }
  const rootType = rootMatch[1].split(".").pop() ?? rootMatch[1];
  const root = parseBlock(rootType, clean.slice(openIdx + 1, closeIdx), warnings);

  return {
    imports,
    unsupportedImports,
    root,
    nodeCount: countNodes(root),
    warnings,
  };
}

export type QmlTelemetryContext = {
  v_in?: number;
  current_motor?: number;
  current_in?: number;
  rpm?: number;
  temp_mos?: number;
  temp_motor?: number;
  duty_now?: number;
  battery_level?: number;
  speed?: number;
  watt_hours?: number;
  amp_hours?: number;
  fault_str?: string;
  hardware?: string;
  firmware?: string;
};

export function resolveQmlValue(
  expr: string | undefined,
  vars: Record<string, string | number | boolean>,
  telemetry: QmlTelemetryContext,
): string {
  if (expr === undefined) return "";
  const trimmed = expr.trim();
  if (!trimmed) return "";

  // Handle simple string literal
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }

  // Handle qsTr("...")
  const tr = trimmed.match(/^qsTr\(\s*(["'])([\s\S]*)\1\s*\)$/);
  if (tr) return tr[2];

  // Handle concatenation parts split by `+` outside quotes
  const parts = splitTopLevel(trimmed, "+");
  if (parts.length > 1) {
    const resolved = parts.map(p => resolveAtom(p.trim(), vars, telemetry));
    if (resolved.every(r => typeof r === "number")) {
      return String((resolved as number[]).reduce((a, b) => a + b, 0));
    }
    return resolved.map(r => String(r)).join("");
  }

  return String(resolveAtom(trimmed, vars, telemetry));
}

export function resolveQmlNumber(
  expr: string | undefined,
  vars: Record<string, string | number | boolean>,
  telemetry: QmlTelemetryContext,
  fallback: number,
): number {
  const val = Number(resolveQmlValue(expr, vars, telemetry));
  return Number.isFinite(val) ? val : fallback;
}

export function resolveQmlBoolean(
  expr: string | undefined,
  vars: Record<string, string | number | boolean>,
  telemetry: QmlTelemetryContext,
  fallback: boolean,
): boolean {
  if (expr === undefined) return fallback;
  const val = resolveQmlValue(expr, vars, telemetry).trim().toLowerCase();
  if (val === "true" || val === "1") return true;
  if (val === "false" || val === "0") return false;
  return fallback;
}

export function resolveQmlModel(expr: string | undefined): string[] {
  if (!expr) return [];
  const trimmed = expr.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return splitTopLevel(trimmed.slice(1, -1), ",")
      .map(s => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return [];
}

function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let inStr: string | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inStr) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (paren === 0 && bracket === 0 && ch === sep) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function resolveAtom(
  token: string,
  vars: Record<string, string | number | boolean>,
  telemetry: QmlTelemetryContext,
): string | number | boolean {
  if (!token) return "";
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    return token.slice(1, -1);
  }
  if (token === "true") return true;
  if (token === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);

  // Check `.toFixed(n)` suffix
  const fixedMatch = token.match(/^(.+)\.toFixed\((\d+)\)$/);
  if (fixedMatch) {
    const num = Number(resolveAtom(fixedMatch[1].trim(), vars, telemetry));
    return Number.isFinite(num) ? num.toFixed(Number(fixedMatch[2])) : "0";
  }

  // Known telemetry shortcuts (both `val.v_in`, `telemetry.v_in`, or direct `v_in`)
  const key = token.replace(/^(?:val|values|telemetry|VescIf)\./, "");
  const telMap: Record<string, string | number | undefined> = {
    v_in: telemetry.v_in,
    voltage: telemetry.v_in,
    current_motor: telemetry.current_motor,
    current_in: telemetry.current_in,
    rpm: telemetry.rpm,
    erpm: telemetry.rpm,
    temp_mos: telemetry.temp_mos,
    temp_fet: telemetry.temp_mos,
    temp_motor: telemetry.temp_motor,
    duty_now: telemetry.duty_now,
    battery_level: telemetry.battery_level,
    speed: telemetry.speed,
    watt_hours: telemetry.watt_hours,
    amp_hours: telemetry.amp_hours,
    fault_str: telemetry.fault_str,
    hardware: telemetry.hardware,
    firmware: telemetry.firmware,
  };
  if (key in telMap && telMap[key] !== undefined) {
    return telMap[key]!;
  }
  if (token in vars) return vars[token];
  if (key in vars) return vars[key];
  return token;
}

export type QmlCommandInvocation =
  | { kind: "terminal"; command: string }
  | { kind: "lisp_repl"; expression: string }
  | { kind: "status"; message: string }
  | { kind: "duty"; value: number }
  | { kind: "current"; value: number }
  | { kind: "assign"; key: string; value: string };

export function parseQmlHandler(handlerCode: string): QmlCommandInvocation[] {
  const actions: QmlCommandInvocation[] = [];
  const statements = handlerCode.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    const term = stmt.match(/sendTerminalCmd\(\s*["']([^"']+)["']\s*\)/);
    if (term) { actions.push({ kind: "terminal", command: term[1] }); continue; }
    const repl = stmt.match(/(?:lispSendReplCmd|sendLispReplCmd)\(\s*["']([^"']+)["']\s*\)/);
    if (repl) { actions.push({ kind: "lisp_repl", expression: repl[1] }); continue; }
    const status = stmt.match(/emitStatusMessage\(\s*["']([^"']+)["']/);
    if (status) { actions.push({ kind: "status", message: status[1] }); continue; }
    const duty = stmt.match(/setDutyCycle\(\s*([-+]?\d+(?:\.\d+)?)\s*\)/);
    if (duty) { actions.push({ kind: "duty", value: Number(duty[1]) }); continue; }
    const curr = stmt.match(/setCurrent\(\s*([-+]?\d+(?:\.\d+)?)\s*\)/);
    if (curr) { actions.push({ kind: "current", value: Number(curr[1]) }); continue; }
    const assign = stmt.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.+)$/);
    if (assign) { actions.push({ kind: "assign", key: assign[1], value: assign[2].trim() }); }
  }
  return actions;
}
