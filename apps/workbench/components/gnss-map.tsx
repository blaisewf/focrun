"use client";

import { useMemo, useState } from "react";
import { Compass, MapPin, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

export type GnssTrackPoint = {
  lat: number;
  lon: number;
  speed?: number | null;
  current?: number | null;
  altitude?: number | null;
  label?: string;
};

type Props = {
  points: GnssTrackPoint[];
  activeIndex?: number | null;
  onSelectPoint?: (index: number) => void;
  title?: string;
  height?: number;
};

function haversineMeters(a: GnssTrackPoint, b: GnssTrackPoint): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

function colorForRatio(ratio: number): string {
  const r = Math.max(0, Math.min(1, ratio));
  if (r < 0.5) {
    const t = r * 2;
    const red = Math.round(56 + t * 188);
    const green = Math.round(189 + t * 30);
    const blue = Math.round(248 - t * 170);
    return `rgb(${red}, ${green}, ${blue})`;
  }
  const t = (r - 0.5) * 2;
  const red = Math.round(244 - t * 5);
  const green = Math.round(219 - t * 151);
  const blue = Math.round(78 - t * 10);
  return `rgb(${red}, ${green}, ${blue})`;
}

export function GnssMap({ points, activeIndex = null, onSelectPoint, title = "GNSS Route Map", height = 280 }: Props) {
  const [zoom, setZoom] = useState(1);
  const [colorBy, setColorBy] = useState<"speed" | "current" | "altitude">("speed");

  const valid = useMemo(
    () => points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && (Math.abs(p.lat) > 0.0001 || Math.abs(p.lon) > 0.0001)),
    [points],
  );

  const stats = useMemo(() => {
    if (!valid.length) return null;
    const xs = valid.map(p => mercatorX(p.lon));
    const ys = valid.map(p => mercatorY(p.lat));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const span = Math.max(maxX - minX, maxY - minY, 1e-6);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    let distanceM = 0;
    for (let i = 1; i < valid.length; i += 1) {
      distanceM += haversineMeters(valid[i - 1], valid[i]);
    }

    const metricVals = valid.map(p => (colorBy === "speed" ? p.speed : colorBy === "current" ? p.current : p.altitude) ?? 0);
    const minM = Math.min(...metricVals);
    const maxM = Math.max(...metricVals);

    return { cx, cy, span, distanceM, minM, maxM, metricVals };
  }, [valid, colorBy]);

  if (!valid.length || !stats) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        No valid GPS coordinates found yet. Connect a controller with GNSS or open a log containing latitude and longitude columns.
      </div>
    );
  }

  const W = 640;
  const H = 300;
  const pad = 28;
  const scale = ((Math.min(W, H) - pad * 2) / stats.span) * zoom;
  const project = (p: GnssTrackPoint) => ({
    x: W / 2 + (mercatorX(p.lon) - stats.cx) * scale,
    y: H / 2 + (mercatorY(p.lat) - stats.cy) * scale,
  });

  const projected = valid.map(project);
  const clampedActive = activeIndex !== null && activeIndex >= 0 && activeIndex < valid.length ? activeIndex : valid.length - 1;
  const activePoint = valid[clampedActive];
  const activePos = projected[clampedActive];

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Compass className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          <span className="font-mono text-xs text-muted-foreground">
            {(stats.distanceM / 1000).toFixed(2)} km · {valid.length} fix{valid.length === 1 ? "" : "es"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(["speed", "current", "altitude"] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setColorBy(mode)}
              className={`studio-tab ${colorBy === mode ? "bg-accent text-foreground" : ""}`}
            >
              {mode === "speed" ? "Speed" : mode === "current" ? "Current" : "Altitude"}
            </button>
          ))}
          <button type="button" className="studio-button-subtle px-2.5" aria-label="Zoom in map" onClick={() => setZoom(z => Math.min(8, z * 1.4))}>
            <ZoomIn className="h-4 w-4" />
          </button>
          <button type="button" className="studio-button-subtle px-2.5" aria-label="Zoom out map" onClick={() => setZoom(z => Math.max(0.5, z / 1.4))}>
            <ZoomOut className="h-4 w-4" />
          </button>
          <button type="button" className="studio-button-subtle px-2.5" aria-label="Reset map zoom" onClick={() => setZoom(1)}>
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-background" style={{ height }}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full" role="img" aria-label={title}>
          {/* Local-first offline coordinate grid */}
          {[0.25, 0.5, 0.75].map(f => (
            <g key={f} stroke="rgba(255,255,255,0.06)" strokeWidth={1}>
              <line x1={W * f} y1={0} x2={W * f} y2={H} />
              <line x1={0} y1={H * f} x2={W} y2={H * f} />
            </g>
          ))}

          {/* Route segments color-coded by selected telemetry channel */}
          {projected.slice(1).map((pt, idx) => {
            const prev = projected[idx];
            const denom = stats.maxM - stats.minM || 1;
            const ratio = (stats.metricVals[idx + 1] - stats.minM) / denom;
            return (
              <line
                key={idx}
                x1={prev.x}
                y1={prev.y}
                x2={pt.x}
                y2={pt.y}
                stroke={colorForRatio(ratio)}
                strokeWidth={3}
                strokeLinecap="round"
                onClick={() => onSelectPoint?.(idx + 1)}
                className={onSelectPoint ? "cursor-pointer" : undefined}
              />
            );
          })}

          {/* Start marker */}
          <circle cx={projected[0].x} cy={projected[0].y} r={5} fill="#22c55e" stroke="#09090b" strokeWidth={2} />
          {/* End marker */}
          {projected.length > 1 && (
            <circle
              cx={projected[projected.length - 1].x}
              cy={projected[projected.length - 1].y}
              r={5}
              fill="#f97316"
              stroke="#09090b"
              strokeWidth={2}
            />
          )}
          {/* Active cursor marker */}
          {activePos && (
            <g>
              <circle cx={activePos.x} cy={activePos.y} r={9} fill="rgba(255,255,255,0.18)" />
              <circle cx={activePos.x} cy={activePos.y} r={4.5} fill="#ffffff" stroke="#09090b" strokeWidth={1.5} />
            </g>
          )}
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-mono text-foreground">
          <MapPin className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          {activePoint.lat.toFixed(6)}, {activePoint.lon.toFixed(6)}
          {activePoint.altitude != null ? ` · ${activePoint.altitude.toFixed(1)} m` : ""}
        </span>
        <span>
          Offline Web-Mercator projection · Green = start · Orange = finish
        </span>
      </div>
    </div>
  );
}
