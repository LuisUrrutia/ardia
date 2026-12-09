import type { RangeKey } from "./range";

export type MetricUnit = "count" | "ms" | "mb" | "pct" | "hours" | "minutes" | "per_s";

export type CorrelationMetricId =
  | "tabs"
  | "total_mb"
  | "gpu_mb"
  | "browser_cpu_pct"
  | "wakeups_per_s"
  | "uptime_hours"
  | "renderer_processes"
  | "warm_launch_ms"
  | "omnibox_p50_ms"
  | "omnibox_p95_ms"
  | "profile_switch_ms"
  | "tab_switch_p95_ms"
  | "new_tab_p95_ms"
  | "nav_fcp_p95_ms"
  | "session_minutes"
  | "freeze_ms"
  | "active_days"
  | "crashes"
  | "freezes"
  | "command_bar_opens"
  | "split_views";

export type CorrelationMetricDef = {
  id: CorrelationMetricId;
  label: string;
  shortLabel: string;
  group: "Resources" | "Latency" | "Reliability" | "Engagement";
  unit: MetricUnit;
  event: string;
  description: string;
};

export const CORRELATION_METRICS: readonly CorrelationMetricDef[] = [
  { id: "tabs", label: "Open tabs", shortLabel: "Tabs", group: "Resources", unit: "count", event: "perf_memory", description: "Open tabs recorded during memory samples" },
  { id: "total_mb", label: "Total memory (MB)", shortLabel: "Memory", group: "Resources", unit: "mb", event: "perf_memory", description: "Total resident memory across all Ardia processes" },
  { id: "gpu_mb", label: "GPU memory (MB)", shortLabel: "GPU MB", group: "Resources", unit: "mb", event: "perf_memory", description: "GPU process memory footprint" },
  { id: "browser_cpu_pct", label: "Main process CPU (%)", shortLabel: "CPU %", group: "Resources", unit: "pct", event: "perf_memory", description: "Main browser process CPU share over the hour" },
  { id: "wakeups_per_s", label: "Main wakeups / sec", shortLabel: "Wakeups/s", group: "Resources", unit: "per_s", event: "perf_memory", description: "Main process idle wake-ups per second" },
  { id: "uptime_hours", label: "Session uptime (hrs)", shortLabel: "Uptime", group: "Resources", unit: "hours", event: "perf_memory", description: "Hours since browser launch at sample time" },
  { id: "renderer_processes", label: "Renderer processes", shortLabel: "Renderers", group: "Resources", unit: "count", event: "perf_memory", description: "Active Chromium renderer process count" },
  { id: "warm_launch_ms", label: "Warm launch (ms)", shortLabel: "Launch", group: "Latency", unit: "ms", event: "perf_launch", description: "Time to usable window on warm launches" },
  { id: "omnibox_p50_ms", label: "Omnibox p50 (ms)", shortLabel: "Omnibox p50", group: "Latency", unit: "ms", event: "perf_omnibox", description: "Per-session median omnibox latency" },
  { id: "omnibox_p95_ms", label: "Omnibox p95 (ms)", shortLabel: "Omnibox p95", group: "Latency", unit: "ms", event: "perf_omnibox", description: "Per-session p95 omnibox latency" },
  { id: "profile_switch_ms", label: "Profile switch (ms)", shortLabel: "Switch", group: "Latency", unit: "ms", event: "profile_switched", description: "Duration to switch between profiles" },
  { id: "tab_switch_p95_ms", label: "Tab switch p95 (ms)", shortLabel: "Tab switch", group: "Latency", unit: "ms", event: "perf_journeys", description: "Journey J3 tab switch total p95" },
  { id: "new_tab_p95_ms", label: "New tab typeable p95 (ms)", shortLabel: "New tab", group: "Latency", unit: "ms", event: "perf_journeys", description: "Journey J2 new tab to typeable p95" },
  { id: "nav_fcp_p95_ms", label: "Navigation FCP p95 (ms)", shortLabel: "Nav FCP", group: "Latency", unit: "ms", event: "perf_journeys", description: "Journey J4 navigation to first contentful paint p95" },
  { id: "session_minutes", label: "Session length (min)", shortLabel: "Session", group: "Engagement", unit: "minutes", event: "app_session_ended", description: "Duration of completed browser sessions" },
  { id: "freeze_ms", label: "Freeze duration (ms)", shortLabel: "Freeze ms", group: "Reliability", unit: "ms", event: "app_freeze", description: "Median main-thread freeze duration" },
  { id: "active_days", label: "Active days in window", shortLabel: "Active days", group: "Engagement", unit: "count", event: "app_launched", description: "Distinct UTC days a user was active" },
  { id: "crashes", label: "Crashes per user", shortLabel: "Crashes", group: "Reliability", unit: "count", event: "$exception", description: "Native crashes experienced by the user" },
  { id: "freezes", label: "Freezes per user", shortLabel: "Freezes", group: "Reliability", unit: "count", event: "app_freeze", description: "App freezes recorded for the user" },
  { id: "command_bar_opens", label: "Command bar opens", shortLabel: "Cmd bar", group: "Engagement", unit: "count", event: "command_bar_opened", description: "Command bar invocations per user" },
  { id: "split_views", label: "Split views opened", shortLabel: "Split views", group: "Engagement", unit: "count", event: "split_view_opened", description: "Split view sessions opened per user" },
] as const;

