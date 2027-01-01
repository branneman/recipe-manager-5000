# curl scenarios against a local rm5k server

Hand-runnable scenarios that exercise the real server (spec §7.3) end to end:
login, recipes, ingredient toggle, the shopping-list reorder merge, SSE and
the 426 upgrade path. Every expected output below was captured from a real
run (Task 1.6); UUIDs, session tokens, rev numbers and timestamps differ per
run — the shapes and status codes are what matter.

Prerequisites: Node 24.22.1 (the repo pin), `curl`, and `jq` for picking ids
out of responses (or copy them from the printed JSON by hand).

## Setup

From the repo root:

```sh
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24.22.1

# A throwaway data directory and static directory. main.ts REFUSES to start
# without them (spec §7.6): DB_PATH's directory must be writable, STATIC_DIR
# must exist and be readable, and STATIC_DIR needs an index.html for the SPA
# fallback.
WORK=$(mktemp -d /tmp/rm5k-curl.XXXXXX)
mkdir -p "$WORK/data" "$WORK/static"
echo '<!doctype html><title>rm5k</title><h1>rm5k dev</h1>' > "$WORK/static/index.html"

export PORT=8917
export DB_PATH="$WORK/data/rm5k.db"
export STATIC_DIR="$WORK/static"
export REVISION=curl-scenario-test

# Start the server in the background (either entry point works; `serve`
# dispatches to main.ts):
node server/src/main.ts > "$WORK/server.log" 2>&1 &
# or: ./bin/rm5k serve > "$WORK/server.log" 2>&1 &
sleep 1
cat "$WORK/server.log"
# rm5k: listening on port 8917 (revision curl-scenario-test)
```

```sh
export BASE=http://127.0.0.1:8917
curl -s "$BASE/api/health"
# {"ok":true,"version":"curl-scenario-test","schemaVersion":1}
```

## Create a user (there is no registration endpoint)

Accounts exist only through the CLI (spec §7.4). The password prompt reads
from the terminal with echo disabled — typing is invisible, and the command
refuses to read a password from a pipe:

```sh
./bin/rm5k users add anna@example.com
# Password: <type s3cret-password, invisible, press enter>
# created anna@example.com (f017a9a5-02b1-401c-8a73-af0ff948550f)

./bin/rm5k users list
# f017a9a5-02b1-401c-8a73-af0ff948550f anna@example.com
```

## Conventions for every scenario below

- Cookie jar: `JAR="$WORK/cookies.txt"`; login writes it (`curl -c`), every
  authenticated request reads it (`curl -b`).
- **Every mutation** (any non-GET) must send BOTH:
  - `Content-Type: application/json` — otherwise `415`;
  - an `Origin` header naming the received `Host` — here
    `Origin: http://127.0.0.1:8917` (i.e. `"Origin: $BASE"`). Missing or
    mismatched → `403` (spec §7.4 origin check; see the last scenario).

## 1. Login

```sh
JAR="$WORK/cookies.txt"

# Wrong password: one generic failure (spec §7.4).
curl -s -i -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d '{"email":"anna@example.com","password":"wrong"}'
# HTTP/1.1 401 Unauthorized
# {"error":{"code":"invalid_credentials","message":"Invalid credentials"}}

# Correct password: 204 + Set-Cookie, saved into the jar.
curl -s -i -c "$JAR" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d '{"email":"anna@example.com","password":"s3cret-password"}'
# HTTP/1.1 204 No Content
# Set-Cookie: __Host-rm5k_session=<token>; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax
```

(The cookie carries `Secure`; curl still sends it to `http://127.0.0.1`
because loopback is treated as a secure context. Against a non-loopback
http host it would not be sent — use https or loopback for these scenarios.)

## 2. List recipes

```sh
curl -s -b "$JAR" "$BASE/api/recipes"
# []

# Without the cookie: 401.
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/recipes"
# 401
```

## 3. Create a recipe (with ingredients, for scenario 4)

```sh
curl -s -b "$JAR" -X POST "$BASE/api/recipes" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d '{"name":"Pancakes","persons":"4","ingredients":[
        {"id":"line-1","text":"200 g flour","enabled":true},
        {"id":"line-2","text":"2 eggs","enabled":true},
        {"id":"line-3","text":"300 ml milk","enabled":true}]}' | tee "$WORK/recipe.json" | jq .
# {
#   "id": "c6adfe33-1f7d-479b-85e8-40df204ea557",
#   "name": "Pancakes",
#   "persons": "4",
#   "timeMinutes": null,
#   "tags": [],
#   "notes": null,
#   "source": null,
#   "ingredients": [ ...three lines as sent... ],
#   "steps": [],
#   "rev": 1,
#   "updatedAt": "2027-01-01T20:53:06.800Z"
# }

RID=$(jq -r .id "$WORK/recipe.json")
```

