# 03. Model danych

Każdy mikroserwis posiada **własną bazę** w tej samej instancji PostgreSQL
(`nutriplan_users`, `nutriplan_menu`, `nutriplan_orders`, `nutriplan_recommendations`,
`nutriplan_payments`, `nutriplan_notifications`, `nutriplan_delivery`).
ORM: **Prisma** (parametryzowane zapytania → ochrona przed SQL Injection).

Konwencje: klucze główne `uuid`, pola `createdAt` / `updatedAt` w każdej encji,
kwoty pieniężne jako `Int` w groszach (nigdy `Float`), makroskładniki jako `Decimal`.

---

## 3.1. users-service

```prisma
model User {
  id            String   @id @default(uuid())
  email         String   @unique
  passwordHash  String
  firstName     String
  lastName      String
  role          Role     @default(CLIENT)
  emailVerified Boolean  @default(false)
  isActive      Boolean  @default(true)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  profile       NutritionProfile?
  refreshTokens RefreshToken[]
  addresses     Address[]
  restrictions  UserRestriction[]
}

enum Role { CLIENT ADMIN COURIER }

model RefreshToken {
  id         String    @id @default(uuid())
  userId     String
  tokenHash  String    @unique      // przechowujemy hash, nie token
  familyId   String                 // rodzina tokenów — wykrywanie reuse
  expiresAt  DateTime
  revokedAt  DateTime?
  userAgent  String?
  ipAddress  String?
  createdAt  DateTime  @default(now())

  user       User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId, familyId])
}

model NutritionProfile {
  id              String        @id @default(uuid())
  userId          String        @unique
  version         Int           @default(1) // rośnie również przy zmianie restrykcji
  sex             Sex
  birthDate       DateTime
  heightCm        Int
  weightKg        Decimal       @db.Decimal(5,2)
  activityLevel   ActivityLevel
  goal            Goal
  // wyliczane i zamrażane przy zapisie profilu
  bmr             Int
  tdee            Int
  targetCalories  Int
  targetProteinG  Int
  targetCarbsG    Int
  targetFatG      Int
  mealsPerDay     Int           @default(5) // walidacja MVP: wyłącznie 5
  weeklyBudgetPln Int           @default(70000) // grosze; jawny limit 700 zł, zmienny przez użytkownika
  updatedAt       DateTime      @updatedAt

  user            User          @relation(fields: [userId], references: [id], onDelete: Cascade)
}

enum Sex { MALE FEMALE }
enum Goal { WEIGHT_LOSS MUSCLE_GAIN MAINTENANCE }
enum ActivityLevel { SEDENTARY LIGHT MODERATE ACTIVE VERY_ACTIVE }

model UserRestriction {
  id      String          @id @default(uuid())
  userId  String
  type    RestrictionType
  value   String          // np. "GLUTEN", "VEGETARIAN", "brokuły"
  user    User            @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([userId, type, value])
}

enum RestrictionType { ALLERGEN DIET_TYPE DISLIKED_INGREDIENT }

model Address {
  id         String  @id @default(uuid())
  userId     String
  label      String  @default("Domyślny")
  street     String
  city       String
  postalCode String
  latitude   Decimal? @db.Decimal(9,6)   // geokodowanie przez ORS przy zapisie
  longitude  Decimal? @db.Decimal(9,6)
  verificationStatus String @default("PENDING") // weryfikacja adresu; geokodowanie dostawy w delivery-service
  isDefault  Boolean @default(false)
  user       User    @relation(fields: [userId], references: [id], onDelete: Cascade)
}
```

### Wzory obliczeniowe (implementacja w `services/nutrition-calculator.ts`)

**BMR — Mifflin-St Jeor:**
```
mężczyzna: BMR = 10·waga[kg] + 6,25·wzrost[cm] − 5·wiek + 5
kobieta:   BMR = 10·waga[kg] + 6,25·wzrost[cm] − 5·wiek − 161
```

