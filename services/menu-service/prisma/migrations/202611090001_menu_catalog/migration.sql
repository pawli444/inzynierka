CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TYPE "MealCategory" AS ENUM (
  'BREAKFAST',
  'SECOND_BREAKFAST',
  'LUNCH',
  'SNACK',
  'DINNER'
);

CREATE TABLE "Meal" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "category" "MealCategory" NOT NULL,
  "pricePln" INTEGER NOT NULL,
  "weightG" INTEGER NOT NULL,
  "calories" INTEGER NOT NULL,
  "proteinG" DECIMAL(6,2) NOT NULL,
  "carbsG" DECIMAL(6,2) NOT NULL,
  "fatG" DECIMAL(6,2) NOT NULL,
  "fiberG" DECIMAL(6,2),
  "imageUrl" TEXT,
  "isAvailable" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "prepTimeMin" INTEGER,
  "dietTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "source" TEXT,
  "sourceUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Meal_price_positive" CHECK ("pricePln" > 0),
  CONSTRAINT "Meal_weight_positive" CHECK ("weightG" > 0),
  CONSTRAINT "Meal_nutrition_nonnegative" CHECK (
    "calories" >= 0 AND "proteinG" >= 0 AND "carbsG" >= 0 AND "fatG" >= 0
  )
);

CREATE UNIQUE INDEX "Meal_slug_key" ON "Meal"("slug");
CREATE INDEX "Meal_category_isAvailable_idx" ON "Meal"("category", "isAvailable");
CREATE INDEX "Meal_calories_idx" ON "Meal"("calories");
CREATE INDEX "Meal_pricePln_idx" ON "Meal"("pricePln");
CREATE INDEX "Meal_dietTags_gin_idx" ON "Meal" USING GIN ("dietTags");
CREATE INDEX "Meal_search_idx" ON "Meal" USING GIN (
  to_tsvector('simple', coalesce("name", '') || ' ' || coalesce("description", ''))
);

CREATE TABLE "MenuState" (
  "id" INTEGER PRIMARY KEY DEFAULT 1,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MenuState_singleton" CHECK ("id" = 1)
);

INSERT INTO "MenuState" ("id", "version") VALUES (1, 1);

CREATE TABLE "Ingredient" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "caloriesPer100g" INTEGER NOT NULL,
  "proteinPer100g" DECIMAL(6,2) NOT NULL,
  "carbsPer100g" DECIMAL(6,2) NOT NULL,
  "fatPer100g" DECIMAL(6,2) NOT NULL,
  "fiberPer100g" DECIMAL(6,2),
  "source" TEXT NOT NULL,
  "sourceRef" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Ingredient_nutrition_nonnegative" CHECK (
    "caloriesPer100g" >= 0 AND "proteinPer100g" >= 0 AND
    "carbsPer100g" >= 0 AND "fatPer100g" >= 0
  )
);

CREATE UNIQUE INDEX "Ingredient_code_key" ON "Ingredient"("code");
CREATE UNIQUE INDEX "Ingredient_name_key" ON "Ingredient"("name");

CREATE TABLE "MealIngredient" (
  "mealId" TEXT NOT NULL REFERENCES "Meal"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ingredientId" TEXT NOT NULL REFERENCES "Ingredient"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amountG" DECIMAL(7,2) NOT NULL,
  PRIMARY KEY ("mealId", "ingredientId"),
  CONSTRAINT "MealIngredient_amount_positive" CHECK ("amountG" > 0)
);

CREATE INDEX "MealIngredient_ingredientId_idx" ON "MealIngredient"("ingredientId");

CREATE TABLE "Allergen" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL
);

CREATE UNIQUE INDEX "Allergen_code_key" ON "Allergen"("code");

