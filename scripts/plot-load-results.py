"""Standalone endpoint latency plot; no response bodies or per-request traces."""
import json
import pathlib
import sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

directory = pathlib.Path(sys.argv[1])
summary = json.loads((directory / "summary.json").read_text())
metrics = summary.get("metrics", {})
rows = []
for name, metric in metrics.items():
    if name.startswith("endpoint_") and name.endswith("_ms"):
        values = metric.get("values", {})
        if "p(95)" in values:
            rows.append((name.removeprefix("endpoint_").removesuffix("_ms"), values["p(95)"]))
if not rows:
    raise ValueError("No endpoint latency metrics in k6 summary")
rows.sort(key=lambda row: row[1])
metadata = json.loads((directory / "metadata.json").read_text())
figure, axes = plt.subplots(1, 3, figsize=(14, 5), gridspec_kw={"width_ratios": [2, 1, 1]})
groups = [
    ("CRUD", [r for r in rows if r[0] not in ("login", "generate")], "#315e48", 500),
    ("Authentication", [r for r in rows if r[0] == "login"], "#9c823c", None),
    ("Plan generation", [r for r in rows if r[0] == "generate"], "#bc743a", 3000),
]
for axis, (title, selected, color, goal) in zip(axes, groups):
    axis.set_title(title)
    axis.set_xlabel("p95 duration [ms]")
    if not selected:
        axis.text(0.5, 0.5, "Not measured", ha="center", transform=axis.transAxes)
        continue
    axis.barh([r[0] for r in selected], [r[1] for r in selected], color=color)
    if goal is not None:
        label = f"Goal: {goal} ms" if title == "CRUD" else f"1 VU goal: {goal} ms"
        axis.axvline(goal, linestyle="--", color="#9b302d", label=label)
        axis.legend(fontsize=8)
    axis.grid(axis="x", alpha=0.2)
mode = "fixture verification" if metadata.get("verificationOnly") else metadata["scenario"]
figure.suptitle(f"k6 — {mode}; separate axes for different workloads")
figure.tight_layout()
figure.savefig(directory / "endpoint-p95.png", dpi=160)
figure.savefig(directory / "endpoint-p95.svg")
plt.close(figure)
print(json.dumps({"plot": str(directory / "endpoint-p95.png"), "endpoints": len(rows)}))
