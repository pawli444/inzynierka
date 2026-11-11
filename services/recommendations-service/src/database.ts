import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export function createRecommendationsDatabase(databaseUrl: string): PrismaClient {
  const schema = new URL(databaseUrl).searchParams.get('schema') ?? undefined;
  if (schema && !/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error('Invalid database schema');
  return new PrismaClient({
    adapter: new PrismaPg(
      {
        connectionString: databaseUrl,
        ...(schema ? { options: `-c search_path=${schema}` } : {}),
      },
      schema ? { schema } : undefined,
    ),
  });
}
