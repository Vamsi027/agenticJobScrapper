"""Apply helper: works through your apply queue in a visible browser.

For each queued job it opens the application form, attaches your resume and
fills what it can from your profile's "Application answers". It never clicks
Submit: you review the form, fix or finish it, submit it yourself, then tell
the helper what happened. At most 15 applications are recorded per day.

Greenhouse and Lever forms are filled; any other site is just opened for you.

    python -m jobscraper.apply --resume path/to/resume.pdf [--email you@x.com] [--include-later]

Needs SUPABASE_URL and SUPABASE_SECRET_KEY like the scraper (see README).
The browser profile is kept in ~/.jobscraper-apply-browser so site logins persist.
"""

import argparse
import re
import sys
from datetime import datetime, time, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from jobscraper import db

DAILY_LIMIT = 15
PROFILE_DIR = Path.home() / ".jobscraper-apply-browser"

# Question text (lower case) -> answer key. First match wins, so specific rules go first.
RULES = [
    (r"first name|given name", "first_name"),
    (r"last name|surname|family name", "last_name"),
    (r"full name|^name\b|your name", "full_name"),
    (r"e-?mail", "email"),
    (r"phone|mobile", "phone"),
    (r"linkedin", "linkedin"),
    (r"github", "github"),
    (r"portfolio|website|personal site|blog", "website"),
    (r"sponsor", "needs_sponsorship"),
    (r"authori[sz]ed to work|right to work|eligible to work|work authori[sz]ation|legally", "work_authorization"),
    (r"relocat", "willing_to_relocate"),
    (r"on-?site|hybrid|in the office|in-office", "willing_to_work_onsite"),
    (r"notice period|when can you (start|join)|earliest start|start date|available to start", "notice_period"),
    (r"(current|present).{0,30}(ctc|salary|compensation)", "current_salary"),
    (r"(expect|desired).{0,30}(ctc|salary|compensation|pay)|salary (expectation|requirement)", "expected_salary"),
    (r"years of (professional |relevant |total |work )?experience|how many years", "years_experience"),
    (r"current (company|employer|firm|organi[sz]ation)|firm you|company you", "current_company"),
    (r"current (job )?(title|role|position|designation)", "current_title"),
    (r"^country\b|country of residence", "country"),
    (r"location|city|where are you (based|located)", "location"),
]
# Work-status questions are only answered for jobs in your own country: "authorized
# to work?" means something different for a job in Mexico than one in Hyderabad.
WORK_STATUS = {"work_authorization", "needs_sponsorship"}
COUNTRIES = re.compile(
    r"\b(united states|u\.s\.a?|the us|usa|america|canada|mexico|brazil|argentina|colombia|chile|costa rica|"
    r"united kingdom|u\.k\.|uk|england|ireland|germany|france|spain|portugal|netherlands|belgium|poland|"
    r"italy|sweden|denmark|norway|finland|switzerland|austria|romania|serbia|ukraine|israel|uae|"
    r"united arab emirates|saudi arabia|india|singapore|malaysia|philippines|indonesia|vietnam|japan|"
    r"china|korea|australia|new zealand|south africa|nigeria|kenya|egypt)(?!\w)")

# Voluntary demographic questions: only answered from your own "Other questions" lines.
PERSONAL = re.compile(r"gender|race|ethnic|veteran|disabilit|hispanic|latino|sexual orientation|pronoun|transgender")

