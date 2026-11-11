-- Upgrade legacy payload-only rows once; publication/replay reuses this envelope.
UPDATE "OutboxEvent" SET payload = jsonb_build_object(
  'eventId', id, 'type', type, 'version', 1,
  'occurredAt', to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'correlationId', id, 'producer', 'menu-service', 'payload', payload
) WHERE NOT (payload ? 'eventId');

CREATE OR REPLACE FUNCTION menu_record_meal_change() RETURNS trigger AS $$
DECLARE
  next_menu_version INTEGER;
  changed_meal_id TEXT;
  changed_meal_version INTEGER;
  event_id TEXT := gen_random_uuid()::text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."version" = OLD."version" THEN RETURN NEW; END IF;
  changed_meal_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."id" ELSE NEW."id" END;
  changed_meal_version := CASE WHEN TG_OP = 'DELETE' THEN OLD."version" + 1 ELSE NEW."version" END;
  UPDATE "MenuState" SET "version" = "version" + 1, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = 1 RETURNING "version" INTO next_menu_version;
  INSERT INTO "OutboxEvent" (id, type, payload, "aggregateId", sequence) VALUES (
    event_id, 'menu.updated', jsonb_build_object(
      'eventId', event_id, 'type', 'menu.updated', 'version', 1,
      'occurredAt', to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'correlationId', event_id, 'producer', 'menu-service',
      'payload', jsonb_build_object('mealId', changed_meal_id, 'mealVersion', changed_meal_version,
        'menuVersion', next_menu_version, 'operation', TG_OP)
    ), changed_meal_id, changed_meal_version
  ) ON CONFLICT ("aggregateId", sequence) DO NOTHING;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;