**TDEE = BMR × współczynnik aktywności:**

| Poziom | Współczynnik |
|---|---|
| SEDENTARY (praca siedząca, brak treningów) | 1,2 |
| LIGHT (1–3 treningi/tydz.) | 1,375 |
| MODERATE (3–5 treningów/tydz.) | 1,55 |
| ACTIVE (6–7 treningów/tydz.) | 1,725 |
| VERY_ACTIVE (praca fizyczna + treningi) | 1,9 |

**Cel kaloryczny:**

| Cel | Modyfikacja | Rozkład makro (B/W/T) |
|---|---|---|
| WEIGHT_LOSS | TDEE − 20 % | 30 / 40 / 30 |
| MAINTENANCE | TDEE | 25 / 45 / 30 |
| MUSCLE_GAIN | TDEE + 15 % | 30 / 45 / 25 |

Przeliczenie: 1 g białka = 4 kcal, 1 g węglowodanów = 4 kcal, 1 g tłuszczu = 9 kcal.

**Reguła prototypu:** `targetCalories = max(wynik wg celu, BMR, minimumKonfiguracyjne)`;
minimum konfiguracyjne wynosi 1500 kcal dla mężczyzn i 1200 kcal dla kobiet.
Stosuj tę samą regułę w API i podglądzie UI, a cele makro licz od końcowej wartości.
To uproszczenie projektowe dla profili 18+, nie gwarancja bezpieczeństwa żywieniowego;
dobór wzoru i ograniczenia stosowania opisz ze źródłami w pracy.

---

## 3.2. menu-service

```prisma
model Meal {
  id            String       @id @default(uuid())
  name          String
  description   String
  category      MealCategory
  pricePln      Int                       // grosze
  weightG       Int
  calories      Int
  proteinG      Decimal      @db.Decimal(6,2)
  carbsG        Decimal      @db.Decimal(6,2)
  fatG          Decimal      @db.Decimal(6,2)
  fiberG        Decimal?     @db.Decimal(6,2)
  imageUrl      String?
  isAvailable   Boolean      @default(true)
  version       Int          @default(1)
  prepTimeMin   Int?
  dietTags      String[]                  // ["VEGETARIAN","VEGAN","GLUTEN_FREE","KETO"]
  createdAt     DateTime     @default(now())
  updatedAt     DateTime     @updatedAt

  ingredients   MealIngredient[]
  allergens     MealAllergen[]

  @@index([category, isAvailable])
  @@index([calories])
}

enum MealCategory { BREAKFAST SECOND_BREAKFAST LUNCH SNACK DINNER }

model MenuState {
  id        Int      @id @default(1) // jeden rekord wersji katalogu
  version   Int      @default(1)
  updatedAt DateTime @updatedAt
}

model Ingredient {
  id           String @id @default(uuid())
  name         String @unique
  caloriesPer100g Int
  proteinPer100g  Decimal @db.Decimal(6,2)
  carbsPer100g    Decimal @db.Decimal(6,2)
  fatPer100g      Decimal @db.Decimal(6,2)
  meals        MealIngredient[]
}

model MealIngredient {
  mealId       String
  ingredientId String
  amountG      Decimal @db.Decimal(7,2)
  meal         Meal       @relation(fields: [mealId], references: [id], onDelete: Cascade)
  ingredient   Ingredient @relation(fields: [ingredientId], references: [id])
  @@id([mealId, ingredientId])
}

model Allergen {
  id    String @id @default(uuid())
  code  String @unique     // jeden ze wspólnych 14 kodów opisanych poniżej
  name  String
  meals MealAllergen[]
}

model MealAllergen {
  mealId     String
  allergenId String
  meal       Meal     @relation(fields: [mealId], references: [id], onDelete: Cascade)
  allergen   Allergen @relation(fields: [allergenId], references: [id])
  @@id([mealId, allergenId])
}
```

