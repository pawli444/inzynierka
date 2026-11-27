"""I-125: aggregate retained k6/profiler output; never infer a passed SLO."""
import argparse
import json
import pathlib
import re
import statistics

parser = argparse.ArgumentParser()
parser.add_argument("study", type=pathlib.Path)
parser.add_argument("--output", type=pathlib.Path)
parser.add_argument("--dpi", type=int, default=170, help="Raster resolution for PNG figures")
args = parser.parse_args()
if args.dpi <= 0:
    parser.error("--dpi must be positive")
study = args.study.resolve()
output = args.output or study / "report"
output.mkdir(parents=True, exist_ok=True)


def read(path):
    return json.loads(path.read_text())


def memory_bytes(text):
    match = re.match(r"([\d.]+)\s*([KMGT]?i?B)", text)
    if not match:
        raise ValueError(f"Unrecognized memory value: {text}")
    unit = match[2]
    power = {"B": 0, "KB": 1, "MB": 2, "GB": 3, "TB": 4,
             "KiB": 1, "MiB": 2, "GiB": 3, "TiB": 4}[unit]
    return float(match[1]) * (1024 if "i" in unit else 1000) ** power


def resources(directory):
    grouped = {}
    measurement = read(directory / "metadata.json")
    for line in (directory / "docker-stats.jsonl").read_text().splitlines():
        row = json.loads(line)
        if not measurement["measurementStartedAt"] <= row["at"] <= measurement["measurementEndedAt"]:
            continue
        name = re.sub(r"^nutriplan-load-[a-f0-9]{8}-", "", row["Name"])
        name = re.sub(r"-run-[a-f0-9]+$|-\d+$", "", name)
        grouped.setdefault(name, []).append(row)
    return {name: {
        "samples": len(rows),
        "cpuPercentMean": statistics.mean(float(row["CPUPerc"].rstrip("%")) for row in rows),
        "cpuPercentMax": max(float(row["CPUPerc"].rstrip("%")) for row in rows),
        "memoryBytesMax": max(memory_bytes(row["MemUsage"].split("/")[0].strip()) for row in rows),
    } for name, rows in grouped.items()}


def summarize(directory):
    metadata = read(directory / "metadata.json")
    runtime = read(directory / "runtime.json")
    images = {row["service"]: row["imageId"] for row in runtime["runtime"]}
    # Export immutable identities instead of redundant random Compose release aliases.
    for service, resource in runtime["resources"].items():
        if service in images:
            resource.pop("image", None)
            resource["imageId"] = images[service]
    summary = read(directory / "summary.json")
    metrics = {key: row["values"] for key, row in summary["metrics"].items()}
    failed = [key + ": " + threshold
              for key, metric in summary["metrics"].items()
              for threshold, result in metric.get("thresholds", {}).items() if not result["ok"]]
    loops = read(directory / "event-loops.json")
    proxy = directory / "proxy-diagnostics.jsonl"
    diagnostics = [json.loads(line) for line in proxy.read_text().splitlines()] if proxy.exists() else []
    for row in diagnostics:
        row["stderrSample"] = list(dict.fromkeys(row["stderrSample"]))[:10]
    return {
        "directory": str(directory.relative_to(study)),
        "metadata": metadata,
        "runtime": runtime,
        "metrics": metrics,
        "failedThresholds": failed,
        "resources": resources(directory),
        "eventLoop": {row["service"]: {
            "windows": len(row["windows"]),
            "worstWindowP99Ms": max((window["p99Ms"] for window in row["windows"]), default=None),
            "maxDelayMs": max((window["maxMs"] for window in row["windows"]), default=None),
            "utilizationMean": statistics.mean(window["utilization"] for window in row["windows"]) if row["windows"] else None,
        } for row in loops["rows"]},
        "postgresTopStatements": read(directory / "postgres-statements.json"),
        "proxyDiagnosticSamples": diagnostics,
    }


phases = {}
for phase in ("before", "after"):
    manifest = study / phase / "manifest.json"
    if manifest.exists():
        manifest = read(manifest)
        phases[phase] = {"manifest": manifest, "cases": {
            result["name"]: summarize(study / phase / result["name"])
            for result in manifest["results"]
        }}
if not phases:
    raise ValueError("No measured cases in manifests")

