import type Redis from 'ioredis';
import { publishOutbox } from '@nutriplan/common';
import type { PrismaClient } from './generated/prisma/client.ts';

export const publishPaymentEvents = (db: PrismaClient, redis: Redis) => publishOutbox(db, redis);