Słownik 14 kategorii: `GLUTEN`, `CRUSTACEANS`, `EGGS`, `FISH`, `PEANUTS`, `SOY`,
`MILK`, `NUTS`, `CELERY`, `MUSTARD`, `SESAME`, `SULPHITES`, `LUPIN`, `MOLLUSCS`.
Kody i opisy są wspólne dla menu, profilu, importu i ewaluatora. `MILK` oznacza
kategorię mleka; `LACTOSE_FREE` pozostaje osobnym tagiem diety i nie zastępuje filtra MILK.
Podstawa słownika: [Komisja Europejska — alergeny](https://food.ec.europa.eu/food-safety/campaign-2026/allergies_en).

> **Ważne dla optymalizacji:** makro posiłku jest **denormalizowane** (zapisane wprost na `Meal`),
> a nie liczone w locie ze składników. Solver pobiera pulę posiłków jednym zapytaniem
> i nie może wykonywać N+1 zapytań. Spójność zapewnia hook przeliczający makro
> przy zmianie składu posiłku.

---

## 3.3. recommendations-service

```prisma
model MealPlan {
  id             String     @id @default(uuid())
  userId         String
  weekStart      DateTime   @db.Date
  status         PlanStatus @default(DRAFT)
  algorithm      Algorithm                    // którym solverem wygenerowano
  targetCalories Int
  actualCalories Int
  totalCostPln   Int
  inputSnapshot  Json                         // profil, budżet, restrykcje, wagi, tolerancje, wersja menu
  acceptedAt     DateTime?
  // metryki jakości — zapisywane przy każdym wygenerowaniu
  calorieDeviationPct Decimal @db.Decimal(5,2)
  macroDeviationPct   Decimal @db.Decimal(5,2)
  diversityScore      Decimal @db.Decimal(5,4)
  solveTimeMs         Int
  feasible            Boolean
  createdAt      DateTime   @default(now())

  days           MealPlanDay[]
  @@index([userId, weekStart])
}

enum PlanStatus { DRAFT ACCEPTED ORDERED ARCHIVED }
enum Algorithm  { MILP GENETIC GREEDY_FALLBACK }

// ACCEPTED zamraża zawartość; ORDERED jest idempotentną projekcją order.created.
// Jeden plan można wykorzystać w jednym zamówieniu, także gdy ono później wygasło.

model MealPlanDay {
  id         String   @id @default(uuid())
  planId     String
  dayOfWeek  Int                    // 1..7
  date       DateTime @db.Date
  calories   Int
  proteinG   Decimal  @db.Decimal(6,2)
  carbsG     Decimal  @db.Decimal(6,2)
  fatG       Decimal  @db.Decimal(6,2)
  plan       MealPlan @relation(fields: [planId], references: [id], onDelete: Cascade)
  items      MealPlanItem[]
  @@unique([planId, dayOfWeek])
}

model MealPlanItem {
  id        String       @id @default(uuid())
  dayId     String
  slot      MealCategory
  mealId    String                    // referencja logiczna do menu-service
  mealName  String                    // snapshot — plan musi być czytelny bez menu-service
  calories  Int
  proteinG  Decimal      @db.Decimal(6,2)
  carbsG    Decimal      @db.Decimal(6,2)
  fatG      Decimal      @db.Decimal(6,2)
  pricePln  Int
  allergenCodes String[]             // snapshot wymagany do niezależnej walidacji C6
  mealVersion Int                    // wersja zaakceptowanej oferty
  isLocked  Boolean      @default(false)   // użytkownik przypiął posiłek przy re-optymalizacji
  day       MealPlanDay  @relation(fields: [dayId], references: [id], onDelete: Cascade)
}

model BenchmarkRun {
  id              String    @id @default(uuid())
  algorithm       Algorithm
  scenarioName    String              // np. "redukcja_1800kcal_menu300"
  menuSize        Int
  horizonDays     Int
  mealsPerDay     Int
  runIndex        Int                 // powtórzenie (GA jest stochastyczny)
  instanceId      String              // niezależna instancja w obrębie scenariusza
  split           String              // tuning | evaluation
  seed            String
  status          String              // OPTIMAL | FEASIBLE | INFEASIBLE | TIMEOUT | ERROR
  inputHash       String
  codeVersion     String
  timeLimitMs     Int
  solveTimeMs     Int
  feasible        Boolean
  objectiveValue  Decimal?  @db.Decimal(12,4)
  calorieMape     Decimal?  @db.Decimal(6,3)
  macroMape       Decimal?  @db.Decimal(6,3)
  totalCostPln    Int?
  diversityScore  Decimal?  @db.Decimal(5,4)
  constraintViolations Int?            // null, gdy metoda nie zwróciła kandydata
  params          Json                // parametry GA / solvera
  createdAt       DateTime  @default(now())
  @@index([scenarioName, algorithm])
}

model AiConversation {
  id        String   @id @default(uuid())
  userId    String
  title     String?
  createdAt DateTime @default(now())
  messages  AiMessage[]
}

model AiMessage {
  id             String        @id @default(uuid())
  conversationId String
  role           AiRole
  content        String        @db.Text
  tokensUsed     Int?
  latencyMs      Int?
  createdAt      DateTime      @default(now())
  conversation   AiConversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
}

enum AiRole { SYSTEM USER ASSISTANT }
```

---

## 3.4. orders-service

```prisma
model Order {
  id             String      @id @default(uuid())
  orderNumber    String      @unique          // czytelny, np. NP-2026-000123
  userId         String
  mealPlanId     String      @unique // autorytatywna ochrona jednego zamówienia na plan
  idempotencyKey String
  requestHash    String
  status         OrderStatus @default(PENDING_PAYMENT)
  subtotalPln    Int
  deliveryFeePln Int         @default(0)
  discountPln    Int         @default(0)
  totalPln       Int
  currency       String      @default("PLN")
  startDate      DateTime    @db.Date
  endDate        DateTime    @db.Date
  addressSnapshot Json                        // adres zamrożony w chwili zamówienia
  createdAt      DateTime    @default(now())
  updatedAt      DateTime    @updatedAt

  items          OrderItem[]
  history        OrderStatusHistory[]
  completedDeliveries CompletedDelivery[]
  @@unique([userId, idempotencyKey])
  @@index([userId, status])
}

enum OrderStatus {
  PENDING_PAYMENT
  PAID
  CONFIRMED
  IN_PREPARATION
  OUT_FOR_DELIVERY
  DELIVERED
  CANCELLED
  REFUNDED
}

model OrderItem {
  id         String   @id @default(uuid())
  orderId    String
  deliveryDate DateTime @db.Date
  slot       String
  mealId     String
  mealName   String
  quantity   Int      @default(1)
  unitPricePln Int
  order      Order    @relation(fields: [orderId], references: [id], onDelete: Cascade)
}

model OrderStatusHistory {
  id        String      @id @default(uuid())
  orderId   String
  from      OrderStatus?
  to        OrderStatus
  reason    String?
  sequence  Int         @default(1)
  actorId   String?     // administrator zmieniający status
  sourceEventId String? // potwierdzenie systemowe, np. payment.succeeded
  createdAt DateTime    @default(now())
  order     Order       @relation(fields: [orderId], references: [id], onDelete: Cascade)
  @@unique([orderId, sequence])
}

model OutboxEvent {
  id          String   @id @default(uuid())
  type        String
  payload     Json
  aggregateId String
  sequence    Int          // kolejność zmian agregatu w lokalnej bazie producenta
  publishedAt DateTime?              // pierwsze udane XADD; replay nie przesuwa tej daty
  attempts    Int      @default(0)
  nextAttemptAt DateTime?
  lastError   String?
  status      String   @default("PENDING") // PENDING | PUBLISHED | DEAD
  createdAt   DateTime @default(now())
  @@index([publishedAt])
  @@unique([aggregateId, sequence])
}

model CompletedDelivery {
  deliveryId  String   @id
  orderId     String
  deliveryDate DateTime @db.Date
  deliveredAt DateTime
  order       Order @relation(fields: [orderId], references: [id])
  @@unique([orderId, deliveryDate])
}
```

Ten model istnieje w **lokalnej bazie każdego producenta** zdarzeń biznesowych,
także payments, users, recommendations i delivery; nie jest współdzieloną tabelą.
Każdy konsument ma lokalny `ProcessedEvent` z kluczem `eventId` i `processedAt`.
Odbiorcy mają również lokalny `ConsumerFailure`: key (grupa/strumień/eventId lub
hash niepoprawnej wiadomości), oryginalne fields Streams, streamId, attempts,
status PENDING/DEAD/RETRYING, nextAttemptAt, lastError, firstSeenAt i updatedAt.
Po wyczerpaniu prób rekord DEAD musi być utrwalony w PostgreSQL przed XACK.
Ręczny redrive zachowuje eventId; stare wiadomości wymagają uzgodnienia stanu.
Zapis efektu obsługi i tego klucza musi być jedną transakcją, przed `XACK`.
`publishedAt` oznacza dopisanie do Redis Streams, a nie obsłużenie przez wszystkie serwisy.
Zachowujemy outbox 30 dni od pierwszego publishedAt, ProcessedEvent co najmniej 31 dni od processedAt; oczekujące
i DEAD wymagają jawnego rozstrzygnięcia, nie czyszczenia po 7 dniach. Replay zachowuje
eventId i kolejność producenta; procedura pełnej odbudowy jest w §2.5 architektury.

Zapis Order + outbox jest jedną transakcją. `UNIQUE(mealPlanId)` i klucz żądania
w orders rozwiązują duplikaty bez transakcji między serwisami. Recommendations
aktualizuje ORDERED po `order.created`; opóźniona projekcja nie umożliwia drugiego zamówienia.
ACCEPTED plan nie jest edytowany/usuwany, nie wraca do ACCEPTED po anulowaniu.
Ponowienie zakupu oznacza nowy plan na nowe daty i nową walidację.

### Dozwolone przejścia statusów

```
PENDING_PAYMENT → PAID → CONFIRMED → IN_PREPARATION → OUT_FOR_DELIVERY → DELIVERED
PENDING_PAYMENT → CANCELLED   (tylko potwierdzone payment.expired w MVP)
PAID | CONFIRMED  → CANCELLED → REFUNDED   (rozszerzenie I-068, poza podstawowym MVP)
```

Przejścia egzekwowane w warstwie serwisu przez maszynę stanów — próba nielegalnego przejścia
zwraca `409 Conflict` z kodem `INVALID_STATE_TRANSITION`.
Podstawowe przejścia administracyjne CONFIRMED → IN_PREPARATION → OUT_FOR_DELIVERY
należą do P0 I-056. To postęp całego tygodniowego zamówienia; DELIVERED następuje po
wszystkich różnych dniach dostawy zapisanych w CompletedDelivery. Szczegóły każdego dnia
mają osobne Delivery. Nie anulujemy zamówienia na podstawie lokalnego zegara ani pojedynczej
nieudanej próby zapłaty; sesję rozstrzyga Stripe. Ręczne anulowanie i zwroty są rozszerzeniem.
Zamówienie obejmuje wszystkie 35 pozycji zaakceptowanego planu na jego 7 dni; MVP
nie pozwala na częściowy tydzień ani dowolne przesuwanie dat podczas checkoutu.

---

## 3.5. payments-service

```prisma
model Payment {
  id                    String        @id @default(uuid())
  orderId               String        @unique
  userId                String
  stripeSessionId       String?       @unique
  stripePaymentIntentId String?       @unique
  sessionExpiresAt      DateTime?
  stripeCreateKey       String        @unique // stały klucz utworzenia sesji dla orderId
  stripeApiVersion      String                // wersja kontraktu również stała dla retry
  sessionCreateRequest  Json                  // niezmienne parametry, w tym expires_at i kwota
  sessionCreateHash     String                // hash niezależny od kolejności kluczy JSONB
  creationStartedAt     DateTime      @default(now())
  creationRetryUntil    DateTime              // MVP: do 25 min od zamiaru utworzenia
  requiresReview        Boolean       @default(false)
  amountPln             Int
  currency              String        @default("PLN")
  status                PaymentStatus @default(CREATED)
  failureReason         String?
  createdAt             DateTime      @default(now())
  updatedAt             DateTime      @updatedAt
  refunds               Refund[]
}

enum PaymentStatus { CREATED PROCESSING SUCCEEDED EXPIRED FAILED REFUNDED }

model Refund {
  id             String   @id @default(uuid())
  paymentId      String
  stripeRefundId String   @unique
  amountPln      Int
  reason         String?
  createdAt      DateTime @default(now())
  payment        Payment  @relation(fields: [paymentId], references: [id])
}

model ProcessedWebhook {
  stripeEventId String   @id            // klucz idempotencji
  type          String
  processedAt   DateTime @default(now())
}
```

MVP używa jednej Checkout Session na Order i płatności kartą. Nieudana próba jest
rejestrowana jako failureReason, ale nie kończy otwartej sesji. `checkout.session.completed`
z `payment_status=paid` potwierdza zapłatę; `checkout.session.expired` kończy nieopłaconą
sesję. Minimalne uzgadnianie stanu nierozstrzygniętych sesji jest obowiązkowym I-071.
Payment oraz stałe parametry utworzenia sesji zapisujemy **przed** żądaniem do Stripe.
Jeśli Stripe utworzył sesję, ale zapis jej ID się nie udał, retry w bezpiecznym oknie
używa tego samego klucza i dokładnie tego samego payloadu — także pierwotnego expires_at.
Automatyczne ponowienie tworzenia kończy się po 25 min; później brak ID wymaga
uzgodnienia z webhookiem lub ręcznej weryfikacji (requiresReview), bez nowego klucza
i bez przesuwania terminu. Nie obiecujemy wiecznej ważności idempotencji Stripe.

---

## 3.6. notifications-service

```prisma
model Notification {
  id           String             @id @default(uuid())
  userId       String
  channel      Channel            @default(EMAIL)
  template     String             // ORDER_CONFIRMATION, PAYMENT_SUCCESS, DELIVERY_TOMORROW...
  recipient    String
  subject      String
  payload      Json
  status       NotificationStatus @default(QUEUED)
  attempts     Int                @default(0)
  providerId   String?            // message-id z SendGrid
  errorMessage String?
  sentAt       DateTime?
  createdAt    DateTime           @default(now())
  @@index([status, createdAt])
}

enum Channel { EMAIL SMS PUSH }
enum NotificationStatus { QUEUED SENDING SENT FAILED DEAD_LETTER }

model ProcessedEvent {
  eventId     String   @id
  processedAt DateTime @default(now())
}
```

Wysyłka z **rosnącym opóźnieniem ponowień** (1 min → 5 min, max 3 próby łącznie; pierwsza od razu),
po wyczerpaniu prób status `DEAD_LETTER` i wpis w logu do ręcznej analizy.

---

## 3.7. delivery-service

```prisma
model Delivery {
  id            String         @id @default(uuid())
  orderId       String
  userId        String
  deliveryDate  DateTime       @db.Date
  address       Json
  latitude      Decimal?       @db.Decimal(9,6)
  longitude     Decimal?       @db.Decimal(9,6)
  geocodingStatus String       @default("PENDING") // PENDING | VERIFIED | FAILED
  status        DeliveryStatus @default(SCHEDULED)
  timeWindowFrom String?                        // "06:00"
  timeWindowTo   String?                        // "10:00"
  routeStop     RouteStop?
  createdAt     DateTime       @default(now())
  @@index([deliveryDate, status])
  @@unique([orderId, deliveryDate])
}

enum DeliveryStatus { SCHEDULED ASSIGNED IN_TRANSIT DELIVERED FAILED CANCELLED }

model Route {
  id             String   @id @default(uuid())
  courierId      String
  date           DateTime @db.Date
  algorithm      String                  // NEAREST_NEIGHBOR | NN_2OPT
  totalDistanceM Int
  totalDurationS Int
  stopCount      Int
  computeTimeMs  Int
  depotLat       Decimal  @db.Decimal(9,6)
  depotLng       Decimal  @db.Decimal(9,6)
  createdAt      DateTime @default(now())
  stops          RouteStop[]
  @@unique([courierId, date])
}

model RouteStop {
  id            String   @id @default(uuid())
  routeId       String
  deliveryId    String   @unique
  sequence      Int
  legDistanceM  Int
  legDurationS  Int
  estimatedAt   DateTime?
  completedAt   DateTime?
  route         Route    @relation(fields: [routeId], references: [id], onDelete: Cascade)
  delivery      Delivery @relation(fields: [deliveryId], references: [id])
  @@unique([routeId, sequence])
}

model DistanceMatrixCache {
  id         String   @id @default(uuid())
  cacheKey   String   @unique      // hash listy współrzędnych w kolejności wejścia + profil/metryki
  points     Json                 // ta sama uporządkowana lista [lon,lat], depot pierwszy
  matrix     Json
  createdAt  DateTime @default(now())
  expiresAt  DateTime
}
```

> Cache macierzy odległości jest obowiązkowy. Limity ORS zależą od endpointu i konta;
> zapisz aktualne wartości z datą przy integracji. Testy obciążeniowe używają mocka.

Trasa obejmuje wyłącznie Delivery z geocodingStatus=VERIFIED oraz oboma współrzędnymi.
Nieznany adres pozostaje w weryfikacji i nie otrzymuje zmyślonych współrzędnych.
Indeksy wierszy/kolumn macierzy odpowiadają dokładnie zapisanej kolejności points;
przemieszanie wejścia wymaga nowego klucza lub jawnego przemapowania macierzy.

---

## 3.8. Dane testowe (seed)

Minimalny zestaw potrzebny do sensownej optymalizacji i demonstracji:

| Zbiór | Ilość | Uwagi |
|---|---|---|
| Posiłki | **min. 160, docelowo 300** | rozłożone po kategoriach: śniadania 40, II śniadania 40, obiady 80, przekąski 60, kolacje 80 |
| Składniki | ~200 | z wartościami odżywczymi na 100 g |
| Alergeny | 14 | wspólny słownik kategorii UE |
| Użytkownicy | 11 | po 3 na każdy cel + 1 admin + 1 kurier |
| Adresy | 30 | rozrzucone w promieniu ~15 km od depotu (do testu tras) |

**Krytyczne:** zróżnicowane kcal, makro, ceny i filtry pozwalają badać różne poziomy trudności.
Walidator sprawdza wykonalność reprezentatywnych profili w każdej kategorii, również
wegańskich i wegetariańskich. Brak różnic między metodami jest poprawnym wynikiem;
nie dobieramy danych po to, żeby wymusić zwycięzcę. Scenariusze badawcze mają własne,
wersjonowane instancje i jawny podział tuning/evaluation (dokument 04).

Źródło danych: własny CSV oparty o tabele wartości odżywczych (np. USDA FoodData Central
lub tabele IŻŻ). Skrypt `services/menu-service/prisma/seed.ts` importuje `data/meals.csv`.