before, after = phases.get("before"), phases.get("after")
memory_tolerance_bytes = 1024 * 1024
hardware_differences = []
if before and after:
    if before["manifest"]["protocolSha256"] != after["manifest"]["protocolSha256"]:
        raise ValueError("Before/after measurement protocols differ")
    for name in set(before["cases"]) & set(after["cases"]):
        left, right = before["cases"][name]["metadata"], after["cases"][name]["metadata"]
        for key in ("catalog", "targets", "rates", "generatorDeclaredLimits", "users", "cacheInitialState"):
            if left[key] != right[key]:
                raise ValueError(f"Uncontrolled before/after input: {name}/{key}")
        for key in ("cpu", "logicalCpus", "kernel"):
            if left["hardware"][key] != right["hardware"][key]:
                raise ValueError(f"Uncontrolled hardware change: {name}/{key}")
        memory_delta = right["hardware"]["memoryBytes"] - left["hardware"]["memoryBytes"]
        if abs(memory_delta) > memory_tolerance_bytes:
            raise ValueError(f"Uncontrolled hardware memory change: {name}/{memory_delta} bytes")
        if memory_delta:
            hardware_differences.append({"case": name, "memoryDeltaBytes": memory_delta})

report = {"task": "I-125", "study": study.name,
          "complete": bool(before and after and before["manifest"].get("completedAt") and after["manifest"].get("completedAt")),
          "scope": "single machine and fixed profile; descriptive measurements, no confidence intervals",
          "hardwareMemoryToleranceBytes": memory_tolerance_bytes,
          "hardwareDifferences": hardware_differences,
          "phases": phases}
(output / "measurements.json").write_text(json.dumps(report, indent=2) + "\n")


def value(case, metric, statistic="p(95)"):
    return case["metrics"].get(metric, {}).get(statistic)


def fmt(number):
    return "-" if number is None else f"{number:.2f}"


lines = ["# I-125 - wyniki pomiarów", "",
         "Status: " + ("pełne pomiary przed/po; interpretacja w osobnym raporcie." if report["complete"] else "częściowe pomiary; I-125 nieukończone."), "",
         "Przepustowość to HTTP req/s; błędy obejmują także odpowiedzi inne niż oczekiwany kontrakt.",
         "Statystyki endpointów obejmują cały profil, kolumna plateau tylko stałe 100 VU.", "",
         "| Faza | Przypadek | Żądania | HTTP req/s | Błędy HTTP % | CRUD plateau p95 ms | Generacja p95 ms | SLO |",
         "|---|---|---:|---:|---:|---:|---:|---|"]
for phase, data in phases.items():
    for name, case in data["cases"].items():
        lines.append(f"| {phase} | {name} | {value(case, 'http_reqs', 'count')} | {fmt(value(case, 'http_reqs', 'rate'))} | {fmt((value(case, 'http_req_failed', 'rate') or 0) * 100)} | {fmt(value(case, 'stage_steady_100_http_ms'))} | {fmt(value(case, 'endpoint_generate_ms'))} | {'PASS' if not case['failedThresholds'] else 'FAIL'} |")
lines += ["", "## Endpointy przed/po", "", "| Przypadek | Endpoint | p95 przed ms | p95 po ms | Zmiana % |", "|---|---|---:|---:|---:|"]
if before and after:
    for name, left in before["cases"].items():
        right = after["cases"].get(name)
        if not right:
            continue
        for endpoint in sorted(set(left["metrics"]) | set(right["metrics"])):
            if not endpoint.startswith("endpoint_"):
                continue
            a, b = value(left, endpoint), value(right, endpoint)
            change = (b / a - 1) * 100 if a and b is not None else None
            lines.append(f"| {name} | {endpoint.removeprefix('endpoint_').removesuffix('_ms')} | {fmt(a)} | {fmt(b)} | {fmt(change)} |")
lines += ["", "## Jakość zwróconych planów", "", "Koszt w groszach. Niższe Z i odchylenia są lepsze; wyższa różnorodność jest lepsza.", "",
          "| Faza | Przypadek | Plany | Z średnie | Kalorie MAPE % | Makro MAPE % | Różnorodność | Koszt średni gr |", "|---|---|---:|---:|---:|---:|---:|---:|"]
for phase, data in phases.items():
    for name, case in data["cases"].items():
        count = value(case, "plan_samples", "count")
        if count:
            row = [phase, name, str(count)] + [f"{value(case, 'plan_' + metric, 'avg'):.{digits}f}"
                for metric, digits in (("objectiveValue", 6), ("calorieDeviationPct", 4), ("macroDeviationPct", 4), ("diversityScore", 4), ("totalCostPln", 2))]
            lines.append("| " + " | ".join(row) + " |")
lines += ["", "Pełne zasoby, SQL, pętla zdarzeń, statusy HTTP oraz niezaliczone progi są w `measurements.json`."]
(output / "measurements.md").write_text("\n".join(lines) + "\n")

