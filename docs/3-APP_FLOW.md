# 3. App Flow — Roshan Rozgar

Part of the five project documents in `docs/`.

Worker screens show icon and number first, a few words of Urdu second, and a speaker button that reads the screen or item aloud on tap. Nothing speaks by itself except the onboarding questions and a ringtone for a new job. One primary action per screen.

| # | Screen | Role | Primary action | Notes / states |
|---|---|---|---|---|
| 1 | Role pick | both | Tap picture: worker (tools) or customer (house) | No text needed |
| 2 | Sign in | both | Worker: phone number on the number pad, then the SMS code; or one big "Continue with Google" button. Customer: phone, Google, or email + password | Firebase Auth. Worker enters digits only, never letters; error = shake + audio |
| 3 | Voice onboarding | worker | Answer four spoken questions one at a time: name, work, area, years | One question at a time. The question plays; the worker taps the mic, speaks, and taps again. The screen says it is understanding (about 3 s), then shows and speaks what it understood (tick) and moves to the next question. Unclear answer → it says so, shows what it heard, and asks the same question once more; then the trade falls to the icon picker and the other questions are skipped. A question already answered in an earlier reply is not asked. Asks for location permission |
| 4 | Profile confirm | worker | ✓ confirm or 🎤 redo | Shows trade icon, name, area, years; low confidence → 5 trade icons to tap. A − / + stepper sets the team size (1 = works alone, up to 20, counting the worker); also on the profile edit screen. Not asked by voice |
| 5 | Worker home | worker | Big online/offline toggle | New job: ringtone only, then a card with trade icon, distance, short Urdu text and a speaker button; busy state when on a job |
| 6 | Describe problem | customer | Mic, text box or camera | Result: trade + urgency + price range, editable. The check step has a − / + stepper for the days of work (1 to 30, default 1); with more than one day, prices are agreed per day |
| 7 | Worker list | customer | Tap a worker | Distance, rating, jobs done, "Team of 4" badge; a "Teams only" toggle; empty state: "no one free nearby, widen area" |
| 8 | Worker profile | customer | "Request this worker" | Trust summary, tags, reviews, intro audio, team badge |
| 9 | Job chat | both | Hold mic to send voice note | Every message the worker receives has a play button, whether the customer spoke or typed. Offer card with price + ✓ / ✗ and the fair-price meter (below / within / above the trade's usual range, in words; hidden while the trade has too few completed jobs); number pad to make an offer, with the usual range and a "Use fair price" button; status bar on top. Multi-day job: the worker sees "3-day job" before offering, offers are daily rates and every price reads "Rs 1,500 per day × 3 days = Rs 4,500". Team: offers say the price is for the whole team, and the meter notes that the usual range is for one worker |
| 9a | Start the job | both | Customer: sees a 4-digit start code and tells it to the worker on arrival. Worker: types it on a number pad | The fourth digit sends it. Wrong code: the boxes shake and clear, the reason is shown and read out by screen readers. 5 wrong tries lock the start for a while. The code is not shown once work has started |
| 10 | Complete + review | both | Worker: "job done". Customer: three star rows (quality of work, punctuality, fair price) + voice | Review only after `completed`; all three rows required. Profiles show the overall rating and the three averages |
| 11 | Identity check | worker | On the profile: type the CNIC number (13 digits, shown as 12345-1234567-1, number keyboard) and take one photo of the card front | States: not sent, waiting for check, ID verified, not accepted (with the reason; send again). A line says only the team that checks identities sees the card. Verified cannot be changed. When the server has no CNIC key, says checks are not available right now |
| 12 | Admin home | admin | Identity checks: open the oldest waiting card, then "Mark verified" or "Not accepted" with one of three reasons | The admin's only screen (nav: admin home, sign out, language). Shows the full CNIC and the photo (opens full size). After a decision, back to the list with the focus on its heading. A second section (safety alerts) will sit under it |

**Flow:** 1 → 2 → worker: 3 → 4 → 5 → (job arrives) 9 → 9a → 10; any time: 11. Customer: 6 → 7 → 8 → 9 → 9a → 10. Admin: customer sign-in → 12 (every other app address sends an admin to 12, and sends workers and customers away from it).

**Identity check states:** none → (worker sends) `pending` → (admin) `verified` or `rejected`; `rejected` → (worker sends again) `pending`. Customers see an "ID verified" badge on worker cards and profiles, nothing else.

**Job states:** `requested` → (offer accepted) `confirmed` → (worker enters the start code) `in_progress` → `completed`. Any state before `completed` can go to `cancelled`.
