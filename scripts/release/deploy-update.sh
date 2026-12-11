#!/usr/bin/env bash
# Deploy ONE roadmap update (D<n>) to production — only on the owner's command. See docs/deployment/README.md.
#   UPDATE=D1 DRY_RUN=1 scripts/release/deploy-update.sh   (check everything, push nothing)
#   UPDATE=D1 DRY_RUN=0 scripts/release/deploy-update.sh   (deploy)
source "$(dirname "$0")/lib.sh"
need_update_id
git fetch -q origin "$PROD" --tags
git checkout -q -B "$PROD" "origin/$PROD"
STATUS=$(json_get status) || fail "$UPDATE is not in docs/roadmap/updates.json"
TITLE=$(json_get title)
[ "$STATUS" = ready ] || fail "$UPDATE status is '$STATUS', not 'ready'. Only updates marked ready (built, tested, approved) can be deployed."
git rev-parse -q --verify "refs/tags/$UPDATE" >/dev/null && fail "$UPDATE was already deployed (tag $UPDATE exists). Roll it back first if you want to redeploy."
git fetch -q origin "release/$UPDATE" 2>/dev/null || fail "branch release/$UPDATE does not exist on GitHub — $UPDATE has no implementation yet."
REL=$(git rev-parse "origin/release/$UPDATE")
N=$(git rev-list --count "HEAD..$REL")
[ "$N" -gt 0 ] || fail "release/$UPDATE has no commits that production doesn't already have."
FOREIGN=$(git log --format='%h %s' "HEAD..$REL" | grep -v "\[$UPDATE\]" || true)
[ -z "$FOREIGN" ] || fail "release/$UPDATE contains commits that are not part of $UPDATE (every commit subject must include [$UPDATE]):
$FOREIGN"
say "Deploying $UPDATE — $TITLE: $N commit(s) from release/$UPDATE ($REL) onto $PROD ($(git rev-parse --short HEAD))."
git tag "pre-$UPDATE" HEAD
git merge -q --no-ff -m "Deploy $UPDATE: $TITLE [skip release]" "$REL" || { git merge --abort; git tag -d "pre-$UPDATE" >/dev/null; fail "release/$UPDATE conflicts with production. Rebase it on $PROD and try again."; }
CODE=$(git rev-parse HEAD)
run_tests
json_set deployed "{\"at\":\"$(date -u +%FT%TZ)\",\"commit\":\"${CODE:0:12}\",\"run\":\"$RUN\"}"
history_line deployed "${CODE:0:12}"
release_marker "$UPDATE" "$TITLE"
node scripts/release/roadmap.mjs >/dev/null
git add docs/roadmap docs/deployment web/release.json
git commit -q -m "Record $UPDATE deployment [skip release]"
git tag "$UPDATE" "$CODE"
if [ "$DRY" != 0 ]; then say "DRY RUN passed for $UPDATE: merge clean, tests passed. Nothing was pushed."; exit 0; fi
git push -q origin "HEAD:$PROD" "refs/tags/pre-$UPDATE" "refs/tags/$UPDATE" || fail "push refused (production moved on?) — nothing deployed; run again."
say "Pushed $UPDATE to $PROD: code commit ${CODE:0:12}, record commit $(git rev-parse --short HEAD). Rollback point: tag pre-$UPDATE."
verify_live "$UPDATE"