INSERT INTO "Allergen" ("code", "name") VALUES
  ('GLUTEN', 'Zboża zawierające gluten'),
  ('CRUSTACEANS', 'Skorupiaki'),
  ('EGGS', 'Jaja'),
  ('FISH', 'Ryby'),
  ('PEANUTS', 'Orzeszki ziemne'),
  ('SOY', 'Soja'),
  ('MILK', 'Mleko'),
  ('NUTS', 'Orzechy'),
  ('CELERY', 'Seler'),
  ('MUSTARD', 'Gorczyca'),
  ('SESAME', 'Nasiona sezamu'),
  ('SULPHITES', 'Dwutlenek siarki i siarczyny'),
  ('LUPIN', 'Łubin'),
  ('MOLLUSCS', 'Mięczaki');

CREATE TABLE "MealAllergen" (
  "mealId" TEXT NOT NULL REFERENCES "Meal"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "allergenId" TEXT NOT NULL REFERENCES "Allergen"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("mealId", "allergenId")
);

CREATE INDEX "MealAllergen_allergenId_idx" ON "MealAllergen"("allergenId");

CREATE TABLE "MealPriceHistory" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "mealId" TEXT NOT NULL REFERENCES "Meal"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "oldPricePln" INTEGER NOT NULL,
  "newPricePln" INTEGER NOT NULL,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "MealPriceHistory_mealId_changedAt_idx"
  ON "MealPriceHistory"("mealId", "changedAt");

CREATE TABLE "OutboxEvent" (
  "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "type" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "publishedAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3),
  "lastError" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "OutboxEvent_aggregateId_sequence_key"
  ON "OutboxEvent"("aggregateId", "sequence");
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx"
  ON "OutboxEvent"("status", "nextAttemptAt");

CREATE OR REPLACE FUNCTION menu_before_meal_update() RETURNS trigger AS $$
BEGIN
  IF ROW(
    NEW."slug", NEW."name", NEW."description", NEW."category", NEW."pricePln",
    NEW."weightG", NEW."calories", NEW."proteinG", NEW."carbsG", NEW."fatG",
    NEW."fiberG", NEW."imageUrl", NEW."isAvailable", NEW."prepTimeMin",
    NEW."dietTags", NEW."source", NEW."sourceUrl"
  ) IS DISTINCT FROM ROW(
    OLD."slug", OLD."name", OLD."description", OLD."category", OLD."pricePln",
    OLD."weightG", OLD."calories", OLD."proteinG", OLD."carbsG", OLD."fatG",
    OLD."fiberG", OLD."imageUrl", OLD."isAvailable", OLD."prepTimeMin",
    OLD."dietTags", OLD."source", OLD."sourceUrl"
  ) THEN
    NEW."version" := OLD."version" + 1;
  END IF;
  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Meal_before_update"
BEFORE UPDATE ON "Meal"
FOR EACH ROW EXECUTE FUNCTION menu_before_meal_update();

CREATE OR REPLACE FUNCTION menu_record_meal_change() RETURNS trigger AS $$
DECLARE
  next_menu_version INTEGER;
  changed_meal_id TEXT;
  changed_meal_version INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."version" = OLD."version" THEN
    RETURN NEW;
  END IF;

  changed_meal_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."id" ELSE NEW."id" END;
  changed_meal_version := CASE
    WHEN TG_OP = 'DELETE' THEN OLD."version" + 1
    ELSE NEW."version"
  END;

  UPDATE "MenuState"
  SET "version" = "version" + 1, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "id" = 1
  RETURNING "version" INTO next_menu_version;

  INSERT INTO "OutboxEvent" ("type", "payload", "aggregateId", "sequence")
  VALUES (
    'menu.updated',
    jsonb_build_object(
      'mealId', changed_meal_id,
      'mealVersion', changed_meal_version,
      'menuVersion', next_menu_version,
      'operation', TG_OP
    ),
    changed_meal_id,
    changed_meal_version
  )
  ON CONFLICT ("aggregateId", "sequence") DO NOTHING;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Meal_record_change"
AFTER INSERT OR UPDATE OR DELETE ON "Meal"
FOR EACH ROW EXECUTE FUNCTION menu_record_meal_change();

