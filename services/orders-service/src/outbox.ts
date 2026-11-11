import type Redis from 'ioredis';
import type { PrismaClient } from './generated/prisma/client.ts';
import { publishOutbox } from '@nutriplan/common';

export const publishOrderEvents = (db: PrismaClient, redis: Redis) => publishOutbox(db, redis);
