import {
  ArrowRight,
  CalendarDays,
  Leaf,
  Salad,
  SlidersHorizontal,
  Sprout,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/use-page-title';

const mealAccents = [
  'meal-circle-0',
  'meal-circle-1',
  'meal-circle-2',
  'meal-circle-3',
  'meal-circle-4',
];

export function HomePage() {
  usePageTitle(
    'Zaplanuj dobry tydzień',
    'Ułóż jadłospis na siedem dni z posiłków NutriPlan. Przejrzyj menu i sprawdź koszt przed zamówieniem.',
  );
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">
            <span className="status-dot" /> Codzienność w dobrym rytmie
          </span>
          <h1>
            Twój tydzień.
            <br />
            <span>Dobrze odżywiony.</span>
          </h1>
          <p>
            Posiłki dopasowane do Twoich celów, upodobań i budżetu. Ułóż plan na siedem dni i zostaw
            więcej miejsca na życie.
          </p>
          <Link className="button primary" to="/register">
            Załóż konto <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2">
            <Link className="text-link" to="/how-it-works">
              Jak to działa i ile kosztuje
            </Link>
            <Link className="text-link" to="/calculator">
              Kalkulator kalorii 18+
            </Link>
          </div>
          <div className="hero-note">
            <Sprout size={18} aria-hidden="true" /> Twoje potrzeby są punktem wyjścia.
          </div>
        </div>
        <div
          className="week-illustration"
          aria-label="Plan tygodnia: siedem dni i pięć posiłków dziennie"
        >
          <div className="illustration-top">
            <span className="eyebrow">Mniej zastanawiania</span>
            <Salad className="shrink-0" size={34} strokeWidth={1.5} aria-hidden="true" />
          </div>
          <h2>Więcej równowagi.</h2>
          <div className="week-strip" aria-hidden="true">
            {['Pon', 'Wt', 'Śr', 'Czw', 'Pt', 'Sob', 'Nd'].map((day, index) => (
              <div className={index === 2 ? 'selected' : ''} key={day}>
                <span>{day}</span>
                <span className="day-seed" />
              </div>
            ))}
          </div>
          <div className="meal-pattern" aria-hidden="true">
            {['Śniadanie', 'II śniadanie', 'Obiad', 'Przekąska', 'Kolacja'].map((meal, i) => (
              <div key={meal}>
                <span className={`meal-circle ${mealAccents[i]}`} />
                <span>{meal}</span>
                <span className="pattern-line" />
              </div>
            ))}
          </div>
          <div className="illustration-bottom">
            <span>7 dni, 5 posiłków dziennie</span>
            <Leaf size={19} aria-hidden="true" />
          </div>
        </div>
      </section>
      <section className="intro-section" aria-labelledby="start-heading">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Prosto od początku</span>
            <h2 id="start-heading">Dobry plan bierze Cię pod uwagę.</h2>
          </div>
          <p>Trzy rzeczy, które pomagają poukładać tydzień.</p>
        </div>
        <div className="feature-grid">
          <article className="feature-card">
            <SlidersHorizontal aria-hidden="true" />
            <span className="feature-number">01 / PROFIL</span>
            <h3>Twoje cele, Twoje zasady</h3>
            <p>Potrzeby energetyczne, alergeny i preferencje wyznaczają ramy jadłospisu.</p>
          </article>
          <article className="feature-card">
            <CalendarDays aria-hidden="true" />
            <span className="feature-number">02 / PLAN</span>
            <h3>Tydzień w jednym miejscu</h3>
            <p>Siedem dni posiłków. Sprawdź propozycję i zaakceptuj plan, który Ci odpowiada.</p>
          </article>
          <article className="feature-card">
            <Wallet aria-hidden="true" />
            <span className="feature-number">03 / BUDŻET</span>
            <h3>Wiesz, na czym stoisz</h3>
            <p>Tygodniowy limit jest częścią planowania. Cenę poznajesz przed zamówieniem.</p>
          </article>
        </div>
      </section>
    </>
  );
}
