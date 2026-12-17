import type { SerializedMetric } from "@/server/services/reports";

export function MetricCell({ metric, big }: { metric?: SerializedMetric; big?: boolean }) {
  const title = metric?.warnings.join(" ") || undefined;
  if (!metric || metric.value === null) {
    return big ? <div className="value na" title={title}>—</div> : <span className="muted" title={title}>—</span>;
  }
  const text = `${metric.value}%`;
  const partial = metric.status === "partial";
  if (big) {
    return (
      <div className="value" title={title}>
        {text}
        {partial && <span className="pill warn" style={{ marginLeft: 8, verticalAlign: "middle" }}>Partial</span>}
      </div>
    );
  }
  return <span title={title}>{text}{partial ? "*" : ""}</span>;
}