## 4. Toggle an ingredient

```sh
curl -s -b "$JAR" -X PATCH "$BASE/api/recipes/$RID/ingredients/line-2" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d '{"enabled":false}' | jq '.ingredients'
# [
#   { "id": "line-1", "text": "200 g flour", "enabled": true },
#   { "id": "line-2", "text": "2 eggs",      "enabled": false },   <- toggled
#   { "id": "line-3", "text": "300 ml milk", "enabled": true }
# ]
```

## 5. Reorder the shopping list — including the omit-an-item merge

Add three items:

```sh
post_item() {
  curl -s -b "$JAR" -X POST "$BASE/api/shopping-list" \
    -H 'Content-Type: application/json' \
    -H "Origin: $BASE" \
    -d "{\"text\":\"$1\"}"
}

post_item milk  | tee "$WORK/milk.json"  | jq -c '{text, position}'
# {"text":"milk","position":1}
post_item eggs  | tee "$WORK/eggs.json"  | jq -c '{text, position}'
# {"text":"eggs","position":2}
post_item flour | tee "$WORK/flour.json" | jq -c '{text, position}'
# {"text":"flour","position":3}

MILK_ID=$(jq -r .id "$WORK/milk.json")
EGGS_ID=$(jq -r .id "$WORK/eggs.json")
FLOUR_ID=$(jq -r .id "$WORK/flour.json")
```

Now reorder, submitting only flour and milk — **omitting eggs**:

```sh
curl -s -b "$JAR" -X PUT "$BASE/api/shopping-list/order" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d "{\"ids\":[\"$FLOUR_ID\",\"$MILK_ID\"]}" | jq -c '.[] | {text, position}'
# {"text":"flour","position":1}
# {"text":"milk","position":2}
# {"text":"eggs","position":3}     <- the omitted item SURVIVES, appended
```

The order write never deletes (spec §7.3): submitted ids take positions
1..k in submitted order; omitted items keep their relative order and are
appended at k+1..n. Confirm with a fresh read:

```sh
curl -s -b "$JAR" "$BASE/api/shopping-list" | jq -c '.[] | {text, position}'
# {"text":"flour","position":1}
# {"text":"milk","position":2}
# {"text":"eggs","position":3}
```

## 6. SSE stream (`GET /api/events`)

Terminal 1 — open the stream ( `-N` disables curl's buffering):

```sh
curl -N -b "$JAR" "$BASE/api/events"
# retry: 3000
#
# ... waits ...
```

Terminal 2 — mutate anything, e.g. add a shopping item:

```sh
curl -s -b "$JAR" -X POST "$BASE/api/shopping-list" \
  -H 'Content-Type: application/json' \
  -H "Origin: $BASE" \
  -d '{"text":"butter"}' | jq -c '{text, position}'
# {"text":"butter","position":4}
```

Terminal 1 — the event arrives on the open stream (the rev is the global
counter, so its number depends on how many mutations ran before):

```
id: 7
data: {"collection":"shopping-list","rev":7}
```

Stop the stream with Ctrl-C. (A heartbeat comment `: heartbeat` arrives
every 25 s on an idle stream.)

## 7. 426 — an old client is refused

```sh
curl -s -i -b "$JAR" -H 'X-RM5K-API-Client: 0' "$BASE/api/recipes"
# HTTP/1.1 426 Upgrade Required
# {"error":{"code":"upgrade_required","message":"Client API major 0 is below the server's 1"}}

# The current major (1, read from the X-RM5K-API response header) passes:
curl -s -o /dev/null -w '%{http_code}\n' -b "$JAR" \
  -H 'X-RM5K-API-Client: 1' "$BASE/api/recipes"
# 200
```

## 8. The origin check on mutations (why the headers matter)

```sh
# No Origin header:
curl -s -b "$JAR" -X POST "$BASE/api/shopping-list" \
  -H 'Content-Type: application/json' \
  -d '{"text":"no-origin"}'
# {"error":{"code":"forbidden","message":"Cross-site request refused: no Origin header"}}

# Origin naming a different host:
curl -s -b "$JAR" -X POST "$BASE/api/shopping-list" \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://evil.example' \
  -d '{"text":"bad-origin"}'
# {"error":{"code":"forbidden","message":"Cross-site request refused: Origin does not name this Host"}}

# No JSON Content-Type (Origin present):
curl -s -b "$JAR" -X POST "$BASE/api/shopping-list" \
  -H "Origin: $BASE" \
  -d '{"text":"x"}'
# {"error":{"code":"unsupported_media_type","message":"Content-Type must be application/json"}}
```

All three are refused before any handler runs; nothing is written.

## Cleanup

```sh
kill %1        # the background server (or: pkill -f 'server/src/main.ts')
rm -rf "$WORK"
```