export type SegmentId = "none" | "channel" | "arch" | "os_major" | "version";

export const CORRELATION_SEGMENTS: readonly { id: SegmentId; label: string }[] = [
  { id: "none", label: "All users" },
  { id: "channel", label: "Channel (Stable vs Nightly)" },
  { id: "arch", label: "Chip (Apple Silicon vs Intel)" },
  { id: "os_major", label: "OS version" },
  { id: "version", label: "Top app versions" },
] as const;

export type CohortOutcomeId = "retained_2d" | "retained_4d" | "had_crash" | "had_freeze" | "long_session" | "updated";

export const COHORT_OUTCOMES: readonly { id: CohortOutcomeId; label: string; description: string; goodWhenHigh: boolean }[] = [
  { id: "retained_2d", label: "Returned 2+ days", description: "Users active on at least 2 distinct days in the range", goodWhenHigh: true },
  { id: "retained_4d", label: "Habitual (4+ active days)", description: "Users active on 4 or more distinct days in the range", goodWhenHigh: true },
  { id: "long_session", label: "Deep session (30m+)", description: "Users with at least one session lasting 30+ minutes", goodWhenHigh: true },
  { id: "updated", label: "Updated version", description: "Users who completed an in-app update during the range", goodWhenHigh: true },
  { id: "had_freeze", label: "Experienced freeze", description: "Users who hit at least one app_freeze event", goodWhenHigh: false },
  { id: "had_crash", label: "Experienced crash", description: "Users who experienced a native crash", goodWhenHigh: false },
] as const;

const RETENTION_DAYS: Partial<Record<CohortOutcomeId, number>> = { retained_2d: 2, retained_4d: 4 };
export const RETENTION_SLACK_DAYS = 3;

export function cohortRetentionRule(outcome: CohortOutcomeId, windowMs: number): { retentionDays: number | undefined; tooShort: boolean } {
  const retentionDays = RETENTION_DAYS[outcome];
  if (retentionDays === undefined) return { retentionDays, tooShort: false };
  return { retentionDays, tooShort: Math.floor(windowMs / 86_400_000) < retentionDays + RETENTION_SLACK_DAYS };
}

export type TimeSeriesMetricId =
  | "dau"
  | "new_installs"
  | "site_visitors"
  | "site_mac_visitors"
  | "downloads"
  | "crashes"
  | "freezes"
  | "unclean_exits"
  | "warm_launch_p50"
  | "memory_p50"
  | "cpu_p50"
  | "tab_switch_p95";

export const TIMESERIES_METRICS: readonly { id: TimeSeriesMetricId; label: string; unit: MetricUnit; group: string }[] = [
  { id: "dau", label: "Daily active copies", unit: "count", group: "Growth" },
  { id: "new_installs", label: "New installs", unit: "count", group: "Growth" },
  { id: "site_visitors", label: "Site visitors", unit: "count", group: "Site" },
  { id: "site_mac_visitors", label: "Mac site visitors", unit: "count", group: "Site" },
  { id: "downloads", label: "Download clicks", unit: "count", group: "Site" },
  { id: "crashes", label: "Native crashes", unit: "count", group: "Reliability" },
  { id: "freezes", label: "App freezes", unit: "count", group: "Reliability" },
  { id: "unclean_exits", label: "Unclean exits", unit: "count", group: "Reliability" },
  { id: "warm_launch_p50", label: "Warm launch p50 (ms)", unit: "ms", group: "Performance" },
  { id: "memory_p50", label: "Memory p50 (MB)", unit: "mb", group: "Performance" },
  { id: "cpu_p50", label: "Main CPU p50 (%)", unit: "pct", group: "Performance" },
  { id: "tab_switch_p95", label: "Tab switch p95 (ms)", unit: "ms", group: "Performance" },
] as const;

export type CorrelationPreset = {
  id: string;
  title: string;
  subtitle: string;
  mode: "scatter" | "cohorts" | "timeseries";
  x?: CorrelationMetricId;
  y?: CorrelationMetricId;
  segment?: SegmentId;
  outcome?: CohortOutcomeId;
  left?: TimeSeriesMetricId;
  right?: TimeSeriesMetricId;
};

