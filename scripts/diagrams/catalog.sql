SELECT json_build_object(
  'columns', (
    SELECT json_agg(c ORDER BY c.table_name, c.ordinal_position)
    FROM (
      SELECT table_name, column_name, data_type, udt_name, is_nullable,
             column_default, character_maximum_length, numeric_precision, numeric_scale, ordinal_position
      FROM information_schema.columns WHERE table_schema='public'
    ) c
  ),
  'constraints', (
    SELECT json_agg(c ORDER BY c.table_name, c.name)
    FROM (
      SELECT t.relname AS table_name, con.conname AS name, con.contype AS kind,
        rt.relname AS referenced_table,
        ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(num, ord)
          JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.num ORDER BY k.ord) AS columns,
        ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(num, ord)
          JOIN pg_attribute a ON a.attrelid=con.confrelid AND a.attnum=k.num ORDER BY k.ord) AS referenced_columns,
        pg_get_constraintdef(con.oid) AS definition
      FROM pg_constraint con JOIN pg_class t ON t.oid=con.conrelid
        JOIN pg_namespace n ON n.oid=t.relnamespace
        LEFT JOIN pg_class rt ON rt.oid=con.confrelid WHERE n.nspname='public'
    ) c
  ),
  'indexes', (
    SELECT json_agg(i ORDER BY i.table_name, i.name)
    FROM (
      SELECT t.relname AS table_name, idx.relname AS name, i.indisunique AS is_unique,
        i.indisprimary AS is_primary, i.indpred IS NOT NULL AS is_partial,
        ARRAY(SELECT a.attname FROM unnest(i.indkey) WITH ORDINALITY k(num, ord)
          JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num
          WHERE k.ord <= i.indnkeyatts ORDER BY k.ord) AS columns,
        pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid
        JOIN pg_class idx ON idx.oid=i.indexrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE n.nspname='public'
    ) i
  )
);
