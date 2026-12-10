"use client";

import { useEffect, useRef } from "react";
import type { LogPoint } from "@/lib/workspace";

export function SeriesChart({ points, start, end, leftLabel, rightLabel, label }: {
  points: LogPoint[];
  start: number;
  end: number;
  leftLabel: string;
  rightLabel: string;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let frame = 0;
    function draw() {
      if (!element || !context) return;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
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
      const values = points.map(({ value }) => value);
      const low = values.length ? Math.min(...values) : 0;
      const high = values.length ? Math.max(...values) : 1;
      const pad = Math.max((high - low) * 0.1, 0.1);
      const min = low - pad;
      const max = high + pad;
      context.font = "11px Inter Variable, sans-serif";
      context.fillStyle = style.getPropertyValue("--muted-foreground");
      context.strokeStyle = style.getPropertyValue("--border");
      context.lineWidth = 1;
      context.textAlign = "right";
      for (let tick = 0; tick <= 4; tick++) {
        const y = gridTop + (gridBottom - gridTop) * tick / 4;
        context.beginPath();
        context.moveTo(gridLeft, y);
        context.lineTo(gridRight, y);
        context.stroke();
        context.fillText(String(Number((max - (max - min) * tick / 4).toFixed(2))), gridLeft - 8, y + 4);
      }
      context.textAlign = "left";
      context.fillText(leftLabel, gridLeft, height - 4);
      context.textAlign = "right";
      context.fillText(rightLabel, gridRight, height - 4);
      context.strokeStyle = style.getPropertyValue("--primary");
      context.lineWidth = 2;
      context.lineJoin = "round";
      context.beginPath();
      points.forEach(({ elapsed, value }, index) => {
        const x = gridLeft + (gridRight - gridLeft) * (elapsed - start) / duration;
        const y = gridBottom - (gridBottom - gridTop) * (value - min) / (max - min);
        if (!index) context.moveTo(x, y);
        else context.lineTo(x, y);
        if (points.length === 1) context.lineTo(x + 2, y);
      });
      context.stroke();
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    schedule();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [points, start, end, leftLabel, rightLabel]);

  return <canvas ref={canvas} role="img" aria-label={label} className="h-[clamp(15rem,42dvh,36rem)] w-full" />;
}
