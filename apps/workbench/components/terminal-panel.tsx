"use client";

import { ArrowDownToLine, Send, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WorkspaceHeading } from "@/components/workspace-heading";

type Entry = {
  id: number;
  time: string;
  command: string;
  output: string;
  error?: boolean;
};

const QUICK_COMMANDS = ["help", "version", "hw_status", "faults", "uptime", "can_devs", "foc_status", "mem", "threads", "ping"] as const;

export function TerminalPanel({ connected, source, busy, onSend, streamLines = [] }: {
  connected: boolean;
  source: string;
  busy: boolean;
  onSend: (command: string) => Promise<string>;
  streamLines?: { id: number; time: string; text: string }[];
}) {
  const [input, setInput] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [running, setRunning] = useState(false);
  const nextId = useRef(1);
  const outputEnd = useRef<HTMLDivElement>(null);

  async function execute(raw: string) {
    const command = raw.trim();
    if (!command || !connected || running || busy) return;
    setRunning(true);
    setInput("");
    setHistoryIndex(-1);
    setHistory(previous => (previous[0] === command ? previous : [command, ...previous.slice(0, 49)]));
    const time = new Date().toLocaleTimeString();
    try {
      const output = await onSend(command);
      setEntries(previous => [...previous.slice(-199), { id: nextId.current++, time, command, output }]);
    } catch (reason) {
      const output = reason instanceof Error ? reason.message : String(reason);
      setEntries(previous => [...previous.slice(-199), { id: nextId.current++, time, command, output, error: true }]);
    } finally {
      setRunning(false);
      setTimeout(() => outputEnd.current?.scrollIntoView({ block: "nearest" }), 0);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void execute(input);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowUp") {
      if (!history.length) return;
      event.preventDefault();
      const next = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(next);
      setInput(history[next]);
    } else if (event.key === "ArrowDown") {
      if (historyIndex < 0) return;
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setInput(next >= 0 ? history[next] : "");
    }
  }

  function exportTranscript() {
    if (!entries.length) return;
    const text = entries.map(entry => `[${entry.time}] > ${entry.command}\n${entry.output}`).join("\n\n") + "\n";
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "controller-terminal.log";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section aria-labelledby="terminal-title" className="space-y-4">
    <WorkspaceHeading id="terminal-title" title="VESC terminal" description="Send synchronous terminal commands and inspect firmware print output.">
      <Button type="button" variant="outline" size="sm" disabled={!entries.length} onClick={exportTranscript}>
        <ArrowDownToLine aria-hidden="true" />Export log
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!entries.length} onClick={() => setEntries([])}>
        <Trash2 aria-hidden="true" />Clear
      </Button>
    </WorkspaceHeading>
    <div className="studio-status-bar">
      <span className="text-muted-foreground">Target: <strong className="text-foreground">{connected ? source : "Not connected"}</strong></span>
      <span className="text-muted-foreground">COMM_TERMINAL_CMD_SYNC{streamLines.length ? ` · ${streamLines.length} live print${streamLines.length === 1 ? "" : "s"}` : ""}</span>
    </div>
    {streamLines.length > 0 ? (
      <div className="rounded-lg border border-border bg-card p-3">
        <div className="mb-1.5 text-xs font-medium text-muted-foreground">Live COMM_PRINT stream</div>
        <div className="max-h-32 overflow-auto font-mono text-xs text-foreground">
          {streamLines.map(line => (
            <div key={line.id}><span className="text-muted-foreground">[{line.time}] </span>{line.text}</div>
          ))}
        </div>
      </div>
    ) : null}
    <div className="flex flex-wrap gap-2 rounded-lg border border-border bg-card p-3.5" role="group" aria-label="Common terminal commands">
      {QUICK_COMMANDS.map(cmd => (
        <Button key={cmd} type="button" variant="outline" size="sm" disabled={!connected || running || busy}
          onClick={() => void execute(cmd)}>{cmd}</Button>
      ))}
    </div>
    <div aria-label="Terminal output" aria-live="polite" className="max-h-96 min-h-60 overflow-auto rounded-lg border border-border bg-background p-4 font-mono text-sm">
      {entries.length ? <div className="space-y-3">
        {entries.map(entry => (
          <div key={entry.id} className="space-y-1 border-b border-border pb-3 last:border-b-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">&gt; {entry.command}</span>
              <span>{entry.time}</span>
            </div>
            <pre className={"whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed " + (entry.error ? "text-destructive" : "text-muted-foreground")}>{entry.output}</pre>
          </div>
        ))}
      </div> : <p className="text-sm text-muted-foreground">{connected ? "Run help or hw_status to inspect the controller." : "Connect a controller to use the VESC terminal."}</p>}
      <div ref={outputEnd} />
    </div>
    <form className="flex flex-wrap items-center gap-2" onSubmit={handleSubmit}>
      <label htmlFor="terminal-command-input" className="sr-only">Terminal command</label>
      <Input id="terminal-command-input" className="min-w-0 flex-1" value={input} disabled={!connected || running || busy}
        autoComplete="off" autoCapitalize="off" spellCheck={false}
        placeholder="Enter command (e.g. help, hw_status, faults)"
        onChange={event => setInput(event.currentTarget.value)} onKeyDown={handleKeyDown} />
      <Button type="submit" disabled={!connected || running || busy || !input.trim()}>
        <Send aria-hidden="true" />Send command
      </Button>
    </form>
  </section>;
}
