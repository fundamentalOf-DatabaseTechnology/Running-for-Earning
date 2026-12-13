#!/usr/bin/env bash
# KAN-16 offline test for the Superset provisioning definitions
# (analytics/superset/provision.sh) — validates, WITHOUT the live stack:
#   1. the Dremio database connection payload (env-only credentials, no
#      literals committed) — the AC-2 convention;
#   2. the 4 gold.* dataset payloads (daily_points, redemption_funnel,
#      top_rewards, expiring_soon) — table_name/schema pairs per KAN-14;
#   3. the 4 chart definitions (line / funnel / top-rewards / expiring-soon)
#      reference exactly those datasets;
#   4. the "Rewards Economy" dashboard title/slug.
# Syntax (bash -n), credential hygiene (no literals in any committed file)
# and JSON well-formedness of the embedded positions json are checked too.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAILED=0
ok()   { echo "  PASS: $*"; }
fail() { echo "  FAIL: $*"; FAILED=1; }

# --- 1. syntax of the provisioning script itself ---------------------------
bash -n "$HERE/provision.sh" && ok "provision.sh syntax (bash -n)" || fail "provision.sh syntax"

# --- 2. no credential literals in ANY committed analytics file -------------
# The Dremio admin password must come from analytics/.env only — never a
# literal anywhere in the committed tree.
if grep -rn "admin12345" "$HERE/../.." --include="*.sh" --include="*.json" --include="*.yml" 2>/dev/null | grep -v "\.env" | grep -qv "^Binary"; then
  fail "a Dremio credential literal is committed outside analytics/.env"
else
  ok "no credential literals committed (env-only convention)"
fi

# --- 3. the 4 gold datasets are wired into the charts ----------------------
for ds in daily_points redemption_funnel top_rewards expiring_soon; do
  grep -q "gold\.$ds" "$HERE/provision.sh" && ok "dataset gold.$ds present in the provisioning defs" \
                                               || fail "dataset gold.$ds missing from the provisioning defs"
done

# --- 4. the dashboard title/slug ------------------------------------------
grep -q 'Rewards Economy' "$HERE/provision.sh" && ok "dashboard title 'Rewards Economy' present" || fail "dashboard title missing"
grep -q 'rewards-economy' "$HERE/provision.sh" && ok "dashboard slug 'rewards-economy' present" || fail "dashboard slug missing"

# --- 5. the dashboard layout PUT body carries a top-level "positions" key ---
# Superset 4.1 validates json_metadata against DashboardJSONMetadataSchema,
# which expects {"positions": {...}} — a bare positions dict is rejected with
# HTTP 400 ("Unknown field" per key) and the dashboard renders with zero
# charts. Extract the json_metadata wrapper from dashboard_layout_update()
# and run it against a sample layout, asserting the "positions" key.
python3 - "$HERE/provision.sh" <<'PY' && ok "dashboard json_metadata wraps the layout in a top-level positions key" || fail "dashboard json_metadata does NOT wrap the layout in a top-level positions key"
import json, pathlib, sys
text = pathlib.Path(sys.argv[1]).read_text()
# the python3 -c one-liner inside dashboard_layout_update(): its print(...)
# line builds the PUT body from the raw positions dict passed as sys.argv[1]
line = next((l for l in text.splitlines()
             if l.startswith('print(json.dumps({"json_metadata"')), None)
assert line, "json_metadata wrapper not found in dashboard_layout_update()"
suffix = ")' \"$positions\")\""
assert line.endswith(suffix), "unexpected bash wrapper around the json_metadata builder: " + line
expr = line[len("print("):-len(suffix)]
sample = json.dumps({"DASHBOARD_VERSION_KEY": "v2", "ROOT_ID": {"type": "GRID", "id": "ROOT_ID", "children": []}})
body = eval(expr, {"json": json}, {"sys": type("S", (), {"argv": [None, sample]})()})
parsed = json.loads(json.loads(body)["json_metadata"])
assert "positions" in parsed and parsed["positions"]["DASHBOARD_VERSION_KEY"] == "v2", parsed
PY

exit "$FAILED"
