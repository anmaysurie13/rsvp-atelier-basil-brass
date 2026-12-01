/** Email templates. Every subject starts with "[event_id]". */
export type EmailKind = "invite" | "reminder" | "clarification" | "acknowledgement" | "waitlist" | "escalation" | "final" | "rejection";

export const GUEST_KINDS: EmailKind[] = ["invite", "reminder", "clarification", "acknowledgement", "waitlist"];
export const HOST_KINDS: EmailKind[] = ["escalation", "final", "rejection"];

interface Ev {
  eventCode: string;
  eventName: string;
  deadlineAt: Date;
}
interface G {
  name: string;
  replyToken: string;
}

function fmt(d: Date) {
  return d.toUTCString().replace("GMT", "UTC");
}
const firstName = (n: string) => n.split(/\s+/)[0] || n;
const footer = (g: G) => `\n\nPlease reply directly to this email.\nRef: ${g.replyToken}\n— Basil & Brass Events`;

const QUESTIONS = `Could you reply and let us know:
1. Will you be attending?
2. Will anyone be accompanying you? If so, how many people?
3. Do you or your companions have any dietary requirements?`;

export function inviteEmail(ev: Ev, g: G) {
  return {
    subject: `[${ev.eventCode}] You're invited: ${ev.eventName} — please RSVP`,
    body: `Dear ${firstName(g.name)},\n\nYou are warmly invited to ${ev.eventName}.\n\n${QUESTIONS}\n\nPlease reply by ${fmt(ev.deadlineAt)}.${footer(g)}`,
  };
}

export function reminderEmail(ev: Ev, g: G, n: number) {
  return {
    subject: `[${ev.eventCode}] Reminder ${n} of 2: ${ev.eventName} — please RSVP`,
    body: `Dear ${firstName(g.name)},\n\nA gentle reminder that we haven't yet heard from you about ${ev.eventName}.\n\n${QUESTIONS}\n\nReplies close at ${fmt(ev.deadlineAt)}. If you would rather not receive further emails, just say so.${footer(g)}`,
  };
}

export function clarificationEmail(ev: Ev, g: G) {
  return {
    subject: `[${ev.eventCode}] Quick question about your RSVP for ${ev.eventName}`,
    body: `Dear ${firstName(g.name)},\n\nThank you for your reply. We weren't completely sure of your plans, so could you confirm in a line:\n- Yes or no — will you attend?\n- How many people (if any) will come with you?\n- Any dietary requirements?\n\nThis is our only follow-up. If we can't confirm your plans before replies close at ${fmt(ev.deadlineAt)}, we will not be able to hold a seat for you.${footer(g)}`,
  };
}

export function waitlistEmail(ev: Ev, g: G) {
  return {
    subject: `[${ev.eventCode}] Waitlist: ${ev.eventName}`,
    body: `Dear ${firstName(g.name)},\n\nThank you for confirming. Unfortunately ${ev.eventName} has reached the venue's capacity, so you are on the WAITLIST and no seat is reserved for you (or your companions) at this time. The host will contact you if a place becomes available.\n\n— Basil & Brass Events`,
  };
}

export function escalationEmail(ev: { eventCode: string; eventName: string }, guest: { guestCode: string; name: string; email: string }) {
  return {
    subject: `[${ev.eventCode}] ESCALATION [${guest.guestCode}]`,
    body: `VIP guest ${guest.name} (${guest.guestCode}, ${guest.email}) did not reply before the RSVP window for ${ev.eventName} closed.\n\nThey are NOT counted in the final headcount. This is your call — please follow up personally if needed.\n\n— RSVP Atelier`,
  };
}

export function rejectionEmail(eventCode: string | null, errors: { sheet?: string; row?: number; column?: string; message: string }[], filename: string | null) {
  const list = errors
    .map((e) => `- ${[e.sheet, e.row ? `row ${e.row}` : null, e.column].filter(Boolean).join(" / ")}${e.sheet || e.row || e.column ? ": " : ""}${e.message}`)
    .join("\n");
  return {
    subject: `[${eventCode ?? "UNKNOWN-EVENT"}] Guest list upload rejected — action needed`,
    body: `The guest list${filename ? ` "${filename}"` : ""} could not be accepted, so NO emails have been sent to any guest.\n\nPlease fix the following and upload again:\n${list}\n\n— RSVP Atelier`,
  };
}

export function acknowledgementEmail(ev: Ev, g: G, r: { plusOnes: number; dietary: { requirement: string; count: number; quantified: boolean; person: string }[] }) {
  const party = r.plusOnes === 0 ? "just you (1 seat)" : `you plus ${r.plusOnes} (${r.plusOnes + 1} seats)`;
  const diet = r.dietary.length ? r.dietary.map((d) => `${d.requirement}${d.quantified && d.count > 1 ? ` ×${d.count}` : ""} (${d.person})`).join(", ") : "none stated";
  return {
    subject: `[${ev.eventCode}] RSVP received: ${ev.eventName}`,
    body: `Dear ${firstName(g.name)},

Thank you — we've recorded your RSVP for ${ev.eventName}:
- Attending: yes
- Party: ${party}
- Dietary requirements: ${diet}

If anything is wrong, simply reply with the correction before replies close at ${fmt(ev.deadlineAt)}. Seats are confirmed when replies close; VIP guests are seated first and then in reply order, and we will email you only if you end up on the waitlist.${footer(g)}`,
  };
}
