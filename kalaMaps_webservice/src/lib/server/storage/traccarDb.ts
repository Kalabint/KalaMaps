import pg from 'pg';
import { dbConfig } from '$lib/server/config';

export const pool = new pg.Pool(dbConfig);
