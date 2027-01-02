// Imported before anything else by index.ts: the time zones have to be right before the first local time is asked for.
import { join } from 'node:path';
import { config } from '../config.ts';
import { useSystemZones } from './zone.ts';

useSystemZones(join(config.dataDir, 'time-zones'));
