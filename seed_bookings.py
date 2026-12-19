"""Seed local LibreBooking with 4 party halls, roles and 45 days of synthetic bookings.

Tentative = reservation pending approval. Confirmed = approved.
Users `frontdesk` and `manager` must already exist (LibreBooking's API cannot create users;
register them at http://localhost:8080/Web/register.php). Logins are read from admin.env.

Run:  python3 seed_bookings.py            (adds halls, roles, bookings)
      python3 seed_bookings.py --reset    (deletes bookings in the window first)
"""
import json
import random
import sys
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).parent
ENV = dict(
    line.split("=", 1)
    for line in (HERE / "admin.env").read_text().splitlines()
    if line and not line.startswith("#")
)
API = ENV["LB_URL"] + "/Services/index.php"
TZ = "+0530"
DAYS = 45
HOLD_DAYS = 3
random.seed(42)

HALLS = [
    ("Baithak", 400),
    ("Diamond", 250),
    ("Silver", 150),
    ("Cuba", 60),
    ("Outdoor", 300),
]
SLOTS = [("10:00", "16:00"), ("18:00", "23:00")]
EVENTS = ["Wedding Reception", "Birthday Party", "Engagement", "Anniversary", "Corporate Lunch",
          "Kitty Party", "Mehendi", "Sangeet", "Baby Shower", "Retirement Party"]
FIRST = ["Rahul", "Priya", "Amit", "Neha", "Suresh", "Kavita", "Vikram", "Anjali", "Rohit", "Pooja",
         "Manish", "Sunita", "Arjun", "Deepa", "Karan", "Meena"]
LAST = ["Sharma", "Verma", "Gupta", "Agarwal", "Singh", "Jain", "Mehta", "Kapoor", "Bansal", "Malhotra"]


def call(method, path, body=None, auth=None):
    req = urllib.request.Request(API + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Content-Type", "application/json")
    if auth:
        req.add_header("X-Booked-SessionToken", auth["sessionToken"])
        req.add_header("X-Booked-UserId", str(auth["userId"]))
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or "{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read().decode()[:500]}")


def login(user, pwd):
    a = call("POST", "/Authentication/Authenticate", {"username": user, "password": pwd})
    if not a.get("isAuthenticated"):
        raise SystemExit(f"Login failed for {user}. Register it at {ENV['LB_URL']}/register.php first.")
    return a


def resource_body(name, cap, sort, admin_group_id):
    # LibreBooking 8 needs every field present; string fields must not be null.
    return {
        "name": name, "location": "Baithak Banquets", "maxParticipants": cap,
        "description": f"Capacity {cap} guests", "requiresApproval": True, "allowMultiday": False,
        "scheduleId": 1, "autoAssignPermissions": True, "sortOrder": sort, "statusId": 1,
        "contact": "", "notes": "", "minLength": "", "maxLength": "", "minNotice": "",
        "maxNotice": "", "minNoticeAdd": "", "minNoticeUpdate": "", "minNoticeDelete": "",
        "adminGroupId": admin_group_id, "statusReasonId": None, "autoReleaseMinutes": None,
        "requiresCheckIn": False, "creditsPerSlot": 0, "peakCreditsPerSlot": 0,
        "maxConcurrentReservations": 1, "bufferTime": "", "groupIds": [], "icsUrl": "",
        "typeId": None, "customAttributes": [],
    }


admin = login(ENV["LB_ADMIN_USER"], ENV["LB_ADMIN_PASSWORD"])
staff = login(ENV["LB_STAFF_USER"], ENV["LB_STAFF_PASSWORD"])
manager = login(ENV["LB_MANAGER_USER"], ENV["LB_MANAGER_PASSWORD"])

# 1. Managers group: resource admins of every hall, so they can confirm bookings
groups = {g["name"]: g["id"] for g in call("GET", "/Groups/", auth=admin)["groups"] or []}
if "Managers" not in groups:
    groups["Managers"] = call("POST", "/Groups/", {"name": "Managers", "isDefault": False}, admin)["groupId"]
mgr_group = groups["Managers"]
# The Roles API call does not save in LibreBooking 8.0.0 (same session bug as user creation).
# Give the role once in SQL:  INSERT IGNORE INTO group_roles VALUES (<Managers id>, 3);
call("POST", f"/Groups/{mgr_group}/Users", {"userIds": [int(manager["userId"])]}, admin)

# 2. Halls (create missing, set manager group as hall admin)
existing = {r["name"]: r["resourceId"] for r in call("GET", "/Resources/", auth=admin)["resources"] or []}
for i, (name, cap) in enumerate(HALLS, 1):
    body = resource_body(name, cap, i, int(mgr_group))
    if name in existing:
        call("POST", f"/Resources/{existing[name]}", body, admin)
    else:
        call("POST", "/Resources/", body, admin)
existing = {r["name"]: r["resourceId"] for r in call("GET", "/Resources/", auth=admin)["resources"] or []}
hall_ids = {name: existing[name] for name, _ in HALLS}
print("Halls:", hall_ids, "| Managers group:", mgr_group)

start = date.today() + timedelta(days=1)
end = start + timedelta(days=DAYS - 1)

# 3. Optional reset of bookings in the window
if "--reset" in sys.argv:
    old = call("GET", f"/Reservations/?startDateTime={start}T00:00:00%2B0530"
                      f"&endDateTime={end}T23:59:59%2B0530", auth=admin)["reservations"] or []
    for r in old:
        call("DELETE", f"/Reservations/{r['referenceNumber']}", auth=admin)
    print(f"Deleted {len(old)} bookings")

# 4. Bookings for the next 45 days, made by front desk (so they start as tentative)
made = tentative = confirmed = 0
for d in range(DAYS):
    day = start + timedelta(days=d)
    weekend = day.weekday() >= 4  # Fri, Sat, Sun busier
    for hall, cap in HALLS:
        for s, e in SLOTS:
            if random.random() > (0.65 if weekend else 0.30):
                continue
            cust = f"{random.choice(FIRST)} {random.choice(LAST)}"
            event = random.choice(EVENTS)
            guests = random.randint(max(20, cap // 3), cap)
            phone = f"9{random.randint(100000000, 999999999)}"
            p_confirm = 0.8 if d < 15 else 0.6 if d < 30 else 0.4
            is_confirmed = random.random() < p_confirm
            advance = random.choice([10000, 25000, 50000]) if is_confirmed else random.choice([0, 0, 5000])
            hold = min(day, date.today() + timedelta(days=random.randint(0, HOLD_DAYS)))
            lines = [f"Customer: {cust}", f"Phone: {phone}", f"Guests: {guests}", f"Event: {event}",
                     f"Advance: {advance}"]
            if not is_confirmed:
                lines.append(f"Hold until: {hold}")
            lines.append("Notes: Synthetic test data")
            res = call("POST", "/Reservations/", {
                "resourceId": hall_ids[hall],
                "startDateTime": f"{day}T{s}:00{TZ}", "endDateTime": f"{day}T{e}:00{TZ}",
                "title": f"{event} - {cust}", "description": "\n".join(lines),
                "userId": staff["userId"], "termsAccepted": True, "allowParticipation": False,
            }, staff)
            made += 1
            if is_confirmed:
                call("POST", f"/Reservations/{res['referenceNumber']}/Approval", None, manager)
                confirmed += 1
            else:
                tentative += 1

print(f"Bookings {start} to {end}: {made} total, {confirmed} confirmed, {tentative} tentative")
