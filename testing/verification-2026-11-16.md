# I-120 — weryfikacja 2026-11-16

Zadanie ukończono przez wdrożenie i rzeczywiste uruchomienie infrastruktury;
nie jest to samo odhaczenie wcześniej istniejących testów.

| Przebieg                                 | Zestawy | Testy   | Czas Jest | Przygotowanie | Testy z narzutem runnera |
| ---------------------------------------- | ------- | ------- | --------- | ------------- | ------------------------ |
| [Seed 1201](reports/i120-seed-1201.json) | 75      | 668/668 | 143,2 s   | 238,1 s       | 147,0 s                  |
| [Seed 1202](reports/i120-seed-1202.json) | 75      | 668/668 | 138,7 s   | 47,5 s        | 145,0 s                  |

Oba przebiegi wykonały wszystkie 441 testów jednostkowych i 227 integracyjnych
backendu w innej losowej kolejności. Obejmują osiem usług, biblioteki i szablon.
Brak pominiętych przypadków. Każdy korzystał z nowego projektu Compose,
pustego PostgreSQL/Redis i lokalnego SMTP.

Próg pięciu minut spełnia cały zestaw testów, a przy gotowych zależnościach
również uruchomienie wraz z przygotowaniem (47,5 + 145,0 = 192,5 s przed krótkim
sprzątaniem). Pierwszy build zawierał instalowanie zależności i generowanie
klientów Prisma; jego 238,1 s zapisano osobno. Nie jest to obietnica zbudowania
obrazu od zera i pobrania zależności w pięć minut.

## Kryteria I-120

- `docker-compose.test.yml` izoluje zależności na portach loopback. Automatyczny
  wariant offline dodaje osobny projekt i usuwa wszystkie publikowane porty.
- `libs/testing` zawiera pięć fabryk danych oraz tokeny dla trzech ról. Test
  domyślnego planu używa rzeczywistego `evaluatePlan` i sprawdza głębokie kopie.
- Reset usuwa dane i restartuje sekwencje w wybranym schemacie lokalnej bazy
  testowej. Integracje potwierdzają obsługę FK, zachowanie innego schematu i
  odmowę niebezpiecznej kaskady oraz wstrzyknięcia identyfikatora SQL.
- Stripe SDK, Groq przez natywny fetch i ORS przez rzeczywistego klienta są
  przechwytywane przez Nock. Mock SendGrid sprawdza faktycznie używaną
  konfigurację SMTP/TLS i potwierdzenie transportu Nodemailer. Lokalny SMTP
  jest również wykonywany do Mailpit w integracjach.
- Projekty Jest mają wspólne `setupFiles` i `setupFilesAfterEnv`. `npm test`
  wykonuje wszystkie backendowe zestawy bez kluczy i prywatnego env.
- Przed każdym przebiegiem sprawdzono `internal: true` sieci oraz blokadę
  wychodzącego TCP. Wykonywanie testów nie ma dostępu do Internetu.
- Oba raporty potwierdzają pełny sukces i pomyślne sprzątanie własnego środowiska.

## Pozostałe kontrole

- ESLint oraz TypeScript backendu i frontendu przeszły.
- Vitest: 16 plików, 82/82 testy po ograniczeniu workerów jsdom do dwóch.
- Build frontendu przeszedł.
- Przebudowano produkcyjny gateway z manifestem nowego workspace i
  `npm ci --omit=dev`. Weryfikacja runtime potwierdziła brak Nock w obrazie oraz
  prawidłowy import wspólnego kodu z readonly i ograniczonym tmpfs.
- `npm audit --audit-level=high`: 0 High/Critical, 29 Moderate.
- Workflow GitHub pozostają wyłączone; I-121…I-127 nie zostały odhaczone
  na podstawie tego zestawu zmian.

[Uruchomienie, helpery i granice pomiaru](README.md).
