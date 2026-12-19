"""One-time change: let every hall slot hold many bookings (one confirmed, the rest tentative),
and put the halls in HALL_ORDER.

LibreBooking blocks a second booking in the same hall and time unless the hall's
"maxConcurrentReservations" is above 1. This sets it to SLOT_LIMIT on every hall and keeps the
other hall settings. The rule "only one confirmed booking per slot" is checked by the server
(lib/WebService/BaithakBookingRules.php).

Run:  python3 allow_shared_slots.py [env file]   (default env file: admin.env; needs LB_URL, LB_ADMIN_USER, LB_ADMIN_PASSWORD)
"""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

SLOT_LIMIT = 20  # same as SLOT_LIMIT in ui/src/api.ts
# Order in which halls are shown everywhere. Halls not listed keep their order after these.
HALL_ORDER = ["Baithak", "Silver", "Diamond", "Cuba", "Outdoor"]

ENV_FILE = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "admin.env"
ENV = dict(l.split("=", 1) for l in ENV_FILE.read_text().splitlines() if "=" in l and not l.startswith("#"))
API = ENV["LB_URL"].rstrip("/") + "/Services/index.php"


def call(method, path, body=None, auth=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Content-Type", "application/json")
    if auth:
        req.add_header("X-Booked-SessionToken", auth["sessionToken"])
        req.add_header("X-Booked-UserId", str(auth["userId"]))
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or "{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:500]}")


def s(v):
    return "" if v is None else str(v)


admin = call("POST", "/Authentication/Authenticate", {"username": ENV["LB_ADMIN_USER"], "password": ENV["LB_ADMIN_PASSWORD"]})
halls = sorted(call("GET", "/Resources/", auth=admin)["resources"] or [], key=lambda r: int(r.get("sortOrder") or 0))
halls.sort(key=lambda r: HALL_ORDER.index(r["name"]) if r["name"] in HALL_ORDER else len(HALL_ORDER))
for position, r in enumerate(halls, 1):
    full = call("GET", f"/Resources/{r['resourceId']}", auth=admin)
    body = {
        "name": full["name"], "location": s(full.get("location")) or "Baithak Banquets", "contact": s(full.get("contact")),
        "notes": s(full.get("notes")), "description": s(full.get("description")),
        "maxParticipants": int(full.get("maxParticipants") or 0), "requiresApproval": False, "allowMultiday": False,
        "scheduleId": int(full["scheduleId"]), "autoAssignPermissions": True, "sortOrder": position,
        "statusId": int(full["statusId"]), "statusReasonId": None,
        "minLength": "", "maxLength": "", "minNotice": "", "maxNotice": "",
        "minNoticeAdd": "", "minNoticeUpdate": "", "minNoticeDelete": "",
        "adminGroupId": int(full["adminGroupId"]) if full.get("adminGroupId") else None,
        "autoReleaseMinutes": None, "requiresCheckIn": False, "creditsPerSlot": 0, "peakCreditsPerSlot": 0,
        "maxConcurrentReservations": SLOT_LIMIT, "bufferTime": "", "groupIds": [], "icsUrl": "", "typeId": None,
        "customAttributes": [],
    }
    call("POST", f"/Resources/{r['resourceId']}", body, admin)
    print(f"{position}. {full['name']}: up to {SLOT_LIMIT} bookings per slot")
