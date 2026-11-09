CREATE INDEX "Ingredient_search_idx" ON "Ingredient" USING GIN (
  to_tsvector('simple', coalesce("name", ''))
);
