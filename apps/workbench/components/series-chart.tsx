"use client";

import { useEffect, useRef } from "react";
import type { LogPoint } from "@/lib/workspace";

type Series = {
  points: LogPoint[];
  start: number;
  end: number;
  leftLabel: string;
  rightLabel: string;
  cursor?: number;
};

function drawSeries(element: HTMLCanvasElement, context: CanvasRenderingContext2D, series: Series) {
  const { points, start, end, leftLabel, rightLabel, cursor } = series;
  const width = element.clientWidth;
  const height = element.clientHeight;
  if (width <= 64 || height <= 42) return;

  const scale = Math.min(devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (element.width !== pixelWidth) element.width = pixelWidth;
  if (element.height !== pixelHeight) element.height = pixelHeight;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);

  const style = getComputedStyle(element);
  const gridLeft = 54;
  const gridRight = width - 10;
  const gridTop = 13;
  const gridBottom = height - 23;
  const duration = Math.max(end - start, 1e-6);
  let low = points[0]?.value ?? 0;
  let high = points[0]?.value ?? 1;
  for (const { value } of points) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const pad = Math.max((high - low) * 0.1, 0.1);
  const min = low - pad;
  const max = high + pad;
  context.font = "11px Inter Variable, sans-serif";
  context.fillStyle = style.getPropertyValue("--muted-foreground");
  context.strokeStyle = style.getPropertyValue("--border");
  context.lineWidth = 1;
  context.textAlign = "right";
  context.beginPath();
  for (let tick = 0; tick <= 4; tick++) {
    const y = gridTop + (gridBottom - gridTop) * tick / 4;
    context.moveTo(gridLeft, y);
    context.lineTo(gridRight, y);
    context.fillText(String(Number((max - (max - min) * tick / 4).toFixed(2))), gridLeft - 8, y + 4, gridLeft - 11);
  }
  for (let tick = 0; tick <= 8; tick++) {
    const x = gridLeft + (gridRight - gridLeft) * tick / 8;
    context.moveTo(x, gridTop);
    context.lineTo(x, gridBottom);
  }
  context.stroke();
  context.textAlign = "left";
  context.fillText(leftLabel, gridLeft, height - 4);
  context.textAlign = "right";
  context.fillText(rightLabel, gridRight, height - 4);
  if (points.length === 0) return;

  context.save();
  context.beginPath();
  context.rect(gridLeft - 2, gridTop, gridRight - gridLeft + 5, gridBottom - gridTop);
  context.clip();
  const trace = new Path2D();
  let first = 0;
  let last = 0;
  let lastY = 0;
  points.forEach(({ elapsed, value }, index) => {
    last = gridLeft + (gridRight - gridLeft) * (elapsed - start) / duration;
    lastY = gridBottom - (gridBottom - gridTop) * (value - min) / (max - min);
    if (index === 0) {
      first = last;
      trace.moveTo(last, lastY);
    } else {
      trace.lineTo(last, lastY);
    }
  });
  const primary = style.getPropertyValue("--primary");
  if (points.length > 1) {
    const area = new Path2D(trace);
    area.lineTo(last, gridBottom);
    area.lineTo(first, gridBottom);
    area.closePath();
    const fill = context.createLinearGradient(0, gridTop, 0, gridBottom);
    fill.addColorStop(0, "#ffffff28");
    fill.addColorStop(1, "#ffffff03");
    context.fillStyle = fill;
    context.fill(area);
    context.strokeStyle = primary;
    context.lineWidth = 1.65;
    context.lineJoin = "round";
    context.lineCap = "round";
    context.stroke(trace);
  }
  context.beginPath();
  context.arc(last, lastY, 2.5, 0, Math.PI * 2);
  context.fillStyle = primary;
  context.fill();
  if (cursor !== undefined) {
    const x = gridLeft + (gridRight - gridLeft) * (cursor - start) / duration;
    context.beginPath();
    context.moveTo(x, gridTop);
    context.lineTo(x, gridBottom);
    context.strokeStyle = primary;
    context.globalAlpha = 0.65;
    context.lineWidth = 1;
    context.setLineDash([4, 3]);
    context.stroke();
  }
  context.restore();
}

export function SeriesChart({ points, start, end, leftLabel, rightLabel, cursor, label, compact }: Series & { label: string; compact?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const data = useRef<Series>({ points, start, end, leftLabel, rightLabel, cursor });
  const schedule = useRef<() => void>(() => undefined);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let frame = 0;
    const requestDraw = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        drawSeries(element, context, data.current);
      });
    };
    const observer = new ResizeObserver(requestDraw);
    observer.observe(element);
    schedule.current = requestDraw;
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      schedule.current = () => undefined;
    };
  }, []);

  useEffect(() => {
    data.current = { points, start, end, leftLabel, rightLabel, cursor };
    schedule.current();
  }, [points, start, end, leftLabel, rightLabel, cursor]);

  return <canvas ref={canvas} role="img" aria-label={label} className={compact ? "h-[clamp(12rem,33dvh,30rem)] w-full" : "h-[clamp(15rem,42dvh,36rem)] w-full"} />;
}
