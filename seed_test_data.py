"""Fill the next 45 days with random test bookings in the current booking format.

Each booking is created by Vishal Pandey, Jitendra Gupta or the admin, at random.
Confirmed bookings get 1 to 3 dated advance payments; tentative bookings get none.
About a quarter of bookings also get an edit entry with a reason.
Every test booking has the note "TEST DATA", so it is easy to find and remove.

Every booking has a random booking amount. Some tentative slots get 2 or 3 tentative bookings,
because many tentative bookings may share a slot (run allow_shared_slots.py once first).

Run:  python3 seed_test_data.py [env file]               (default env file: admin.env)
      python3 seed_test_data.py [env file] --reset-test  (first deletes the earlier TEST DATA bookings only)
      python3 seed_test_data.py [env file] --reset       (first deletes ALL bookings in the 45 days)
The env file needs LB_URL, LB_ADMIN_USER and LB_ADMIN_PASSWORD.
"""
import json
import random
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).parent
args = [a for a in sys.argv[1:] if not a.startswith("--")]
ENV_FILE = Path(args[0]) if args else HERE / "admin.env"
ENV = dict(l.split("=", 1) for l in ENV_FILE.read_text().splitlines() if "=" in l and not l.startswith("#"))
API = ENV["LB_URL"].rstrip("/") + "/Services/index.php"
TZ = "+0530"
DAYS = 45
SLOTS = [("10:00", "16:00"), ("18:00", "23:00")]
EVENTS = ["Wedding Reception", "Engagement", "Sangeet", "Mehendi", "Birthday Party", "Anniversary",
          "Corporate Lunch", "Kitty Party", "Baby Shower", "Retirement Party"]
FIRST = ["Rahul", "Priya", "Amit", "Neha", "Suresh", "Kavita", "Vikram", "Anjali", "Rohit", "Pooja",
         "Manish", "Sunita", "Arjun", "Deepa", "Karan", "Meena", "Sanjay", "Ritu", "Alok", "Shalini"]
LAST = ["Sharma", "Verma", "Gupta", "Agarwal", "Singh", "Jain", "Mehta", "Kapoor", "Bansal", "Malhotra",
        "Mishra", "Tiwari", "Srivastava", "Saxena"]
REASONS = ["Customer changed guest count", "Customer asked to move to the other slot",
           "Corrected mobile number", "Customer changed the event type", "Updated decoration notes",
           "Advance amount corrected after bank check"]
CREATORS = ["vishalpandey", "jitendragupta", ENV["LB_ADMIN_USER"]]
EDITORS = ["vishalpandey", "jitendragupta"]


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


def stamp(d: date, hour: int, minute: int) -> str:
    return f"{d} {hour:02d}:{minute:02d}"


admin = call("POST", "/Authentication/Authenticate", {"username": ENV["LB_ADMIN_USER"], "password": ENV["LB_ADMIN_PASSWORD"]})
if not admin.get("isAuthenticated"):
    raise SystemExit("Admin login failed.")
users = {u["userName"]: u for u in call("GET", "/Users/", auth=admin)["users"]}
missing = [u for u in CREATORS if u not in users]
if missing:
    raise SystemExit(f"Users not found: {missing}")
name = {u: f"{users[u]['firstName']} {users[u]['lastName']}".strip() for u in CREATORS}
halls = [(r["resourceId"], r["name"], int(r.get("maxParticipants") or 100))
         for r in call("GET", "/Resources/", auth=admin)["resources"] if str(r.get("statusId")) != "0"]

today = date.today()
start, end = today + timedelta(days=1), today + timedelta(days=DAYS)
window = (f"?startDateTime={urllib.parse.quote(f'{start}T00:00:00{TZ}')}"
          f"&endDateTime={urllib.parse.quote(f'{end}T23:59:59{TZ}')}")

if "--reset" in sys.argv or "--reset-test" in sys.argv:
    old = call("GET", "/Reservations/" + window, auth=admin)["reservations"] or []
    if "--reset-test" in sys.argv:
        old = [r for r in old if "TEST DATA" in (r.get("description") or "")]
    for r in old:
        call("DELETE", f"/Reservations/{r['referenceNumber']}", auth=admin)
    print(f"Deleted {len(old)} bookings from {start} to {end}")

