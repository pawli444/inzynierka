"""Meaningful I-039 regressions: independent units, ties, zeros, missing pairs."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("analysis", Path(__file__).with_name("analyze-benchmark.py"))
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)


class AnalysisTests(unittest.TestCase):
    def test_exact_five_pair_floor_and_effect_direction(self):
        result = analysis.paired_test([1, 2, 3, 4, 5], [0, 0, 0, 0, 0])
        self.assertEqual(result["p"], 0.0625)
        self.assertEqual(result["rankBiserial"], 1)
        self.assertEqual(analysis.paired_test([0]*5, [1]*5)["rankBiserial"], -1)

    def test_equal_samples_and_insufficient_pairs(self):
        self.assertEqual(analysis.paired_test([1]*5, [1]*5)["p"], 1)
        self.assertIsNone(analysis.paired_test([1]*4, [0]*4)["p"])

    def test_repetitions_do_not_inflate_sample_size_and_missing_is_not_zero(self):
        rows = []
        for instance in range(5):
            for algorithm in ["MILP", "GENETIC", "GREEDY"]:
                for run in range(30):
                    feasible = not (instance == 0 and algorithm == "GENETIC")
                    rows.append({"scenarioId": "S2", "instanceId": str(instance), "algorithm": algorithm,
                                 "feasible": feasible, "timingKind": "worker-wall", "solveTimeMs": run+1,
                                 "objectiveValue": (instance+1) if feasible else None,
                                 "diversityScore": 0.8 if feasible else None,
                                 "status": "FEASIBLE" if feasible else "TIMEOUT"})
        result = analysis.analyze(rows)
        tests = [r for r in result["comparisons"] if r["left"] == "MILP" and r["right"] == "GENETIC"]
        quality = next(r for r in tests if r["metric"] == "objectiveMedian")
        self.assertEqual(quality["n"], 4)
        self.assertEqual(quality["excludedInstances"], 1)
        self.assertIsNone(quality["p"])
        timing = next(r for r in tests if r["metric"] == "timeMedian")
        self.assertEqual(timing["n"], 5)

    def test_holm_adjustment(self):
        rows = [{"p": p} for p in [0.03, 0.01, None, 0.04]]
        analysis.holm(rows)
        self.assertEqual([r.get("pHolm") for r in rows], [0.06, 0.03, None, 0.06])


if __name__ == "__main__":
    unittest.main()
