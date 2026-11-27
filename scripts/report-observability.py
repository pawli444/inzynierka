"""Export real Prometheus series captured during the I-126 k6 smoke."""
import argparse
import datetime
import json
import pathlib
import shutil

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as dates

parser = argparse.ArgumentParser()
parser.add_argument("result", type=pathlib.Path)
parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path("testing/reports/i126"))
args = parser.parse_args()
report = json.loads(args.result.read_text())
assert len(report["targets"]) == 8 and report["grafanaServiceFrames"] == 8
assert report["grafanaDatasourceHealthy"] and report["externalProviderCalls"] == 0
output = args.output
output.mkdir(parents=True, exist_ok=True)
shutil.copyfile(args.result, output / "observability.json")
figure, axes = plt.subplots(2, 2, figsize=(15, 9))
start = datetime.datetime.fromtimestamp(report["measurementStartedAt"] / 1000, datetime.timezone.utc)
end = datetime.datetime.fromtimestamp(report["measurementEndedAt"] / 1000, datetime.timezone.utc)
selected = [(1, "HTTP [żądania/s]"), (3, "HTTP p95 [s] - estymacja z histogramu"),
            (5, "Odpowiedzi HTTP 4xx/5xx [%]"), (6, "Solver p95 [s] - czas ścienny próby")]
for axis, (index, title) in zip(axes.flat, selected):
    panel = report["series"][index]
    for series in panel["result"]:
        values = [(datetime.datetime.fromtimestamp(float(t), datetime.timezone.utc), float(v))
                  for t, v in series["values"]]
        # Inactive services remain in the raw data and availability panel, not as overlapping zero lines.
        if index in (1, 5) and not any(v != 0 and v == v for _, v in values):
            continue
        labels = series["metric"]
        label = labels.get("service", labels.get("algorithm", ""))
        if "model_variant" in labels:
            label += " / " + labels["model_variant"]
        axis.plot([t for t, _ in values], [v for _, v in values], marker=".", label=label)
    if not axis.lines:
        axis.text(.5, .5, "Brak niezerowych próbek w oknie", ha="center", transform=axis.transAxes)
    axis.axvspan(start, min(end, start + datetime.timedelta(seconds=30)), alpha=.08, color="grey")
    axis.set_xlim(start, end)
    axis.set_ylim(bottom=0)
    axis.set_title(title)
    axis.set_xlabel("UTC; szary obszar: rate 30 s obejmuje też przygotowanie fixture")
    axis.xaxis.set_major_formatter(dates.DateFormatter("%H:%M:%S", tz=datetime.timezone.utc))
    axis.grid(alpha=.2)
    if axis.lines:
        axis.legend(fontsize=7)
figure.suptitle("I-126 - rzeczywisty smoke k6 i metryki Prometheus; osiem usług dostępnych")
figure.tight_layout()
figure.savefig(output / "k6-observability.png", dpi=170)
figure.savefig(output / "k6-observability.svg")
plt.close(figure)
svg = output / "k6-observability.svg"
svg.write_text("\n".join(line.rstrip() for line in svg.read_text().splitlines()) + "\n")
print(json.dumps({"output": str(output), "targets": 8, "panels": report["panels"]}))