IST = timezone(timedelta(hours=5, minutes=30))


def ist_start(iso: str) -> str:
    """API start time, e.g. 2026-12-20T04:30:00+0000, as 'YYYY-MM-DD HH:MM' in IST."""
    return datetime.strptime(iso, "%Y-%m-%dT%H:%M:%S%z").astimezone(IST).strftime("%Y-%m-%d %H:%M")


def make_booking(hall_id, cap, day, d, s, e, confirmed):
    creator = random.choice(CREATORS)
    created_on = today - timedelta(days=random.randint(0, 20))
    created = stamp(created_on, random.randint(10, 20), random.choice([0, 15, 30, 45]))
    cust = f"{random.choice(FIRST)} {random.choice(LAST)}"
    event = random.choice(EVENTS)
    lines = [f"Customer: {cust}", f"Phone: 9{random.randint(100000000, 999999999)}",
             f"Guests: {random.randint(max(20, cap // 4), cap)}", f"Event: {event}"]
    payments = []
    if confirmed:
        for _ in range(random.choice([1, 1, 2, 2, 3])):
            paid_on = created_on + timedelta(days=random.randint(0, (today - created_on).days))
            payments.append((paid_on, random.choice(range(5000, 75001, 2500)), random.choice(CREATORS)))
        payments.sort()
    advance = sum(p[1] for p in payments)
    # Booking amount: about 15% of confirmed bookings are fully paid; others still have money pending.
    amount = advance if confirmed and random.random() < 0.15 else max(advance + 25000, random.choice(range(50000, 800001, 5000)))
    lines.append(f"Amount: {amount}")
    lines.append(f"Advance: {advance}")
    if not confirmed:
        lines.append(f"Hold until: {min(day, today + timedelta(days=random.randint(0, 3)))}")
    lines.append("Notes: TEST DATA")
    lines.append(f"Created: {created} | {name[creator]}")
    lines += [f"Payment: {p[0]} | {p[1]} | {name[p[2]]}" for p in payments]
    if random.random() < 0.25:
        for _ in range(random.choice([1, 1, 2])):
            edit_on = created_on + timedelta(days=random.randint(0, (today - created_on).days))
            lines.append(f"Edit: {stamp(edit_on, random.randint(11, 21), random.choice([5, 20, 40]))} | "
                         f"{name[random.choice(EDITORS)]} | {random.choice(REASONS)}")
        made["edited"] += 1
    call("POST", "/Reservations/", {
        "resourceId": hall_id, "startDateTime": f"{day}T{s}:00{TZ}", "endDateTime": f"{day}T{e}:00{TZ}",
        "title": f"{event} - {cust}", "description": "\n".join(lines),
        "userId": int(users[creator]["id"]), "termsAccepted": True, "allowParticipation": False,
    }, admin)
    made["confirmed" if confirmed else "tentative"] += 1
    made["payments"] += len(payments)
    by_creator[creator] += 1


taken = {(str(r["resourceId"]), ist_start(r["startDate"])) for r in call("GET", "/Reservations/" + window, auth=admin)["reservations"] or []}
print(f"Existing bookings kept: {len(taken)}")
made = {"confirmed": 0, "tentative": 0, "edited": 0, "payments": 0}
by_creator = {u: 0 for u in CREATORS}

for d in range(DAYS):
    day = start + timedelta(days=d)
    busy = 0.6 if day.weekday() >= 4 else 0.3
    for hall_id, hall, cap in halls:
        for s, e in SLOTS:
            if random.random() > busy or (str(hall_id), f"{day} {s}") in taken:
                continue
            confirmed = random.random() < (0.75 if d < 15 else 0.55 if d < 30 else 0.4)
            # A tentative slot may get 1 to 3 tentative bookings; a confirmed slot gets one booking.
            count = 1 if confirmed else random.choice([1, 1, 1, 2, 2, 3])
            for n in range(count):
                make_booking(hall_id, cap, day, d, s, e, confirmed and n == 0)

print(f"{start} to {end}: {made} | created by {by_creator}")
