# 1. Product Requirements — Roshan Rozgar

Part of the five project documents in `docs/`.

**What:** a mobile-first web app that connects households with nearby skilled trade workers (electrician, plumber, AC technician, carpenter, mechanic) in Islamabad/Rawalpindi.

**Users**
- **Worker:** limited literacy, speaks Urdu/Punjabi-accented Urdu, has a smartphone. Never has to read or type. Information is shown as icon and number first, a few words of Urdu text second, and a speaker button reads it aloud on demand.
- **Customer:** literate, in a hurry, wants someone nearby, free now, competent and safe.
- **Admin:** a small team listed in the server's `ADMINS` setting (never chosen at sign-up). Follows up SOS alerts and checks workers' CNIC cards. One screen, `/app/admin`.

**The five outcomes (all must work, both roles, one flow)**

| # | Outcome | How we deliver it |
|---|---|---|
| 1 | Onboarding | Worker answers four short spoken questions; AI builds the profile as they go; worker confirms with one tap |
| 2 | Discovery | Customer says/types/photographs the problem; AI picks the trade; list of workers who are online, not on a job, sorted by distance |
| 3 | Communication | Voice-note chat with transcripts; price is a structured offer accepted with one tap |
| 4 | Booking | Accepting an offer confirms the job; DB allows one active job per worker |
| 5 | Trust | Star + voice review, only on a completed job; AI tags and a summary on the profile |

**Customer-depth features (in this order; cut from the bottom)**
1. Price range for the trade before hiring (from completed jobs)
2. Trust card: verified reviews, AI summary, jobs done
3. Job status that keeps itself up to date (open screens refresh every 4 to 5 seconds)
4. Photo of the problem → trade *(stretch)*
5. Map of nearby workers, Leaflet *(stretch)*

**Identity checks:** a worker can send their CNIC number and one photo of the card front from their profile; an admin marks it verified or not accepted (with a preset reason). Verified workers carry an "ID verified" badge. Customers see only the badge.

**Safety (SOS):** every user can save one emergency contact. During a booked job either party can press SOS: the phone offers a call to 15 (police) and a ready-made SMS with their location to the contact, and our team gets an alert on the admin screen to follow up. The other party is not told. The app sends no SMS itself.

**Not building:** payments, automatic CNIC checks against NADRA, scheduling for later, worker live GPS tracking, live location sharing, SMS sent by the app, a full admin panel (only identity checks and safety alerts), native app.

**Never cut:** voice onboarding, the booking constraint, the review step.

**What sets us apart (build after the core flow is green; all three are cheap)**
1. **Everything the worker receives can be heard.** Job summaries and the customer's typed messages get an Urdu speaker button, so the worker can *receive* information without reading, not only send it. Nothing speaks by itself except the onboarding questions and a ringtone. If Urdu text-to-speech is poor, fall back to icon + number + text only and list it as a limitation.
2. **Live double-booking proof.** In the demo, fire two accepts at the same worker at once; one confirms, one gets 409. It is the race test, run in front of the judges.
3. **Measured model choice.** The A vs B speech-to-text results on our five Urdu clips go in the README as a table.