if before and after and set(before["cases"]) & set(after["cases"]):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    names = [name for name in before["cases"] if name in after["cases"]]
    figure, axes = plt.subplots(2, 2, figsize=(15, 10))
    panels = [("CRUD plateau 100 VU", ["load-100-cold"], "stage_steady_100_http_ms", 500),
              ("Generacja 1 VU", ["generate-1-cold", "generate-1-warm"], "endpoint_generate_ms", 3000),
              ("Granica generacji - bez celu 3 s", ["generate-2-warm", "generate-4-warm"], "endpoint_generate_ms", None),
              ("Przeciążenie - bez celu 500 ms", ["stress-500-cold", "spike-1000-cold"], "http_req_duration", None)]
    for axis, (title, selected, metric, goal) in zip(axes.flat, panels):
        selected = [name for name in selected if name in names]
        for i, phase in enumerate(("before", "after")):
            vals = [value(phases[phase]["cases"][name], metric) or 0 for name in selected]
            bars = axis.bar([index + (i - .5) * .36 for index in range(len(selected))], vals, .36, label=phase)
            labels = [f"{value(phases[phase]['cases'][name], 'http_req_failed', 'rate') * 100:.2f}% błędów" for name in selected]
            axis.bar_label(bars, labels=labels, fontsize=8, padding=10)
        axis.set_xticks(range(len(selected)), selected)
        axis.set_title(title)
        axis.set_ylabel("p95 [ms]")
        if goal:
            axis.axhline(goal, color="#a33232", linestyle="--", label=f"cel {goal} ms")
        axis.legend()
        axis.grid(axis="y", alpha=.2)
        axis.margins(y=.15)
    figure.suptitle("I-125 - pomiary przed/po na tym samym komputerze; osobne skale")
    figure.tight_layout()
    figure.savefig(output / "before-after.png", dpi=args.dpi)
    figure.savefig(output / "before-after.svg")
    plt.close(figure)

    if "load-100-cold" in names:
        left, right = before["cases"]["load-100-cold"], after["cases"]["load-100-cold"]
        endpoints = sorted(key for key in left["metrics"] if key.startswith("endpoint_") and key in right["metrics"])
        figure, axis = plt.subplots(figsize=(11, 6))
        for index, (phase, case) in enumerate((("before", left), ("after", right))):
            bars = axis.barh([i + (index - .5) * .36 for i in range(len(endpoints))],
                             [value(case, key) for key in endpoints], .36, label=phase)
            axis.bar_label(bars, fmt="%.1f", padding=3, fontsize=8,
                           bbox={"facecolor": "white", "edgecolor": "none", "pad": .4})
        axis.set_yticks(range(len(endpoints)), [key.removeprefix("endpoint_").removesuffix("_ms") for key in endpoints])
        axis.axvline(500, color="#a33232", linestyle="--", label="cel CRUD 500 ms")
        axis.set_xlabel("p95 HTTP [ms], cały profil 100 VU 2 + 10 + 2 min")
        axis.set_title("I-125 - porównanie endpointów CRUD przed/po")
        axis.legend(); axis.grid(axis="x", alpha=.2); axis.margins(x=.15)
        figure.tight_layout()
        figure.savefig(output / "endpoints-before-after.png", dpi=args.dpi)
        figure.savefig(output / "endpoints-before-after.svg")
        plt.close(figure)

    generation = [name for name in names if name.startswith("generate-") and
                  value(before["cases"][name], "plan_samples", "count") and
                  value(after["cases"][name], "plan_samples", "count")]
    if generation:
        figure, axes = plt.subplots(1, 3, figsize=(16, 5))
        for axis, metric, label in zip(axes,
              ("plan_objectiveValue", "plan_calorieDeviationPct", "plan_macroDeviationPct"),
              ("Funkcja celu Z", "Kalorie MAPE [%]", "Makro MAPE [%]")):
            for index, phase in enumerate(("before", "after")):
                axis.bar([i + (index-.5)*.36 for i in range(len(generation))],
                         [value(phases[phase]["cases"][name], metric, "avg") for name in generation], .36, label=phase)
            axis.set_xticks(range(len(generation)), [name.removeprefix("generate-") for name in generation])
            axis.set_title(label + " - mniej jest lepiej")
            axis.grid(axis="y", alpha=.2); axis.legend()
        figure.suptitle("I-125 - średnia jakość zwróconych planów; błędy i liczebności w tabeli")
        figure.tight_layout()
        figure.savefig(output / "quality-before-after.png", dpi=args.dpi)
        figure.savefig(output / "quality-before-after.svg")
        plt.close(figure)
    # Matplotlib leaves whitespace in SVG path data; keep generated artifacts diff-clean.
    for name in ("before-after.svg", "endpoints-before-after.svg", "quality-before-after.svg"):
        svg = output / name
        if svg.exists():
            svg.write_text("\n".join(line.rstrip() for line in svg.read_text().splitlines()) + "\n")
print(json.dumps({"output": str(output), "complete": report["complete"], "cases": {phase: len(data["cases"]) for phase, data in phases.items()}}))
