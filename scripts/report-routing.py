"""Produce the paired routing benchmark report and its vector figure."""
import argparse
import csv
import json
from collections import defaultdict
from pathlib import Path
from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

CLI = argparse.ArgumentParser()
CLI.add_argument("results", type=Path)
CLI.add_argument("report", type=Path)
CLI.add_argument("figure", type=Path)
args = CLI.parse_args()
meta = json.loads((args.results / "environment.json").read_text(encoding="utf-8"))
sizes = meta["stopsBySize"]
groups = defaultdict(list)
with (args.results / "measurements.csv").open(encoding="utf-8", newline="") as stream:
    for row in csv.DictReader(stream):
        groups[(int(row["stops"]), int(row["instance"]), row["algorithm"])].append(
            (int(row["repeat"]), int(row["distance_m"]), int(row["duration_s"]),
             float(row["compute_ms"]))
        )

results = defaultdict(list)
for size in sizes:
    for index in range(1, meta["instancesPerSize"] + 1):
        nn, opt = (sorted(groups.pop((size, index, method))) for method in ("NN", "NN_2OPT"))
        assert [row[0] for row in nn] == [row[0] for row in opt] == list(range(1, meta["repeats"] + 1))
        assert all(after[1] <= before[1] for before, after in zip(nn, opt))
        baseline, refined = ([median(column) for column in zip(*rows)][1:] for rows in (nn, opt))
        results[size].append({
            "baseline": baseline,
            "refined": refined,
            "distance_gain": 100 * (1 - refined[0] / baseline[0]),
            "duration_gain": 100 * (1 - refined[1] / baseline[1]),
        })
assert not groups

fig, axes = plt.subplots(3, 1, figsize=(8.1, 9), layout="constrained")
fig.suptitle("Porównanie tras na syntetycznej sieci jednokierunkowej", fontsize=14)
for axis, metric, label in [
    (axes[0], "distance_gain", "Skrócenie dystansu [%]"),
    (axes[1], "duration_gain", "Skrócenie czasu przejazdu [%]"),
]:
    boxes = axis.boxplot(
        [[row[metric] for row in results[n]] for n in sizes],
        tick_labels=sizes, patch_artist=True, medianprops={"color": "#163f35", "linewidth": 1.7},
    )
    for box in boxes["boxes"]:
        box.set_facecolor("#94c7b8")
    axis.axhline(0, color="#526260", linewidth=0.8, linestyle="--")
    axis.set_ylabel(label)
    axis.set_xlabel("Liczba przystanków")
    axis.grid(axis="y", alpha=0.24)
for column, label, color, marker in [
    ("baseline", "NN", "#4d6c9c", "o"),
    ("refined", "NN + 2-opt", "#247761", "s"),
]:
    axes[2].plot(sizes, [median(row[column][2] for row in results[n]) for n in sizes],
                 marker=marker, color=color, label=label)
axes[2].set_xticks(sizes)
axes[2].set_yscale("log")
axes[2].set_ylabel("Mediana obliczeń [ms], skala log")
axes[2].set_xlabel("Liczba przystanków")
axes[2].grid(axis="y", alpha=0.24)
axes[2].legend()
args.figure.parent.mkdir(parents=True, exist_ok=True)
plt.rcParams["svg.hashsalt"] = meta["seed"]
fig.savefig(args.figure, metadata={"Date": None})
plt.close(fig)
if args.figure.suffix == ".svg":
    svg = args.figure.read_text(encoding="utf-8")
    args.figure.write_text("\n".join(line.rstrip() for line in svg.splitlines()) + "\n", encoding="utf-8")

