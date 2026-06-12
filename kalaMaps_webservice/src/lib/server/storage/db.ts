import pg from 'pg';
import { dbConfig } from '$lib/config';

export const pool = new pg.Pool(dbConfig);
