// API contract. Source of truth: docs/2-TRD.md — change both in the same PR and tag Humza.

export type Trade = 'electrician' | 'plumber' | 'ac_technician' | 'carpenter' | 'mechanic';
export type Urgency = 'now' | 'today' | 'flexible';
export type JobStatus = 'requested' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled';

// role 'admin' comes from the server's ADMINS setting; nobody picks it at sign-up.
export type User = { id: number; email: string | null; phone: string | null; role: 'worker' | 'customer' | 'admin'; name: string | null; photo_url: string | null };

export type OnboardField = 'name' | 'trade' | 'area' | 'years_exp';
export type OnboardAnswer = {                // AI reading of one spoken answer; nothing is saved yet
  field: OnboardField;                // the question that was asked
  profile: { name?: string; trade?: Trade; skills?: string[]; area?: string; years_exp?: number };
                                      // whatever was understood; may include other fields, empty if nothing
  confidence: number; transcript: string; audio_url: string;
};

export type WorkerCard = {
  id: number; name: string; trade: Trade; area: string | null; years_exp: number | null;
  team_size: number;                  // the worker plus helpers, 1 to 20; 1 = works alone
  photo_url: string | null; intro_audio_url: string | null;
  is_online: boolean; available: boolean; distance_km: number | null;
  rating_avg: number | null; jobs_done: number; trust_summary: string | null; tags: string[];
  verified: boolean;                  // identity (CNIC) checked by the team; nothing else about it is shared
};
export type PriceRange = { low: number; high: number; sample: number } | null;
export type RatingParts = { quality: number; punctuality: number; price: number };   // stars 1 to 5, or their averages
export type Review = { job_id: number; rating: number;                 // rating: overall, the average of the three, one decimal
                       quality: number; punctuality: number; price: number;
                       body: string | null; audio_url: string | null; tags: string[]; created_at: string };
export type WorkerDetail = WorkerCard & { rating_parts: RatingParts | null; reviews: Review[]; price_range: PriceRange };

export type Problem = { trade: Trade | null; trade_confidence: number; urgency: Urgency;
                 description: string; photo_url: string | null; price_range: PriceRange };

export type Job = { id: number; customer: User; worker: WorkerCard; trade: Trade; description: string;
             urgency: Urgency; photo_url: string | null; status: JobStatus;
             days: number;                // working days, 1 to 30, fixed when the request is made
             agreed_price: number | null; // the daily rate when days > 1
             total_price: number | null;  // agreed_price × days; null until a price is agreed
             start_code: string | null;   // 4 digits; only to the customer, only while confirmed
             location: Place | null;      // the job address; to both parties, only while confirmed or in progress
             brief_ur: string | null; brief_audio_url: string | null;   // short Urdu summary + its audio; arrive via job.updated
             created_at: string; completed_at: string | null; reviewed: boolean };
export type Message = { id: number; job_id: number; sender_id: number; kind: 'text' | 'voice' | 'offer';
                 body: string | null; audio_url: string | null;
                 body_ur: string | null; speech_url: string | null;   // typed text in Urdu script + its audio, for the worker
                 suggested_price: number | null;
                 offer_price: number | null; offer_status: 'pending' | 'accepted' | 'rejected' | null;
                 created_at: string };

// Identity checks (CNIC). The worker never gets the full number back, only the last four digits.
export type CheckStatus = 'none' | 'pending' | 'verified' | 'rejected';
export type CheckReason = 'photo_unclear' | 'number_mismatch' | 'not_cnic';
export type OwnCheck = { available: boolean;          // false: checks are switched off on the server for now
                         status: CheckStatus; cnic_masked: string | null;   // *****-****567-1
                         reason: CheckReason | null; submitted_at: string | null; decided_at: string | null };
export type PendingCheck = { worker_id: number; name: string; trade: Trade; area: string | null; submitted_at: string };
export type AdminCheck = PendingCheck & { status: Exclude<CheckStatus, 'none'>;
                         cnic: string | null;          // 12345-1234567-1, admins only
                         has_photo: boolean; reason: CheckReason | null; decided_at: string | null };

export type Place = { lat: number; lng: number };

// Safety. The emergency contact goes only to its owner and to admins looking at their SOS alert.
export type EmergencyContact = { name: string; phone: string };   // phone in +92 form: +923001234567
export type SosAck = { id: number; raised_at: string };
export type SosParty = { id: number; name: string | null; role: 'worker' | 'customer'; phone: string | null };
export type SosAlert = { id: number; job: { id: number; trade: Trade; status: JobStatus };
                         raised_by: SosParty; other: SosParty;
                         emergency_contact: EmergencyContact | null;          // the raiser's
                         location: Place & { source: 'position' | 'job' };   // the phone's position, or the job address
                         raised_at: string; handled_at: string | null;
                         handled_by: { id: number; name: string | null } | null; note: string | null };
export type SosAlerts = { open: SosAlert[]; handled: SosAlert[] };  // open newest first; the last 20 handled

export type Event =
  | { type: 'job.created';     data: Job }       // to the worker
  | { type: 'job.updated';     data: Job }       // to both parties
  | { type: 'message.created'; data: Message }   // to both parties
  | { type: 'message.updated'; data: Message };  // transcript, suggested_price, body_ur or speech_url filled in