CREATE OR REPLACE FUNCTION menu_record_price_change() RETURNS trigger AS $$
BEGIN
  IF NEW."pricePln" IS DISTINCT FROM OLD."pricePln" THEN
    INSERT INTO "MealPriceHistory" ("mealId", "oldPricePln", "newPricePln")
    VALUES (NEW."id", OLD."pricePln", NEW."pricePln");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Meal_record_price_change"
AFTER UPDATE ON "Meal"
FOR EACH ROW EXECUTE FUNCTION menu_record_price_change();

CREATE OR REPLACE FUNCTION menu_recalculate_meal(target_meal_id TEXT) RETURNS void AS $$
BEGIN
  UPDATE "Meal" AS meal
  SET
    "weightG" = totals.weight_g,
    "calories" = totals.calories,
    "proteinG" = totals.protein_g,
    "carbsG" = totals.carbs_g,
    "fatG" = totals.fat_g,
    "fiberG" = totals.fiber_g
  FROM (
    SELECT
      mi."mealId" AS meal_id,
      GREATEST(1, ROUND(SUM(mi."amountG"))::INTEGER) AS weight_g,
      ROUND(SUM(mi."amountG" * ingredient."caloriesPer100g" / 100.0))::INTEGER AS calories,
      ROUND(SUM(mi."amountG" * ingredient."proteinPer100g" / 100.0), 2) AS protein_g,
      ROUND(SUM(mi."amountG" * ingredient."carbsPer100g" / 100.0), 2) AS carbs_g,
      ROUND(SUM(mi."amountG" * ingredient."fatPer100g" / 100.0), 2) AS fat_g,
      ROUND(SUM(mi."amountG" * COALESCE(ingredient."fiberPer100g", 0) / 100.0), 2) AS fiber_g
    FROM "MealIngredient" mi
    JOIN "Ingredient" ingredient ON ingredient."id" = mi."ingredientId"
    WHERE mi."mealId" = target_meal_id
    GROUP BY mi."mealId"
  ) totals
  WHERE meal."id" = totals.meal_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION menu_after_meal_ingredient_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM menu_recalculate_meal(OLD."mealId");
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW."mealId" IS DISTINCT FROM OLD."mealId") THEN
    PERFORM menu_recalculate_meal(NEW."mealId");
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "MealIngredient_recalculate"
AFTER INSERT OR UPDATE OR DELETE ON "MealIngredient"
FOR EACH ROW EXECUTE FUNCTION menu_after_meal_ingredient_change();

CREATE OR REPLACE FUNCTION menu_after_ingredient_nutrition_change() RETURNS trigger AS $$
DECLARE
  linked_meal RECORD;
BEGIN
  IF ROW(NEW."caloriesPer100g", NEW."proteinPer100g", NEW."carbsPer100g", NEW."fatPer100g", NEW."fiberPer100g")
     IS DISTINCT FROM
     ROW(OLD."caloriesPer100g", OLD."proteinPer100g", OLD."carbsPer100g", OLD."fatPer100g", OLD."fiberPer100g") THEN
    FOR linked_meal IN SELECT "mealId" FROM "MealIngredient" WHERE "ingredientId" = NEW."id" LOOP
      PERFORM menu_recalculate_meal(linked_meal."mealId");
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Ingredient_recalculate_meals"
AFTER UPDATE ON "Ingredient"
FOR EACH ROW EXECUTE FUNCTION menu_after_ingredient_nutrition_change();

CREATE OR REPLACE FUNCTION menu_touch_meal_from_allergen() RETURNS trigger AS $$
DECLARE
  touched_meal_id TEXT;
BEGIN
  touched_meal_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."mealId" ELSE NEW."mealId" END;
  UPDATE "Meal"
  SET "version" = "version" + 1, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "id" = touched_meal_id;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "MealAllergen_touch_meal"
AFTER INSERT OR DELETE ON "MealAllergen"
FOR EACH ROW EXECUTE FUNCTION menu_touch_meal_from_allergen();
