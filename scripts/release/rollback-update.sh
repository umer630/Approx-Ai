#!/usr/bin/env bash
# Roll back ONE deployed update by reverting its deploy merge (history is kept; nothing is force-pushed).
#   UPDATE=D1 DRY_RUN=1 scripts/release/rollback-update.sh   /   DRY_RUN=0 to do it
source "$(dirname "$0")/lib.sh"
need_update_id
git fetch -q origin "$PROD" --tags
git checkout -q -B "$PROD" "origin/$PROD"
git rev-parse -q --verify "refs/tags/$UPDATE" >/dev/null || fail "$UPDATE has no deploy tag — it was never deployed by the Deploy update workflow."
STATUS=$(json_get status); TITLE=$(json_get title)
[ "$STATUS" = deployed ] || fail "$UPDATE status is '$STATUS', not 'deployed'."
M=$(git rev-parse "$UPDATE^{commit}")
git merge-base --is-ancestor "$M" HEAD || fail "the $UPDATE deploy commit is not in production history."
[ "$(git rev-list --parents -n1 "$M" | wc -w)" = 3 ] || fail "tag $UPDATE does not point at a deploy merge."
git revert --no-edit -m 1 "$M" >/dev/null || { git revert --abort; fail "later changes conflict with reverting $UPDATE; it needs a manual fix (nothing was pushed)."; }
git commit -q --amend -m "Roll back $UPDATE: $TITLE [skip release]"
CODE=$(git rev-parse HEAD)
run_tests
json_set rolled-back "{\"at\":\"$(date -u +%FT%TZ)\",\"commit\":\"${CODE:0:12}\",\"run\":\"$RUN\"}"
history_line "rolled back" "${CODE:0:12}"
release_marker "rollback-$UPDATE" "Rolled back: $TITLE"
node scripts/release/roadmap.mjs >/dev/null
git add docs/roadmap docs/deployment web/release.json
git commit -q -m "Record $UPDATE rollback [skip release]"
if [ "$DRY" != 0 ]; then say "DRY RUN passed for rolling back $UPDATE: revert clean, tests passed. Nothing was pushed."; exit 0; fi
git push -q origin "HEAD:$PROD" || fail "push refused — nothing rolled back; run again."
say "Rolled back $UPDATE on $PROD (revert commit ${CODE:0:12})."
verify_live "rollback-$UPDATE"
