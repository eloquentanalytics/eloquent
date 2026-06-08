# Tail service infra wiring

`lib/tail/` has been copied from the worktree but the infrastructure
files on main haven't been updated yet. Apply these changes against
main's current versions of each file.

## 1. db/bootstrap.sql

After the existing `models reads account` grant block, add:

```sql
-- tail role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tail') THEN
    CREATE ROLE tail LOGIN;
  END IF;
END
$$;

ALTER ROLE tail PASSWORD :tail_pw;

CREATE SCHEMA IF NOT EXISTS tail AUTHORIZATION tail;
ALTER ROLE tail SET search_path = tail, public;

-- tail reads account (hot auth path: whitelist + bearer token resolution)
GRANT USAGE ON SCHEMA account TO tail;
GRANT SELECT ON ALL TABLES IN SCHEMA account TO tail;
ALTER DEFAULT PRIVILEGES FOR ROLE account IN SCHEMA account
  GRANT SELECT ON TABLES TO tail;
```

Also update the header psql example to include `-v tail_pw="'...'"` and
add exception (f) to the documented cross-schema exceptions comment.

## 2. Dockerfile

After `FROM node:22`, add:
```dockerfile
RUN apt-get update && apt-get install -y --no-install-recommends systemd && rm -rf /var/lib/apt/lists/*
```

After the last service's `npm ci` (before `COPY . .`), add:
```dockerfile
COPY lib/tail/package.json lib/tail/package-lock.json lib/tail/
RUN cd lib/tail && npm ci
```

After the last service's `npm run build`, add:
```dockerfile
RUN cd lib/tail && npm run build
```

## 3. docker/entrypoint.sh

Add before the `*)` default case:
```bash
  tail)
    cd /app/lib/tail && exec node dist/index.js ;;
```

Update the error message to include `tail` in the list.

## 4. Caddyfile

Add:
```
tail.eloquentanalytics.com {
    respond /api/whitelist/auto 404
    reverse_proxy tail:3000
}
```

## 5. docker-compose.yml

Add the tail service:
```yaml
  tail:
    build: .
    image: eloquent:latest
    restart: unless-stopped
    logging: *default-logging
    env_file:
      - .env
    environment:
      ELOQUENT_SERVICE: tail
      PORT: "3000"
      NODE_ENV: production
      APP_BASE_URL: https://tail.eloquentanalytics.com
      DATABASE_URL: ${TAIL_DATABASE_URL}
      ELOQUENT_API_KEY: ${ELOQUENT_API_KEY__TAIL}
      TAIL_OWNER_SUBJECT: ${TAIL_OWNER_SUBJECT}
    volumes:
      - /var/log/journal:/var/log/journal:ro
      - /run/log/journal:/run/log/journal:ro
    depends_on:
      - account
```

Add `tail` to caddy's `depends_on` list.

## 6. lib/surfaces/src/hooks/tail-whitelist.ts (new file)

Create from the worktree version:
```
cp .claude/worktrees/surfaces-bootstrap/lib/surfaces/src/hooks/tail-whitelist.ts \
   lib/surfaces/src/hooks/tail-whitelist.ts
```

## 7. lib/surfaces/src/index.ts

Add at the end:
```typescript
// Hooks — shared post-login hooks for cross-service integration
export { autoWhitelistOwner, type TailAutoWhitelistConfig } from "./hooks/tail-whitelist.js";
```

## 8. Auth routes (account, agents, models)

In each service's `src/routes/auth.ts`:

1. Add import:
   ```typescript
   import { autoWhitelistOwner, type TailAutoWhitelistConfig } from "eloquentsurfaces";
   ```

2. Add to `AuthRoutesOptions` interface:
   ```typescript
   tailAutoWhitelist?: TailAutoWhitelistConfig;
   ```

3. After `setSessionCookie(c, sealed, ...)` in the callback handler, add:
   ```typescript
   if (opts.tailAutoWhitelist) {
     const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
       ?? c.req.header("x-real-ip") ?? "";
     if (clientIp) {
       autoWhitelistOwner(opts.tailAutoWhitelist, payload.sub, clientIp);
     }
   }
   ```

After all wiring is done, rebuild surfaces (`npm run build --prefix lib/surfaces`)
and tail (`npm run build --prefix lib/tail`) and verify with `npx tsc --noEmit`
in each affected service.
