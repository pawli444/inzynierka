import { randomUUID } from 'node:crypto';
import { testDatabase, resetDatabase } from '../src/index.ts';

const db = testDatabase();
const schema = 'reset_' + randomUUID().replaceAll('-', '');
const other = schema + '_other';
beforeAll(async () => {
  await db.query(`CREATE SCHEMA "${schema}"; CREATE SCHEMA "${other}";
    CREATE TABLE "${schema}".parent(id SERIAL PRIMARY KEY);
    CREATE TABLE "${schema}".child(id SERIAL PRIMARY KEY, parent_id INT REFERENCES "${schema}".parent);
    CREATE TABLE "${other}".untouched(id INT);
    INSERT INTO "${other}".untouched VALUES(42);`);
});
beforeEach(async () => {
  await resetDatabase(db, schema);
});
afterAll(async () => {
  await db.query(`DROP SCHEMA "${schema}" CASCADE; DROP SCHEMA "${other}" CASCADE`);
  await db.end();
});
it('resets rows, foreign keys and sequences without touching another schema', async () => {
  await db.query(
    `INSERT INTO "${schema}".parent DEFAULT VALUES; INSERT INTO "${schema}".child(parent_id) VALUES(1)`,
  );
  await resetDatabase(db, schema);
  expect(
    (await db.query(`INSERT INTO "${schema}".parent DEFAULT VALUES RETURNING id`)).rows[0].id,
  ).toBe(1);
  expect((await db.query(`SELECT count(*)::int AS n FROM "${schema}".child`)).rows[0].n).toBe(0);
  expect((await db.query(`SELECT id FROM "${other}".untouched`)).rows).toEqual([{ id: 42 }]);
});
it('rejects identifier injection before executing SQL', async () => {
  await expect(resetDatabase(db, `${schema}; DROP SCHEMA public`)).rejects.toThrow('identifier');
});
it('refuses CASCADE when a foreign key would truncate another schema', async () => {
  await db.query(`INSERT INTO "${schema}".parent DEFAULT VALUES;
    CREATE TABLE "${other}".dependent(id INT REFERENCES "${schema}".parent);
    INSERT INTO "${other}".dependent VALUES(1)`);
  try {
    await expect(resetDatabase(db, schema)).rejects.toThrow('outside the test schema');
    expect((await db.query(`SELECT count(*)::int AS n FROM "${schema}".parent`)).rows[0].n).toBe(1);
  } finally {
    await db.query(`DROP TABLE "${other}".dependent`);
  }
});
