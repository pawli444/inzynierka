"""I-039: paired analysis of validated benchmark records; no solver execution."""
import json
import sys
from itertools import combinations
from pathlib import Path
from statistics import median

import numpy as np
import scipy
from scipy import stats


def paired_test(left, right):
    """Predeclared two-sided Wilcoxon, exact sign permutations for small samples."""
    differences = np.round(np.asarray(left) - np.asarray(right), 12)
    n = len(differences)
    nonzero = differences[differences != 0]
    base = {"n": n, "nonzeroPairs": len(nonzero), "medianDifference": float(np.median(differences)) if n else None,
            "shapiroP": None, "p": None, "rankBiserial": None}
    if n < 5:
        return {**base, "reason": "fewer than five independent paired instances"}
    if np.ptp(differences) > 0:
        base["shapiroP"] = float(stats.shapiro(differences).pvalue)
    if not len(nonzero):
        return {**base, "p": 1.0, "rankBiserial": 0.0, "reason": "all paired differences are zero"}
    ranks = stats.rankdata(np.abs(nonzero))
    positive = float(ranks[nonzero > 0].sum())
    negative = float(ranks[nonzero < 0].sum())
    base["rankBiserial"] = (positive - negative) / (positive + negative)
    # Scenarios have five independent instances. Enumerate every sign assignment
    # for <=20 nonzero pairs to handle ties/zeros without an asymptotic shortcut.
    if len(nonzero) <= 20:
        sums = np.array([0.0])
        for rank in ranks:
            sums = np.concatenate((sums + rank, sums - rank))
        observed = abs(positive - negative)
        base["p"] = float(np.mean(np.abs(sums) >= observed - 1e-12))
        base["method"] = "exact sign permutation of signed ranks"
    else:
        base["p"] = float(stats.wilcoxon(differences, zero_method="wilcox", method="asymptotic").pvalue)
        base["method"] = "Wilcoxon asymptotic"
    return base


def holm(comparisons):
    valid = sorted((row for row in comparisons if row["p"] is not None), key=lambda row: row["p"])
    running = 0.0
    for index, row in enumerate(valid):
        running = max(running, min(1.0, (len(valid) - index) * row["p"]))
        row["pHolm"] = running


def analyze(records):
    groups = {}
    for row in records:
        key = (row["scenarioId"], row["instanceId"], row["algorithm"])
        groups.setdefault(key, []).append(row)
    aggregates = []
    for (scenario, instance, algorithm), rows in sorted(groups.items()):
        feasible = [row for row in rows if row["feasible"]]
        times = [row["solveTimeMs"] for row in rows if row["timingKind"] == "worker-wall"]
        objective = [row["objectiveValue"] for row in feasible]
        aggregates.append({
            "scenario": scenario, "instance": instance, "algorithm": algorithm,
            "runs": len(rows), "feasibleRate": len(feasible) / len(rows),
            "timeMedian": median(times) if times else None,
            "objectiveMedian": median(objective) if objective else None,
            "diversityMedian": median([row["diversityScore"] for row in feasible]) if feasible else None,
            "objectiveStdDev": float(np.std(objective, ddof=1)) if len(objective) > 1 else None,
            "statuses": {status: sum(row["status"] == status for row in rows) for status in sorted({r["status"] for r in rows})},
        })
    comparisons = []
    for scenario in sorted({row["scenario"] for row in aggregates}):
        for left, right in combinations(["MILP", "GENETIC", "GREEDY"], 2):
            for metric in ["timeMedian", "objectiveMedian", "diversityMedian", "feasibleRate"]:
                lookup = {(row["instance"], row["algorithm"]): row for row in aggregates if row["scenario"] == scenario}
                instances = sorted({row["instance"] for row in aggregates if row["scenario"] == scenario})
                pairs = [(lookup.get((instance, left), {}).get(metric), lookup.get((instance, right), {}).get(metric)) for instance in instances]
                pairs = [(a, b) for a, b in pairs if a is not None and b is not None]
                test = paired_test([a for a, _ in pairs], [b for _, b in pairs])
                comparisons.append({"scenario": scenario, "left": left, "right": right, "metric": metric,
                                    "excludedInstances": len(instances) - len(pairs), **test})
    holm(comparisons)
    return {"scipyVersion": scipy.__version__, "aggregates": aggregates, "comparisons": comparisons,
            "limitations": [
                "Paired tests use per-instance medians, never individual repeats as independent observations.",
                "Quality is conditional on feasible results; missing pairs are excluded and counted. Read feasibility rates alongside quality.",
                "Timing excludes watchdog observations; statuses include all attempts.",
                "Two-sided tests; differences rounded to 12 decimals. Positive rank-biserial means left > right.",
                "Holm correction across all computable comparisons within this one time-budget cohort.",
                "Shapiro is diagnostic only, not a data-dependent switch of test. Wilcoxon assumes symmetric differences.",
                "With five pairs a two-sided exact test has minimal p=0.0625 without ties: do not force significance.",
                "S8 prechecks are shared by methods; their infeasibility status is not evidence of a MILP-only advantage.",
            ]}


def main():
    source, target = map(Path, sys.argv[1:3])
    result = analyze(json.loads(source.read_text(encoding="utf8")))
    target.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
