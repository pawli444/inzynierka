"""Render I-037 figures from validated report-data.json (no CSV parsing here)."""

import json
import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
from PIL import Image

DPI = 320
ALGORITHMS = ["MILP", "GENETIC", "GREEDY"]
LABELS = {"MILP": "MILP", "GENETIC": "GA", "GREEDY": "Greedy"}
COLORS = {"MILP": "#0072B2", "GENETIC": "#D55E00", "GREEDY": "#009E73"}
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "axes.spines.top": False, "axes.spines.right": False})


def facets(scenarios, title, subtitle):
    columns = min(2, len(scenarios))
    rows = math.ceil(len(scenarios) / columns)
    fig, axes = plt.subplots(rows, columns, figsize=(11, rows * 2.8 + 1), squeeze=False)
    axes = list(axes.flat)
    for ax, scenario in zip(axes, scenarios):
        ax.set_title(scenario, loc="left", fontweight="bold")
        ax.grid(axis="y", alpha=0.2)
        ax.set_axisbelow(True)
        ax.ticklabel_format(axis="y", useOffset=False)
    for ax in axes[len(scenarios):]:
        ax.set_visible(False)
    fig.suptitle(title, fontsize=15, y=0.995)
    fig.text(0.5, 0.006, subtitle, ha="center", fontsize=9)
    return fig, axes


def report_title(report, title):
    prefix = "PILOT · " if report["cohort"]["purpose"] != "final" else ""
    return f"{prefix}{title} · limit {report['cohort']['timeLimitMs'] / 1000:g} s"


def save(fig, out, filename, artifacts):
    fig.tight_layout(rect=(0, 0.035, 1, 0.955))
    filename_path = out / filename
    fig.savefig(filename_path, dpi=DPI, bbox_inches="tight", metadata={"Description": "NutriPlan I-037; descriptive benchmark report"})
    plt.close(fig)
    with Image.open(filename_path) as img:
        artifacts.append({"file": filename, "width": img.width, "height": img.height, "dpi": list(img.info["dpi"])})


def boxplots(report, out, field, ylabel, title, filename, artifacts):
    scenarios = list(dict.fromkeys(group["scenario"] for group in report["groups"]))
    quality = field != "times"
    subtitle = "Tylko poprawne plany; puste grupy nie są zerami." if quality else "Czas wewnątrz workera, bez I/O; czasy zewnętrzne poza agregacją."
    fig, axes = facets(scenarios, report_title(report, title), subtitle + " Wąsy: 1,5 IQR; punkty: obserwacje odstające.")
    for ax, scenario in zip(axes, scenarios):
        selected = {group["algorithm"]: group for group in report["groups"] if group["scenario"] == scenario}
        for index, algorithm in enumerate(ALGORITHMS, 1):
            values = selected[algorithm][field]
            if not values:
                continue
            artists = ax.boxplot([values], positions=[index], widths=0.5, patch_artist=True, manage_ticks=False,
                                 medianprops={"color": "black"}, flierprops={"markersize": 3})
            artists["boxes"][0].set_facecolor(COLORS[algorithm])
            artists["boxes"][0].set_alpha(0.65)
        ax.set_xlim(0.4, 3.6)
        ax.set_xticks([1, 2, 3], [f"{LABELS[algorithm]}\nn={len(selected[algorithm][field])}" for algorithm in ALGORITHMS])
        ax.set_xlabel("Metoda / liczba pomiarów")
        ax.set_ylabel(ylabel)
        if not any(selected[algorithm][field] for algorithm in ALGORITHMS):
            ax.text(0.5, 0.5, "Brak poprawnych planów", transform=ax.transAxes, ha="center")
    fig.legend(handles=[Patch(facecolor=COLORS[a], label=LABELS[a], alpha=0.65) for a in ALGORITHMS], loc="upper center", bbox_to_anchor=(0.5, 0.97), ncol=3, frameon=False)
    save(fig, out, filename, artifacts)


