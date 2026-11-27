import {
  ArrowRight,
  CalendarDays,
  ChefHat,
  Heart,
  Salad,
  SlidersHorizontal,
  Truck,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usePageTitle } from '../hooks/use-page-title';

const sections = [
  {
    title: 'Zobacz, co jest w menu',
    text: 'Przejrzyj dania, składniki i alergeny.',
    icon: ChefHat,
    link: '/menu',
    action: 'Przeglądaj dania',
  },
  {
    title: 'Ułóż swój jadłospis',
    text: 'Wybierz okres, przejrzyj każdy dzień i podmień danie, na które masz ochotę.',
    icon: CalendarDays,
    link: '/meal-plan',
    action: 'Zaplanuj posiłki',
  },
  {
    title: 'Dopasuj dzień dostawy',
    text: 'Jeśli zmienią Ci się plany, przełóż dostawę przed terminem widocznym w koncie.',
    icon: Truck,
    link: '/deliveries',
    action: 'Moje dostawy',
  },
];

export function HomePage() {
  const { user } = useAuth();
  usePageTitle(
    'Catering dopasowany do Twojego kalendarza',
    'Poznaj menu NutriPlan i ułóż jadłospis na 7, 14 lub 28 dni. Przejrzyj posiłki i sprawdź cenę przed zamówieniem.',
  );
  return (
    <>
      <section className="catering-hero">
        <div className="catering-hero-copy">
          <h1>
            Co dziś <em>na obiad?</em>
          </h1>
          <p>
            Wybierz okres, przejrzyj posiłki i ułóż jadłospis w swoim rytmie. Cena każdego tygodnia
            jest widoczna przed zamówieniem.
          </p>
          <div className="catering-hero-actions">
            <Link className="button catering-primary" to="/menu">
              Zobacz menu <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link className="button catering-secondary" to={user ? '/meal-plan' : '/register'}>
              Ułóż jadłospis
            </Link>
          </div>
          <div className="catering-periods" aria-label="Dostępne okresy planowania">
            <span>7 dni</span>
            <span>14 dni</span>
            <span>28 dni</span>
          </div>
        </div>
        <img
          className="catering-hero-photo"
          src="/images/catering-hero.webp"
          alt="Dwa pudełka z gotowymi posiłkami, pieczonymi warzywami i świeżymi ziołami"
          width="1100"
          height="1100"
          fetchPriority="high"
        />
      </section>
      <section className="catering-week-preview" aria-labelledby="week-preview-heading">
        <div>
          <h2 id="week-preview-heading">Twój tydzień. Dobrze odżywiony.</h2>
          <p>
            Ułóż jadłospis z dań, które lubisz, przejrzyj każdy dzień i sprawdź cenę przed
            zamówieniem.
          </p>
          <div className="catering-preview-links">
            <Link className="text-link" to="/how-it-works">
              Jak to działa i ile kosztuje
            </Link>
            <Link className="text-link" to="/calculator">
              Kalkulator kalorii 18+
            </Link>
          </div>
        </div>
        <div className="week-illustration">
          <div className="illustration-top">
            <h3>Przykładowy tydzień</h3>
            <Salad size={30} aria-hidden="true" />
          </div>
          <div className="week-strip" aria-hidden="true">
            {['Pon', 'Wt', 'Śr', 'Czw', 'Pt', 'Sob', 'Nd'].map((day) => (
              <span key={day} className={day === 'Śr' ? 'selected' : undefined}>
                {day}
              </span>
            ))}
          </div>
          <ul className="meal-pattern">
            {['Śniadanie', 'II śniadanie', 'Obiad', 'Podwieczorek', 'Kolacja'].map((meal) => (
              <li key={meal}>
                <span aria-hidden="true" />
                {meal}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="catering-guide" aria-labelledby="guide-heading">
        <h2 id="guide-heading">Od menu do dostawy</h2>
        <div className="catering-guide-grid">
          {sections.map(({ title, text, icon: Icon, link, action }) => (
            <article key={link}>
              <Icon size={24} aria-hidden="true" />
              <h3>{title}</h3>
              <p>{text}</p>
              <Link to={link} className="text-link">
                {action} <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </article>
          ))}
        </div>
      </section>
      <section className="catering-guide catering-benefits" aria-labelledby="benefits-heading">
        <h2 id="benefits-heading">Dobry plan bierze Cię pod uwagę.</h2>
        <div className="catering-guide-grid">
          <article>
            <SlidersHorizontal size={24} aria-hidden="true" />
            <h3>Profil i preferencje</h3>
            <p>Jadłospis uwzględnia alergeny i preferencje zapisane w profilu.</p>
          </article>
          <article>
            <Heart size={24} aria-hidden="true" />
            <h3>Ulubione dania</h3>
            <p>Zapisz dania, do których chcesz wracać, albo wybierz obiad do konkretnego dnia.</p>
            <Link className="text-link" to={user ? '/menu?view=favorites' : '/menu?category=LUNCH'}>
              {user ? 'Zobacz ulubione' : 'Przejrzyj obiady'}{' '}
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </article>
          <article>
            <Wallet size={24} aria-hidden="true" />
            <h3>Budżet tygodnia</h3>
            <p>Tygodniowy limit jest częścią planowania. Cenę poznajesz przed zamówieniem.</p>
          </article>
        </div>
      </section>
    </>
  );
}
