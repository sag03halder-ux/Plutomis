import type { Guide } from "./types";

export const meetingsAndBooking: Guide = {
  slug: "meetings-and-booking",
  title: "Meetings and your booking page",
  summary: "Set your hours and meeting types, share a booking link and know exactly who is told what.",
  topic: "inbox",
  minutes: 3,
  icon: "calendar",
  blocks: [
    { type: "paragraph", text: "When a conversation goes well, the next step is a call. The [Calendar](/calendar) holds your meetings, your weekly hours and a public booking page where people pick a time that works for them." },
    { type: "heading", id: "setup", text: "Set it up in three steps" },
    { type: "diagram", id: "booking-flow", caption: "A visitor picks a time on your page, the meeting lands on your calendar and you get a notification." },
    { type: "steps", items: [
      { title: "Set your weekly hours", body: "In Calendar, Settings, Availability choose the days and times people may book. A sensible start is Monday to Friday, 09:00 to 17:00. You can also add days off and extra hours." },
      { title: "Create a meeting type", body: "In Meeting types choose a name, a length, where it happens (Google Meet, your own meeting link, a phone call or in person) and any questions to ask the person booking. You can also add buffers before and after and a minimum notice." },
      { title: "Turn on your booking page", body: "In Booking page choose which meeting types are offered, add a title and a message to show after booking, and switch the page on. It is off until you switch it on." },
    ] },
    { type: "tryIt", label: "Open booking settings", to: "/calendar?tab=settings", note: "Nothing is public until you switch the booking page on." },
    { type: "heading", id: "link", text: "Your booking link" },
    { type: "paragraph", text: "Your page lives at `/book/` followed by the short name you choose, on your Plutomis address. Anyone with the link can book, with no account. They only see the times you offer. If you switch the page off, the link answers that it is not valid." },
    { type: "paragraph", text: "From the Inbox, Offer times adds a few free times and a booking link made for that person into your message. You press Send." },
    { type: "heading", id: "google", text: "Google Calendar (optional)" },
    { type: "paragraph", text: "Connect Google Calendar in [Settings](/settings?tab=calendar). Then new meetings are written to your calendar and checked for conflicts, your busy time blocks booking, and Google Meet meetings get a Meet link." },
    { type: "callout", tone: "careful", title: "Local mode", text: "With no Google Calendar connected, Calendar shows Local mode. Meetings are saved in Plutomis only, with no calendar events and no Meet links. It works, but your other calendar is not checked, so you could be booked over something." },
    { type: "heading", id: "who-hears", text: "Who is told what" },
    { type: "paragraph", text: "These are the real behaviours, from the code:" },
    { type: "list", items: [
      "**The person booking** sees a confirmation screen with the time, your message, a calendar file to download and a private link to change or cancel the meeting.",
      "**If Google Calendar is connected**, the meeting is created on your calendar with the person's email address as a guest, so Google sends them its usual invitation. Changes and cancellations send Google's updates too.",
      "**You** get a notification in the bell when a meeting is booked, moved or cancelled. You are not notified about a change you made yourself. If you switched off in-app notifications, you will not see them.",
      "**If something goes wrong** with the calendar, the meeting is kept, marked as needing attention, and you are notified. A meeting is never cancelled because of a calendar error.",
    ] },
    { type: "paragraph", text: "Plutomis does not send its own confirmation or reminder email for a booking. The email the person receives comes from Google Calendar." },
    { type: "callout", tone: "why", title: "No double booking", text: "Two people cannot book the same time. The booking is checked against your existing meetings and, with Google connected, your live busy time before it is confirmed." },
    { type: "faq", items: [
      { q: "Can I use Calendly instead?", a: "Yes. A meeting type can be marked as booked on an external page. Plutomis offers no times for it and sends people to your link." },
      { q: "Can a teammate have their own page?", a: "Yes. Each person edits their own booking page, and owners and admins can edit anyone's." },
    ] },
    { type: "checklist", title: "Before you move on", items: [
      "My weekly hours are set.",
      "I have at least one meeting type.",
      "I know whether I am in Local mode or connected to Google Calendar.",
    ] },
  ],
};
