export const NPM: string[];
export interface Locked { ecosystem: string; name: string; version: string }
export function npmPackages(lock: string, all: boolean): Locked[];
export function crates(lock: string): Locked[];
export function pythons(text: string): Locked[];
export function severity(entry: object): string;
export function stops<T extends { id: string; severity: string }>(found: T[], left: Record<string, { until: string; why: string }>, today: string): T[];