# Describes every form control on the page (in a frame) and tags it with data-ja-idx.
COLLECT_JS = r"""() => {
  const text = (el) => (el?.innerText || el?.textContent || "").replace(/[*✱]/g, " ").replace(/\s+/g, " ").trim();
  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l && text(l)) return text(l);
    }
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((i) => text(document.getElementById(i))).join(" ").trim();
      if (t) return t;
    }
    return text(el.closest("label")) || el.getAttribute("aria-label") || "";
  };
  const questionOf = (el) => {
    const legend = el.closest("fieldset")?.querySelector("legend");
    if (legend && text(legend)) return text(legend);
    const lever = el.closest(".application-question")?.querySelector(".application-label");
    if (lever && text(lever)) return text(lever);
    return "";
  };
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const fields = [];
  const groups = new Map();
  let i = 0;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (["hidden", "submit", "button", "image", "reset", "search"].includes(el.type)) continue;
    if (el.name === "g-recaptcha-response" || el.closest("[aria-hidden=true]")) continue;
    const idx = String(i++);
    el.setAttribute("data-ja-idx", idx);
    const required = el.required || el.getAttribute("aria-required") === "true";
    if (el.type === "radio" || el.type === "checkbox") {
      const key = el.name || idx;
      if (!groups.has(key)) {
        const g = { kind: el.type, question: questionOf(el), required, options: [] };
        groups.set(key, g);
        fields.push(g);
      }
      groups.get(key).options.push({ idx, label: labelOf(el), checked: el.checked });
      continue;
    }
    if (el.type !== "file" && !visible(el)) continue;
    const question = labelOf(el) || questionOf(el) || el.placeholder || "";
    if (!question) continue; // e.g. the hidden twin input of a React dropdown
    fields.push({
      kind: el.type === "file" ? "file" : el.tagName === "SELECT" ? "select"
        : el.getAttribute("role") === "combobox" ? "combo" : "text",
      idx, question, required, id: el.id, name: el.name, value: el.value,
      options: el.tagName === "SELECT" ? [...el.options].map((o) => o.text.trim()) : [],
    });
  }
  return fields;
}"""


# ---------------------------------------------------------------- answers

def build_context(applicant, answers, job_location):
    home = [c.get("city", "").lower() for c in applicant.get("locations") or [] if c.get("city")]
    if answers.get("country"):
        home.append(answers["country"].lower())
    return {"home": home, "job_location": job_location or ""}


def build_answers(applicant):
    answers = {k: str(v).strip() for k, v in (applicant.get("apply_answers") or {}).items()
               if k != "custom" and v not in (None, "")}
    name = (applicant.get("name") or "").split()
    answers.setdefault("first_name", name[0] if name else "")
    answers.setdefault("last_name", " ".join(name[1:]))
    answers.setdefault("email", applicant.get("email") or "")
    locations = applicant.get("locations") or []
    if locations:
        answers.setdefault("location", locations[0].get("city", ""))
    if applicant.get("years_experience") is not None:
        answers.setdefault("years_experience", str(int(float(applicant["years_experience"]))))
    answers["full_name"] = " ".join(x for x in (answers.get("first_name"), answers.get("last_name")) if x)
    custom = [(c["match"].lower(), c["answer"]) for c in (applicant.get("apply_answers") or {}).get("custom", [])
              if c.get("match") and c.get("answer")]
    return {k: v for k, v in answers.items() if v}, custom


def work_status_ok(q, ctx):
    """True if a work-authorization question is about the user's own country."""
    home = ctx.get("home", [])
    named = COUNTRIES.findall(q)
    if named:
        return any(n in home for n in named)
    job_location = ctx.get("job_location", "").lower()
    return any(h in job_location for h in home)


def answer_for(question, answers, custom, ctx=None):
    """The answer for a question, or None to leave it for the user."""
    q = question.lower()
    for match, answer in custom:
        if match in q:
            return answer
    if PERSONAL.search(q):
        return None
    keys = [key for pattern, key in RULES if re.search(pattern, q)]
    if not keys:
        return None
    if keys[0] in WORK_STATUS:
        # "authorized to work WITHOUT sponsorship?" mixes both: answer it yourself.
        if WORK_STATUS <= set(keys) or not work_status_ok(q, ctx or {}):
            return None
    return answers.get(keys[0])


def pick_option(options, answer):
    """Index of the option that best fits the answer, or None."""
    a = answer.strip().lower()
    norm = [o.strip().lower() for o in options]
    for test in (
        lambda o: o == a,
        lambda o: o.startswith(a) or (len(o) > 1 and a.startswith(o)),
        lambda o: o.split()[:1] == a.split()[:1] and a.split()[:1][0] in ("yes", "no"),
        lambda o: a in o,
    ):
        for i, o in enumerate(norm):
            if o and o not in ("select...", "select", "--") and test(o):
                return i
    return None


