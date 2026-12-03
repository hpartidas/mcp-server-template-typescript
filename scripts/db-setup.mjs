#!/usr/bin/env node
/**
 * `npm run db:setup` (README "Local development"): run
 * `prisma/bootstrap.sql` with `service_schema=<SERVICE_SCHEMA>` as the
 * database admin, set the passwords of `<SERVICE_SCHEMA>_owner` and
 * `<SERVICE_SCHEMA>_app`, then apply migrations as the owner role. Every
 * step is idempotent, so a second run, or one resuming after a partial
 * failure, changes nothing it already did. CI runs the same script with
 * `DATABASE_ADMIN_URL` set (see db-local.mjs).
 */
import { readFileSync } from 'node:fs';

import {
  APP_ROLE,
  migrate,
  OWNER_ROLE,
  passwords,
  psql,
  SERVICE_SCHEMA,
  start_compose_db,
} from './db-local.mjs';

start_compose_db();

psql(
  ['-v', `service_schema=${SERVICE_SCHEMA}`],
  readFileSync('prisma/bootstrap.sql', 'utf8')
);

// psql's :'name' quoting makes each password a safe literal.
const { owner, app } = passwords();
psql(
  ['-v', `owner_password=${owner}`, '-v', `app_password=${app}`],
  `ALTER ROLE ${OWNER_ROLE} PASSWORD :'owner_password';\nALTER ROLE ${APP_ROLE} PASSWORD :'app_password';\n`
);

migrate();

process.stdout.write(
  `db:setup done: schema ${SERVICE_SCHEMA}, roles ${OWNER_ROLE} and ${APP_ROLE}\n`
);
