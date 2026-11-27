"""I-038 figures from independently validated tuning summaries."""
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Rectangle
from PIL import Image

plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10})
DPI = 320


def main():
    source, out = Path(sys.argv[1]), Path(sys.argv[2])
    data = json.loads(source.read_text(encoding="utf8"))
    smoke = "SMOKE · " if data["protocol"]["smoke"] else "TUNING · "
    artifacts = []

    def save(fig, name):
        fig.savefig(out / name, dpi=DPI, bbox_inches="tight")
        plt.close(fig)
        with Image.open(out / name) as image:
            artifacts.append({"file": name, "width": image.width, "height": image.height, "dpi": list(image.info["dpi"])})

    grid = data["grid"]
    values = [row["balancedObjective"] for row in grid if row["balancedObjective"] is not None]
    if not values:
        raise ValueError("No feasible grid objective to plot")
    minimum, maximum = min(values), max(values)
    maximum = max(maximum, minimum + 1e-9)
    pcs, pms = [0.7, 0.85, 0.95], [0.01, 0.03, 0.05, 0.1]
    fig, axes = plt.subplots(2, 2, figsize=(11, 9), layout="constrained")
    for ax, population in zip(axes.flat, [50, 100, 150, 300]):
        matrix = np.full((len(pms), len(pcs)), np.nan)
        rates = {}
        for row in grid:
            if row["genetic"]["populationSize"] != population:
                continue
            x, y = pcs.index(row["genetic"]["crossoverRate"]), pms.index(row["genetic"]["mutationRate"])
            if row["balancedObjective"] is not None:
                matrix[y, x] = row["balancedObjective"]
            rates[(x, y)] = row["feasibleRate"]
            if row["id"] == data["gridChoice"]:
                ax.add_patch(Rectangle((x - 0.46, y - 0.46), 0.92, 0.92, fill=False, edgecolor="red", linewidth=3))
        image = ax.imshow(matrix, vmin=minimum, vmax=maximum, cmap="viridis_r", aspect="auto")
        for (x, y), rate in rates.items():
            value = matrix[y, x]
            label = f"{value:.5f}\n{rate:.0%} poprawnych" if np.isfinite(value) else "brak planu"
            color = "white" if np.isfinite(value) and (value-minimum)/(maximum-minimum) > 0.5 else "black"
            ax.text(x, y, label, ha="center", va="center", fontsize=8, color=color)
        ax.set_xticks(range(len(pcs)), [str(value) for value in pcs])
        ax.set_yticks(range(len(pms)), [str(value) for value in pms])
        ax.set_xlabel("Prawdopodobieństwo krzyżowania pc [1]")
        ax.set_ylabel("Prawdopodobieństwo mutacji pm [1]")
        ax.set_title(f"Populacja {population}")
    fig.colorbar(image, ax=list(axes.flat), label="Średnia median Z po instancjach i scenariuszach [1]")
    fig.suptitle(smoke + "Siatka GA - wspólne, stałe wagi; czerwona ramka: wybór")
    fig.supxlabel(f"{len(data['protocol']['gridScenarios']) * data['protocol']['instances'] * data['protocol']['repeats']} prób / konfigurację; {len(data['protocol']['gridScenarios']) * data['protocol']['instances']} niezależnych instancji; wspólna skala Z.", fontsize=9)
    save(fig, "heatmap.png")

    fig, ax = plt.subplots(figsize=(10, 6), layout="constrained")
    colors = {50: "#0072B2", 100: "#009E73", 150: "#D55E00", 300: "#CC79A7"}
    for population, color in colors.items():
        selected = [row for row in grid if row["genetic"]["populationSize"] == population and row["balancedObjective"] is not None]
        ax.scatter([row["medianTimeMs"] for row in selected], [row["balancedObjective"] for row in selected], color=color, label=f"Populacja {population}", alpha=0.75)
        incomplete = [row for row in selected if row["feasibleRate"] < 1]
        ax.scatter([row["medianTimeMs"] for row in incomplete], [row["balancedObjective"] for row in incomplete], color="black", marker="x", s=60)
    chosen = next(row for row in grid if row["id"] == data["gridChoice"])
    ax.scatter([chosen["medianTimeMs"]], [chosen["balancedObjective"]], marker="*", s=300, color="gold", edgecolors="black", label=f"Wybór: {chosen['id']}", zorder=5)
    ax.set_xlabel("Mediana czasu GA [ms]")
    ax.set_ylabel("Średnia median Z [1]; mniej = lepiej")
    ax.set_title(smoke + f"Kompromis jakości i czasu w stałym limicie {data['protocol']['timeLimitMs'] / 1000:g} s")
    ax.grid(alpha=0.2)
    ax.legend()
    fig.supxlabel("Krzyżyk: niepełna wykonalność. Każdy punkt to konfiguracja; najpierw porównujemy odsetek poprawnych planów.", fontsize=8)
    save(fig, "population-tradeoff.png")

    fig, axes = plt.subplots(2, 2, figsize=(12, 8), layout="constrained")
    variants = data["calibration"]
    metrics = [("calorieMape", "MAPE kalorii [%]"), ("macroMape", "MAPE makro [%]"), ("costPln", "Koszt tygodnia [PLN]"), ("feasibleRate", "Poprawne plany [%]")]
    for ax, (metric, title) in zip(axes.flat, metrics):
        heights = [row[metric] if row[metric] is not None else np.nan for row in variants]
        if metric == "feasibleRate":
            heights = [value * 100 for value in heights]
        colors = ["#009E73" if row["id"] == data["calibrationChoice"] else "#0072B2" for row in variants]
        ax.bar(range(len(variants)), heights, color=colors)
        ax.set_xticks(range(len(variants)), [row["id"].replace("-", "\n") for row in variants])
        ax.set_title(title)
        ax.set_ylabel(title)
        ax.set_xlabel("Wagi / granice C3–C5")
        ax.grid(axis="y", alpha=0.2)
    fig.suptitle(smoke + "Pilot wspólnych wag i granic - bez porównywania Z między wagami")
    fig.supxlabel("Zielony: wybrana kalibracja. Błędy i koszt: tylko poprawne plany, równe wagi scenariuszy/metod i niezależnych instancji.", fontsize=8)
    save(fig, "calibration.png")
    (out / "renderer.json").write_text(json.dumps({"matplotlib": matplotlib.__version__, "python": sys.version, "artifacts": artifacts}, ensure_ascii=False, indent=2)+"\n", encoding="utf8")


if __name__ == "__main__":
    main()
