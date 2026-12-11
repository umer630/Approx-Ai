# Shared helpers for deploy-update.sh / rollback-update.sh (sourced).
set -euo pipefail
PROD="${PROD_BRANCH:-ccr-b9e70091-57vl48}"
URL="${BASE_URL:-https://approx-ai.vercel.app}"
RUN="${RUN_URL:-local run}"
DRY="${DRY_RUN:-1}"
say()  { printf '%s\n' "$*"; [ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n\n' "$*" >> "$GITHUB_STEP_SUMMARY" || true; }
fail() { say "STOPPED: $*"; exit 1; }
need_update_id() { [[ "${UPDATE:-}" =~ ^D[1-9][0-9]{0,2}$ ]] || fail "update must look like D1, D2, … (got '${UPDATE:-}')"; }
json_get() { node -e 'const d=require(process.argv[1]);const u=d.updates.find(x=>x.id===process.argv[2]);if(!u){process.exit(3)}console.log(u[process.argv[3]] ?? "")' "$PWD/docs/roadmap/updates.json" "$UPDATE" "$1"; }
# json_set <status> <deployed-json|null>
json_set() { node -e '
  const fs=require("fs");const f=process.argv[1];const d=JSON.parse(fs.readFileSync(f,"utf8"));
  const u=d.updates.find(x=>x.id===process.argv[2]);u.status=process.argv[3];u.deployed=JSON.parse(process.argv[4]);
  fs.writeFileSync(f,JSON.stringify(d,null,1)+"\n");' "$PWD/docs/roadmap/updates.json" "$UPDATE" "$1" "$2"; }
release_marker() {   # web/release.json: what production should serve after this push (checked by verify_live)
  node -e 'require("fs").writeFileSync("web/release.json",JSON.stringify({release:process.argv[1],title:process.argv[2],at:process.argv[3],run:process.argv[4]},null,1)+"\n")' "$1" "$2" "$(date -u +%FT%TZ)" "$RUN"; }
history_line() { mkdir -p docs/deployment; [ -f docs/deployment/history.md ] || printf '# Deployment history\n\nNewest last. Written by the Deploy update / Roll back update workflows.\n\n| When (UTC) | Action | Update | Code commit | Run |\n|---|---|---|---|---|\n' > docs/deployment/history.md
  printf '| %s | %s | %s | `%s` | %s |\n' "$(date -u '+%F %H:%M')" "$1" "$UPDATE" "$2" "$RUN" >> docs/deployment/history.md; }
run_tests() {
  [ "${SKIP_TESTS:-0}" = 1 ] && { say "Tests skipped (SKIP_TESTS=1 — local harness only)"; return; }
  npm ci --no-audit --no-fund >/dev/null
  (cd backend && npm ci --no-audit --no-fund >/dev/null && npm test) || fail "backend tests failed — nothing was pushed"
  node scripts/release/roadmap.mjs --check || fail "roadmap documents are out of date — nothing was pushed"
  local t; for t in $(node -e 'const d=require(process.argv[1]);const u=d.updates.find(x=>x.id===process.argv[2]);console.log((u.tests||[]).join(" "))' "$PWD/docs/roadmap/updates.json" "$UPDATE"); do
    node "$t" || fail "update test $t failed — nothing was pushed"; done
}
verify_live() {   # $1 = expected release marker
  [ "${VERIFY:-1}" = 0 ] && { say "Live verification skipped (VERIFY=0)"; return; }
  local i got
  for i in $(seq 1 60); do
    got=$(curl -fsS "$URL/release.json?t=$(date +%s)" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).release)}catch{console.log("")}})' || true)
    [ "$got" = "$1" ] && break; sleep 15
  done
  [ "$got" = "$1" ] || fail "pushed, but $URL is not serving release '$1' after 15 minutes (serving '${got:-nothing}'). Check the Vercel deployment."
  curl -fsS "$URL/api/health" >/dev/null || fail "release '$1' is live but /api/health is failing — consider rolling back"
  say "Live: $URL serves release '$1' and /api/health is OK."
}