# ---------------------------------------------------------------- forms

def form_url(app):
    url = app["url"]
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    if "lever.co" in host:
        return url if url.rstrip("/").endswith("/apply") else url.rstrip("/") + "/apply"
    if "greenhouse.io" in host:
        # Job pages on job-boards.greenhouse.io don't always include the form.
        m = re.match(r"/([^/]+)/jobs/(\d+)", parsed.path)
        if m:
            return f"https://job-boards.greenhouse.io/embed/job_app?for={m[1]}&token={m[2]}"
        return url
    job_id = parse_qs(parsed.query).get("gh_jid", [None])[0]
    if app.get("source") == "greenhouse" and job_id and app.get("company"):
        # Company career pages embed Greenhouse; open its own form directly.
        return f"https://job-boards.greenhouse.io/embed/job_app?for={app['company']}&token={job_id}"
    return url


def fill_form(page, resume, answers, custom, ctx=None):
    """Fill every frame's form. Returns (filled questions, questions left for the user)."""
    filled, left = [], []
    for frame in page.frames:
        try:
            fields = frame.evaluate(COLLECT_JS)
        except Exception:
            continue
        # Resume first: Lever re-fills fields from it, so ours must come after.
        fields.sort(key=lambda f: f["kind"] != "file")
        for f in fields:
            question = f["question"]
            try:
                done = fill_field(frame, f, resume, answers, custom, ctx)
            except Exception:
                done = False
            if done:
                filled.append(question)
            elif f["required"] or f["kind"] in ("radio", "select", "combo"):
                left.append(question or "(unlabelled question)")
    return filled, left


def fill_field(frame, f, resume, answers, custom, ctx=None):
    loc = lambda idx: frame.locator(f'[data-ja-idx="{idx}"]')
    q = f["question"].lower()
    if f["kind"] == "file":
        if re.search(r"resume|cv\b", q + " " + f["id"].lower() + " " + f["name"].lower()):
            loc(f["idx"]).set_input_files(str(resume))
            frame.page.wait_for_timeout(2500)  # let the site parse it
            return True
        return False

    answer = answer_for(f["question"], answers, custom, ctx)
    if not answer:
        return False

    if f["kind"] == "text":
        loc(f["idx"]).fill(answer)
        return True
    if f["kind"] == "select":
        i = pick_option(f["options"], answer)
        if i is None:
            return False
        loc(f["idx"]).select_option(index=i)
        return True
    if f["kind"] in ("radio", "checkbox"):
        if f["kind"] == "checkbox" and len(f["options"]) > 1:
            return False  # "select all that apply" lists are left to you
        i = pick_option([o["label"] for o in f["options"]], answer)
        if i is None:
            return False
        loc(f["options"][i]["idx"]).check()
        return True
    if f["kind"] == "combo":
        # React dropdowns: type to filter, then click the best option.
        place = bool(re.search(r"location|city", q))
        box = loc(f["idx"])
        box.click()
        if place:  # suggestions come from a search as you type
            box.press_sequentially(answer, delay=60)
            frame.page.wait_for_timeout(2500)
        else:
            box.fill(answer.split("(")[0].strip())
            frame.page.wait_for_timeout(400)
        # Only the open list: other dropdowns (e.g. phone country codes) keep theirs in the page.
        options = frame.locator('[role="option"]:visible')
        texts = [t.strip() for t in options.all_inner_texts()]
        i = (0 if texts else None) if place else pick_option(texts, answer)
        if i is None or not texts:
            box.press("Escape")
            box.fill("")
            return False
        options.nth(i).click()
        return True
    return False


# ---------------------------------------------------------------- queue

