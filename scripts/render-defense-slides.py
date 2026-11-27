"""Render the offline NutriPlan defense slides from the archived study."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch


ROOT = Path(__file__).resolve().parents[1]
PAPER = "#F4F6F1"
INK = "#102B2D"
GREEN = "#176854"
MUTED = "#435A59"
WARM = "#E7B35D"


def label(fig, x, y, text, size=22, color=INK, weight="normal", **kwargs):
    return fig.text(x, y, text, fontsize=size, color=color, fontweight=weight, va="top", **kwargs)


def slide(section, title, source):
    fig = plt.figure(figsize=(13.333333, 7.5), facecolor=PAPER)
    label(fig, .065, .932, section.upper(), 13, GREEN, "bold")
    label(fig, .065, .863, title, 36, INK, "bold")
    label(fig, .065, .051, source, 10, MUTED)
    return fig


def card(fig, x, y, width, height, heading, description):
    fig.add_artist(FancyBboxPatch(
        (x, y), width, height, transform=fig.transFigure,
        boxstyle="round,pad=0.007,rounding_size=0.02", linewidth=0,
        facecolor="#FFFFFF", zorder=0,
    ))
    label(fig, x + .025, y + height - .039, heading, 19, GREEN, "bold")
    label(fig, x + .025, y + height - .112, description, 15, MUTED, linespacing=1.45)


def create_slides(evidence):
    fig = slide("NutriPlan • obrona", "Od jadłospisu do dostawy", "Repozytorium NutriPlan • materiały do pracy, docs/thesis/README.md")
    label(fig, .066, .699, "Jak ułożyć tygodniowy\nplan w zadanym czasie?", 31, INK, "bold", linespacing=1.2)
    label(fig, .068, .422, "Budżet, makroskładniki i ograniczenia\nwyznaczają dopuszczalny jadłospis.\nPlan jest początkiem ścieżki zamówienia.", 18, MUTED, linespacing=1.45)
    image = fig.add_axes([.52, .245, .413, .44])
    image.imshow(plt.imread(ROOT / "docs/screenshots/home.png"))
    image.axis("off")
    yield fig

    fig = slide("Architektura", "Kontrakty między domenami", "docs/diagrams/README.md • C4, model danych i procesy")
    card(fig, .065, .424, .227, .247, "Wejście", "React i gateway HTTP\nLogowanie i role")
    card(fig, .358, .424, .274, .247, "Usługi", "Konta · menu · rekomendacje\nZamówienia · płatności\nPowiadomienia · dostawy")
    card(fig, .697, .424, .234, .247, "Dane", "PostgreSQL dla domen\nRedis → zdarzenia i cache")
    label(fig, .31, .568, "→", 23, GREEN, "bold")
    label(fig, .652, .568, "→", 23, GREEN, "bold")
    label(fig, .066, .316, "Płatność potwierdzona → zdarzenie → aktualizacja zamówienia i dostaw", 17, INK, "bold")
    label(fig, .066, .225, "Outbox zapisuje zdarzenie wraz ze zmianą stanu. Konsumenci obsługują ponowienia.", 15, MUTED)
    yield fig

    fig = slide("Metoda badania", "Wspólne wejścia, dwa limity", "docs/thesis/badanie-porownawcze.md • protokół I-039")
    label(fig, .065, .702, f"{evidence['matchedInputs']} instancji × 3 metody × 30 prób = 4500 pomiarów na limit", 23, GREEN, "bold")
    card(fig, .065, .35, .266, .242, "Dane", "10 scenariuszy, po 5 wejść\nMenu syntetyczne\nOdrębny zbiór do strojenia")
    card(fig, .367, .35, .266, .242, "Porównanie", "MILP, GA i Greedy\nLimity 4 s oraz 10 s\nPełna pula po filtrach")
    card(fig, .669, .35, .263, .242, "Walidacja", "Sprawdzenie C1–C9\nAgregacja po instancji\nSparowane testy statystyczne")
    label(fig, .066, .242, "Kod solverów i parametry zamrożono przed pomiarami na zbiorze evaluation.", 16, MUTED)
    yield fig

    fig = slide("Wyniki", "Dopuszczalne plany w limicie", "I-039 • próby dla wykonalnych instancji • błąd solvera: 0 w obu kohortach")
    chart = fig.add_axes([.198, .315, .70, .391], facecolor=PAPER)
    names = [("GENETIC", "GA"), ("MILP", "MILP"), ("GREEDY", "Greedy")]
    for offset, limit, color in [(-.18, "4000", GREEN), (.18, "10000", WARM)]:
        series = evidence["cohorts"][limit]["methods"]
        for index, (key, _) in enumerate(names):
            result = series[key]
            count = result["feasiblePlansOnFeasibleInstances"]
            attempts = result["attemptsOnFeasibleInstances"]
            value = 100 * count / attempts
            chart.barh(index + offset, value, .29, color=color, label=f"{int(limit)//1000} s" if index == 0 else None)
            chart.text(value + 1, index + offset, f"{count}/{attempts}", color=INK, fontsize=12, va="center")
    chart.set_yticks(range(len(names)), [display for _, display in names])
    chart.invert_yaxis()
    chart.set_xlim(0, 115)
    chart.set_xticks(range(0, 101, 20), [f"{x}%" for x in range(0, 101, 20)])
    chart.tick_params(length=0, labelsize=13, colors=MUTED)
    chart.set_axisbelow(True)
    chart.grid(axis="x", alpha=.2)
    for spine in chart.spines.values():
        spine.set_visible(False)
    chart.legend(loc="upper center", bbox_to_anchor=(.5, -.12), ncol=2, fontsize=14, frameon=False)
    label(fig, .066, .164, "Wyższy odsetek przy 4 s rozstrzygnął wybór GA dla aplikacji.", 18, INK, "bold")
    yield fig

    fig = slide("Demo", "Plan, płatność i trasa", "docs/defense/scenariusz.md • checkout w środowisku testowym")
    card(fig, .065, .35, .268, .281, "Klient", "Rejestracja i profil\nGeneracja i ocena planu\nAkceptacja i checkout")
    card(fig, .366, .35, .268, .281, "Administrator", "Wybór MILP w żądaniu\nPodgląd zamówienia\nPlanowanie trasy")
    card(fig, .667, .35, .264, .281, "Dostawa", "Wiadomość lokalna\nPrzystanki i ETA\nWidok kuriera")
    label(fig, .065, .246, "Czat może wyjaśnić jadłospis. Solver przygotowuje plan, a ewaluator go sprawdza.", 16, MUTED)
    yield fig

    fig = slide("Wnioski", "GA domyślnie, MILP dostępny", "ADR-008 • docs/thesis/wnioski.md")
    label(fig, .067, .694, "Przy 4 s liczba dopuszczalnych planów wskazała GA.", 24, GREEN, "bold")
    label(fig, .067, .567, "• MILP miał większą obserwowaną różnorodność.\n• Oba limity czasu sprawdzono na syntetycznych instancjach.\n• Próby k6 nie potwierdziły progu dla skoku ruchu.", 20, INK, linespacing=1.7)
    label(fig, .068, .281, "Dalsza praca", 16, GREEN, "bold")
    label(fig, .068, .228, "Więcej niezależnych menu, k6 dla obecnego GA i odbiór środowiska docelowego.", 16, MUTED)
    yield fig


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--preview-dir", type=Path)
    args = parser.parse_args()
    if args.preview_dir:
        args.preview_dir.mkdir(parents=True, exist_ok=True)
    evidence = json.loads((ROOT / "docs/thesis/data/i039/comparison-evidence.json").read_text())
    with PdfPages(args.output, metadata={"Title": "NutriPlan - obrona", "Author": "NutriPlan"}) as pdf:
        for index, slide in enumerate(create_slides(evidence), start=1):
            pdf.savefig(slide)
            if args.preview_dir:
                slide.savefig(args.preview_dir / f"slide-{index}.png", dpi=100)
            plt.close(slide)


if __name__ == "__main__":
    main()
