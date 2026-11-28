import { loadConfig } from '../config/config';
import { openDatabase, runMigrations } from './database';

const config = loadConfig();
const handle = openDatabase(config.databasePath);
runMigrations(handle);
handle.sqlite.close();
process.stdout.write(`Migrated ${config.databasePath}\n`);
