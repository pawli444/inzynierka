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
  mealsPerDay     Int           @default(5)
  weeklyBudgetPln Int?          // grosze; ograniczenie budżetowe optymalizacji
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
  isDefault  Boolean @default(false)
  user       User    @relation(fields: [userId], references: [id], onDelete: Cascade)
}
```

### Wzory obliczeniowe (implementacja w `services/nutrition-calculator.js`)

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

**Zabezpieczenie:** cel kaloryczny nie może zejść poniżej BMR (mężczyźni min. 1500 kcal,
kobiety min. 1200 kcal) — twarda walidacja + komunikat w UI.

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
  code  String @unique     // GLUTEN, LACTOSE, NUTS, EGGS, SOY, FISH, SHELLFISH, SESAME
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
  solveTimeMs     Int
  feasible        Boolean
  objectiveValue  Decimal   @db.Decimal(12,4)
  calorieMape     Decimal   @db.Decimal(6,3)
  macroMape       Decimal   @db.Decimal(6,3)
  totalCostPln    Int
  diversityScore  Decimal   @db.Decimal(5,4)
  constraintViolations Int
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
  mealPlanId     String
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
  createdAt DateTime    @default(now())
  order     Order       @relation(fields: [orderId], references: [id], onDelete: Cascade)
}

model OutboxEvent {
  id          String   @id @default(uuid())
  type        String
  payload     Json
  publishedAt DateTime?
  attempts    Int      @default(0)
  createdAt   DateTime @default(now())
  @@index([publishedAt])
}
```

### Dozwolone przejścia statusów

```
PENDING_PAYMENT → PAID → CONFIRMED → IN_PREPARATION → OUT_FOR_DELIVERY → DELIVERED
PENDING_PAYMENT → CANCELLED
PAID | CONFIRMED  → CANCELLED → REFUNDED
```

Przejścia egzekwowane w warstwie serwisu przez maszynę stanów — próba nielegalnego przejścia
zwraca `409 Conflict` z kodem `INVALID_STATE_TRANSITION`.

---

## 3.5. payments-service

```prisma
model Payment {
  id                    String        @id @default(uuid())
  orderId               String        @unique
  userId                String
  stripeSessionId       String?       @unique
  stripePaymentIntentId String?       @unique
  amountPln             Int
  currency              String        @default("PLN")
  status                PaymentStatus @default(CREATED)
  failureReason         String?
  createdAt             DateTime      @default(now())
  updatedAt             DateTime      @updatedAt
  refunds               Refund[]
}

enum PaymentStatus { CREATED PROCESSING SUCCEEDED FAILED REFUNDED }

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

Wysyłka z **ponawianiem wykładniczym** (1 min → 5 min → 15 min, max 3 próby),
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
  latitude      Decimal        @db.Decimal(9,6)
  longitude     Decimal        @db.Decimal(9,6)
  status        DeliveryStatus @default(SCHEDULED)
  timeWindowFrom String?                        // "06:00"
  timeWindowTo   String?                        // "10:00"
  routeStop     RouteStop?
  createdAt     DateTime       @default(now())
  @@index([deliveryDate, status])
}

enum DeliveryStatus { SCHEDULED ASSIGNED IN_TRANSIT DELIVERED FAILED }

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
  cacheKey   String   @unique      // hash posortowanej listy współrzędnych
  matrix     Json
  createdAt  DateTime @default(now())
  expiresAt  DateTime
}
```

> Cache macierzy odległości jest obowiązkowy — darmowy tier OpenRouteService ma limit
> **~40 zapytań/min i 500/dzień** dla endpointu Matrix. Bez cache testy obciążeniowe
> wyczerpią limit w kilkanaście sekund.

---

## 3.8. Dane testowe (seed)

Minimalny zestaw potrzebny do sensownej optymalizacji i demonstracji:

| Zbiór | Ilość | Uwagi |
|---|---|---|
| Posiłki | **min. 150, docelowo 300** | rozłożone po kategoriach: śniadania 40, II śniadania 40, obiady 80, przekąski 60, kolacje 80 |
| Składniki | ~200 | z wartościami odżywczymi na 100 g |
| Alergeny | 8 | 8 głównych alergenów UE |
| Użytkownicy | 10 | po ~3 na każdy cel + 1 admin + 1 kurier |
| Adresy | 30 | rozrzucone w promieniu ~15 km od depotu (do testu tras) |

**Krytyczne:** pula posiłków musi mieć **zróżnicowaną kaloryczność w każdej kategorii**
(np. obiady 350–900 kcal). Jeśli wszystkie obiady mają ~600 kcal, solver nie ma czego optymalizować,
a porównanie MILP vs. GA nie pokaże różnic. To najczęstszy błąd w tego typu projektach.

Źródło danych: własny CSV oparty o tabele wartości odżywczych (np. USDA FoodData Central
lub tabele IŻŻ). Skrypt `services/menu-service/prisma/seed.ts` importuje `data/meals.csv`.
