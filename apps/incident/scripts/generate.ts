import {spawnSync} from 'node:child_process';
import {incidentDatabaseUrl} from '../src/config.ts';

const result = spawnSync(process.execPath, ['node_modules/@pgtyped/cli/lib/index.js', '-c', 'apps/incident/pgtyped.config.json'], {
  stdio: 'inherit', env: {...process.env, DATABASE_URL: incidentDatabaseUrl()},
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
