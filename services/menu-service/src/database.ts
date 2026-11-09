import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export function createMenuDatabase(databaseUrl: string): PrismaClient {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get('schema') ?? undefined;
  if (schema && !/^[a-z_][a-z0-9_]*$/i.test(schema)) {
    throw new Error('Database schema contains unsupported characters');
  }
  return new PrismaClient({
    adapter: new PrismaPg(
      {
        connectionString: databaseUrl,
        // Prisma qualifies generated queries with `schema`; search_path is also needed by
        // PostgreSQL trigger functions and our deliberately hand-tuned raw snapshot query.
        ...(schema ? { options: `-c search_path=${schema}` } : {}),
      },
      schema ? { schema } : undefined,
    ),
  });
}