def pick_user(conn, email):
    if email:
        rows = db._check(conn.get("/applicant", params={"select": "*", "email": f"eq.{email.lower()}"})).json()
        if not rows:
            sys.exit(f"No profile with email {email}.")
        return rows[0]
    queued = db._check(conn.get("/applications", params={
        "select": "user_id", "status": "in.(queued,needs_you)"})).json()
    users = {r["user_id"] for r in queued}
    if not users:
        sys.exit("Your apply queue is empty. Queue jobs in the web app first.")
    if len(users) > 1:
        sys.exit("Several people have queued jobs: pass --email you@example.com.")
    rows = db._check(conn.get("/applicant", params={"select": "*", "user_id": f"eq.{users.pop()}"})).json()
    if not rows:
        sys.exit("Queued jobs belong to an account without a profile.")
    return rows[0]


def applied_today(conn, user_id):
    midnight = datetime.combine(datetime.now().date(), time()).astimezone(timezone.utc).isoformat()
    resp = conn.get("/applications", params={
        "select": "id", "user_id": f"eq.{user_id}", "status": "eq.applied", "applied_at": f"gte.{midnight}"},
        headers={"Prefer": "count=exact", "Range": "0-0"})
    return db._content_range_total(db._check(resp))


def set_status(conn, app_id, status):
    db._check(conn.patch("/applications", params={"id": f"eq.{app_id}"}, json={"status": status},
                         headers={"Prefer": "return=minimal"}))


def ask(prompt, choices):
    while True:
        reply = input(prompt).strip().lower()[:1]
        if reply in choices:
            return reply


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--resume", required=True, help="Resume file to attach (PDF)")
    parser.add_argument("--email", help="Whose queue to work through (needed if several people use the app)")
    parser.add_argument("--include-later", action="store_true", help="Also retry jobs marked 'Needs you'")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(errors="replace")

    resume = Path(args.resume).expanduser().resolve()
    if not resume.is_file():
        sys.exit(f"Resume not found: {resume}")

    conn = db.client()
    applicant = pick_user(conn, args.email)
    answers, custom = build_answers(applicant)
    statuses = "in.(queued,needs_you)" if args.include_later else "eq.queued"
    queue = db._check(conn.get("/applications", params={
        "select": "id,title,company,url,source,status,job_postings(location)", "user_id": f"eq.{applicant['user_id']}",
        "status": statuses, "order": "created_at"})).json()
    done_today = applied_today(conn, applicant["user_id"])
    print(f"{len(queue)} jobs in the queue; {done_today}/{DAILY_LIMIT} applied today.")
    if done_today >= DAILY_LIMIT:
        return print("Daily limit reached. Come back tomorrow.")
    if not queue:
        return
    missing = [k for k in ("phone", "linkedin", "notice_period", "work_authorization") if k not in answers]
    if missing:
        print(f"Tip: add {', '.join(missing)} under 'Application answers' in the web app to fill more fields.")

    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch_persistent_context(
            str(PROFILE_DIR), headless=False, viewport=None, args=["--start-maximized"])
        page = browser.pages[0] if browser.pages else browser.new_page()
        for n, app in enumerate(queue, 1):
            if done_today >= DAILY_LIMIT:
                print(f"\nReached {DAILY_LIMIT} applications today. The rest stay queued.")
                break
            url = form_url(app)
            print(f"\n[{n}/{len(queue)}] {app['title']} - {app.get('company') or ''}\n  {url}")
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=45000)
                page.wait_for_timeout(3000)
                ctx = build_context(applicant, answers, (app.get("job_postings") or {}).get("location"))
                filled, left = fill_form(page, resume, answers, custom, ctx)
                print(f"  Filled {len(filled)} field(s).")
                if left:
                    print("  Answer these yourself: " + "; ".join(q[:70] for q in left[:12]))
            except Exception as exc:
                print(f"  Could not fill this page ({str(exc).splitlines()[0]}). Fill it in the browser.")
            print("  Review the form in the browser and click Submit yourself.")
            reply = ask("  Then type a = applied, l = later, s = skip, q = quit: ", "alsq")
            if reply == "q":
                break
            status = {"a": "applied", "l": "needs_you", "s": "skipped"}[reply]
            set_status(conn, app["id"], status)
            done_today += status == "applied"
        browser.close()
    print(f"\nDone. {done_today}/{DAILY_LIMIT} applied today.")


if __name__ == "__main__":
    main()