export const CORRELATION_PRESETS: readonly CorrelationPreset[] = [
  { id: "tabs-memory", title: "Open tabs × Memory", subtitle: "How resident RAM scales with open tabs across channels", mode: "scatter", x: "tabs", y: "total_mb", segment: "channel" },
  { id: "tabs-cpu", title: "Open tabs × Main CPU", subtitle: "Does tab load drive background CPU usage?", mode: "scatter", x: "tabs", y: "browser_cpu_pct", segment: "arch" },
  { id: "uptime-memory", title: "Uptime × Memory growth", subtitle: "Detect memory leaks across multi-hour sessions", mode: "scatter", x: "uptime_hours", y: "total_mb", segment: "channel" },
  { id: "tabs-freezes", title: "Open tabs × Freezes", subtitle: "Do heavy-tab users hit more UI freezes?", mode: "scatter", x: "tabs", y: "freezes", segment: "channel" },
  { id: "features-retention", title: "Features × Retention lift", subtitle: "Which behaviors predict returning 2+ days?", mode: "cohorts", outcome: "retained_2d" },
  { id: "features-freezes", title: "Behaviors × Freezes", subtitle: "Which workflows correlate with freezes?", mode: "cohorts", outcome: "had_freeze" },
  { id: "visitors-installs", title: "Mac visitors × New installs", subtitle: "Site traffic to install lag correlation", mode: "timeseries", left: "site_mac_visitors", right: "new_installs" },
  { id: "dau-freezes", title: "DAU × App freezes", subtitle: "Compare daily freezes against active usage", mode: "timeseries", left: "dau", right: "freezes" },
] as const;

export function metricDef(id: string): CorrelationMetricDef {
  return CORRELATION_METRICS.find((m) => m.id === id) ?? CORRELATION_METRICS[0]!;
}

export function tsMetricDef(id: string) {
  return TIMESERIES_METRICS.find((m) => m.id === id) ?? TIMESERIES_METRICS[0]!;
}

export function interpretCorrelation(r: number | null, n: number): { strength: string; direction: "positive" | "negative" | "neutral"; summary: string } {
  if (r === null || !Number.isFinite(r) || n < 10) {
    return { strength: "Insufficient data", direction: "neutral", summary: `Need at least 10 paired observations (currently ${n}).` };
  }
  const abs = Math.abs(r);
  const direction = r > 0.08 ? "positive" : r < -0.08 ? "negative" : "neutral";
  if (abs >= 0.7) return { strength: direction === "positive" ? "Strong positive" : "Strong inverse", direction, summary: `High linear relationship (r = ${r.toFixed(2)}, R² = ${(r * r * 100).toFixed(0)}%).` };
  if (abs >= 0.4) return { strength: direction === "positive" ? "Moderate positive" : "Moderate inverse", direction, summary: `Clear directional trend (r = ${r.toFixed(2)}, R² = ${(r * r * 100).toFixed(0)}%).` };
  if (abs >= 0.2) return { strength: direction === "positive" ? "Mild positive" : "Mild inverse", direction, summary: `Noticeable signal with variance across users (r = ${r.toFixed(2)}).` };
  return { strength: "Weak / independent", direction: "neutral", summary: `Little linear correlation across ${n.toLocaleString("en-US")} samples (r = ${r.toFixed(2)}).` };
}

export function pearson(xs: readonly (number | null)[], ys: readonly (number | null)[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined || y === undefined || x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
    count++;
  }
  if (count < 3) return null;
  const num = count * sxy - sx * sy;
  const den = Math.sqrt((count * sxx - sx * sx) * (count * syy - sy * sy));
  if (!Number.isFinite(den) || den <= 0) return null;
  return Math.max(-1, Math.min(1, num / den));
}

export function alignDailySeries(days: readonly number[], values: ReadonlyMap<number, number>, missingDayIsZero: boolean): (number | null)[] {
  let first = Infinity;
  for (const day of values.keys()) first = Math.min(first, day);
  return days.map((day) => {
    const value = values.get(day);
    if (value !== undefined) return value;
    return missingDayIsZero && day >= first ? 0 : null;
  });
}

const UNIT_SUFFIX: Record<MetricUnit, string> = { count: "", ms: " ms", mb: " MB", pct: "%", hours: " h", minutes: " m", per_s: "/s" };

export function formatSlope(value: number | null | undefined, unit: MetricUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  const sign = value >= 0 ? "+" : "−";
  const abs = Math.abs(value);
  if (abs >= 10) return `${sign}${formatMetricValue(abs, unit)}`;
  if (abs === 0) return `+0${UNIT_SUFFIX[unit]}`;
  return `${sign}${Number(abs.toPrecision(2))}${UNIT_SUFFIX[unit]}`;
}

export function formatMetricValue(value: number | null | undefined, unit: MetricUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  if (unit === "ms") return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
  if (unit === "mb") return value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`;
  if (unit === "pct") return `${value.toFixed(1)}%`;
  if (unit === "hours") return `${value.toFixed(1)} h`;
  if (unit === "minutes") return value >= 60 ? `${(value / 60).toFixed(1)} h` : `${Math.round(value)} m`;
  if (unit === "per_s") return `${value.toFixed(1)}/s`;
  return value >= 100 ? Math.round(value).toLocaleString("en-US") : Number(value.toFixed(1)).toLocaleString("en-US");
}

export type ScatterCorrelationRequest = { range: RangeKey; x: CorrelationMetricId; y: CorrelationMetricId; segment: SegmentId };
export type CohortCorrelationRequest = { range: RangeKey; outcome: CohortOutcomeId };
export type TimeSeriesCorrelationRequest = { range: RangeKey; left: TimeSeriesMetricId; right: TimeSeriesMetricId };
