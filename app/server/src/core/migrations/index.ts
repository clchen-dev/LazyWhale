import type { Migration } from '../migrations.ts';
import { indexes } from './001-indexes.ts';
import { neutralActions } from './002-neutral-actions.ts';
import { ownName } from './003-own-name.ts';

/*
 * The numbered migrations, oldest first (core/migrations.ts). A new one: a file NNN-name.ts here exporting a Migration
 * with the next version number, and one line below. A migration never drops user data: it rewrites it into the new
 * shape, and stops with an error on a row it cannot map.
 */
export const MIGRATIONS: Migration[] = [indexes, neutralActions, ownName];