def convergence(report, out, artifacts):
    scenarios = [series["scenario"] for series in report["convergence"]]
    if not scenarios:
        scenarios = ["GA"]
    fig, axes = facets(scenarios, report_title(report, "Zbieżność GA — najlepszy i średni fitness"),
                       "Średnie po instancjach; bez przedłużania zakończonych prób. Liczebności przy generacji: report-data.json.")
    by_scenario = {series["scenario"]: series["points"] for series in report["convergence"]}
    for ax, scenario in zip(axes, scenarios):
        points = by_scenario.get(scenario, [])
        ax.set_xlabel("Generacja [1]")
        ax.set_ylabel("Fitness 1 / (1 + Z + kara) [1]")
        if not points:
            ax.text(0.5, 0.5, "Brak historii GA\n(np. precheck lub brak prób)", transform=ax.transAxes, ha="center", va="center")
            continue
        generations = [point["generation"] for point in points]
        ax.plot(generations, [point["bestFitness"] if point["bestFitness"] is not None else math.nan for point in points], color="#0072B2", label="Najlepszy fitness")
        ax.plot(generations, [point["averageFitness"] for point in points], color="#D55E00", linestyle="--", label="Średni fitness")
        if any(point["bestFitness"] is None for point in points):
            ax.text(0.02, 0.05, "Starsze dane: brak części bestFitness", transform=ax.transAxes, fontsize=8)
        first, last = points[0], points[-1]
        ax.set_title(f"{scenario} · próby {first['runs']} → {last['runs']}, instancje {first['instances']} → {last['instances']}", loc="left", fontsize=10)
    fig.legend(handles=[Line2D([], [], color="#0072B2", label="Najlepszy fitness"), Line2D([], [], color="#D55E00", linestyle="--", label="Średni fitness")], loc="upper center", bbox_to_anchor=(0.5, 0.97), ncol=2, frameon=False)
    save(fig, out, "03-convergence.png", artifacts)


def scalability(report, out, artifacts):
    fig, axes = plt.subplots(1, 3, figsize=(13, 4.8), squeeze=False)
    groups = [group for group in report["groups"] if group["scenario"] != "S8" and group["time"]["n"]]
    scenarios = list(dict.fromkeys(group["scenario"] for group in groups))
    markers = dict(zip(scenarios, ["o", "s", "^", "v", "D", "P", "X", "<", ">", "*"]))
    for ax, algorithm in zip(axes.flat, ALGORITHMS):
        for group in groups:
            if group["algorithm"] != algorithm:
                continue
            ax.scatter(group["menuSize"], group["time"]["median"], color=COLORS[algorithm], marker=markers[group["scenario"]], s=65, alpha=0.75)
        ax.set_title(LABELS[algorithm])
        ax.set_xlabel("Rozmiar menu [posiłki]")
        ax.set_ylabel("Mediana czasu solvera [ms]")
        ax.set_xticks([100, 300, 500])
        ax.set_xlim(70, 530)
        ax.grid(alpha=0.2)
        if not any(group["algorithm"] == algorithm for group in groups):
            ax.text(0.5, 0.5, "Brak porównywalnych danych", transform=ax.transAxes, ha="center")
    fig.suptitle(report_title(report, "Czas a rozmiar menu — osobne scenariusze"), fontsize=15, y=0.995)
    fig.legend(handles=[Line2D([], [], color="gray", marker=markers[s], linestyle="none", label=s) for s in scenarios], loc="upper center", bbox_to_anchor=(0.5, 0.94), ncol=max(1, len(scenarios)), frameon=False)
    fig.text(0.5, 0.006, "Scenariusze różnią się również profilem i ograniczeniami — wykres opisowy. S8 (dowód niewykonalności) pominięto.", ha="center", fontsize=9)
    save(fig, out, "04-scalability.png", artifacts)


def main():
    source, out = Path(sys.argv[1]), Path(sys.argv[2])
    report = json.loads(source.read_text(encoding="utf8"))
    artifacts = []
    boxplots(report, out, "times", "Czas solvera [ms]", "Rozkład czasu działania metod", "01-runtime.png", artifacts)
    boxplots(report, out, "objectives", "Wartość funkcji celu Z [1]", "Jakość poprawnych planów", "02-objective.png", artifacts)
    convergence(report, out, artifacts)
    scalability(report, out, artifacts)
    boxplots(report, out, "diversities", "Unikalne posiłki / sloty [1]", "Różnorodność poprawnych planów", "05-diversity.png", artifacts)
    metadata = {"matplotlib": matplotlib.__version__, "python": sys.version, "artifacts": artifacts}
    (out / "renderer.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