measurements = len(sizes) * meta["instancesPerSize"] * meta["repeats"] * 2
report = [
    "# Porównanie NN z NN + 2-opt (I-088)",
    "",
    f"Badanie obejmuje **{len(sizes) * meta['instancesPerSize']} instancji** "
    f"i **{measurements} pomiarów**. Obie metody dostały tę samą kierunkową macierz na każdej instancji.",
    "",
    "| Przystanki | Dystans NN [km] | Dystans 2-opt [km] | Skrócenie dystansu [%] | Przejazd NN [min] | Przejazd 2-opt [min] | Skrócenie przejazdu [%] | Obliczenia NN [ms] | Obliczenia 2-opt [ms] | Trasy krótsze |",
    "| --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |",
]
for n in sizes:
    rows = results[n]
    baseline, refined = ([median(row[key][i] for row in rows) for i in range(3)]
                         for key in ("baseline", "refined"))
    distance_gain = median(row["distance_gain"] for row in rows)
    duration_gain = median(row["duration_gain"] for row in rows)
    improved = sum(row["distance_gain"] > 0 for row in rows)
    report.append(
        f"| {n} | {baseline[0]/1000:.2f} | {refined[0]/1000:.2f} | {distance_gain:.2f} | "
        f"{baseline[1]/60:.2f} | {refined[1]/60:.2f} | {duration_gain:.2f} | "
        f"{baseline[2]:.3f} | {refined[2]:.3f} | {improved}/{len(rows)} |"
    )
all_rows = [row for rows in results.values() for row in rows]
gains = [row["distance_gain"] for row in all_rows]
duration_worse = sum(row["duration_gain"] < 0 for row in all_rows)
report += [
    "",
    f"2-opt skrócił dystans w **{sum(gain > 0 for gain in gains)}/{len(gains)}** instancji. "
    f"Mediana skrócenia wyniosła **{median(gains):.2f}%**, a największe skrócenie **{max(gains):.2f}%**. "
    f"Żadna z porównanych tras nie zwiększyła dystansu. W {duration_worse} instancjach mediana "
    "czasu przejazdu wzrosła. Solver wybiera trasę według dystansu, więc krótsza trasa może jechać wolniej.",
    "",
    "![Rozkład skrócenia dystansu i czasu przejazdu oraz mediana czasu obliczeń](routing-results.svg)",
    "",
    "## Metoda",
    "",
    "- Użyto implementacji NN i 2-opt z delivery-service. Domyślny limit 2-opt wynosił 40 ms i obejmował start NN. "
    "Czas obliczeń pochodzi z wnętrza solvera, bez budowy macierzy.",
    "- Sieć to syntetyczna siatka 11 × 11 węzłów. Pionowe ulice w środku są jednokierunkowe, "
    "poziome i skrajne pionowe są dwukierunkowe. Odcinki mają długość 265–320 m i prędkość 25–45 km/h. "
    "Macierz przechowuje najkrótsze odległości i czas przejazdu po odpowiadającej ścieżce. "
    "Każda instancja ma wspólne centralne depot oraz unikalne przystanki losowane bez zwracania.",
    f"- Użyto ziarna `{meta['seed']}`, po {meta['instancesPerSize']} instancji dla 5, 10, 20, 30 i 50 przystanków. "
    "Po sześciu rundach rozgrzewki każdą parę uruchomiono dziewięć razy, naprzemiennie zmieniając kolejność metod.",
    "- Najpierw wyliczono mediany z powtórzeń dla instancji, potem mediany między instancjami. "
    "Skrócenie to procentowa różnica względem NN w tej samej instancji.",
    f"- Środowisko pomiaru: Node {meta['node']}, {meta['platform']}/{meta['arch']}, {meta['cpu']}.",
    "",
    "Wyniki opisują tę sieć syntetyczną. Nie są pomiarem ruchu drogowego ani wywołań OpenRouteService. "
    "Czasy obliczeń zależą od sprzętu i obciążenia. Or-opt pozostaje oddzielnym opcjonalnym rozszerzeniem.",
    "",
    "## Powtórzenie pomiaru",
    "",
    "```bash",
    "npm run benchmark:routing -- /tmp/nutriplan-routing",
    ".venv-benchmark/bin/python scripts/report-routing.py /tmp/nutriplan-routing /tmp/routing-report.md /tmp/routing-results.svg",
    "```",
    "",
    "Środowisko Python z Matplotlib przygotowuje `npm run benchmark:report:setup`. "
    "Dane źródłowe są w [measurements.csv](routing-data/measurements.csv) i [environment.json](routing-data/environment.json).",
    "",
]
args.report.write_text("\n".join(report), encoding="utf-8")
