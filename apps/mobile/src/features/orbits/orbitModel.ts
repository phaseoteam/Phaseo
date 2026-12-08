import type { Href } from "expo-router";
import type { PhoneOrbit, PhoneOrbitRequest } from "@/features/desktops/protocol";

/** Orbits came to the phone link in protocol 9; an older computer can't list them. */
export const ORBITS_PROTOCOL = 9;
export const ORBITS_HREF = "/orbits";
const segment = (value: string) => encodeURIComponent(value);
export const orbitHref = (desktopId: string, orbitId: string) => `${ORBITS_HREF}/${segment(desktopId)}/${segment(orbitId)}` as Href;

/** The buttons a request answers with in one tap, as the desktop's request card has them. */
export function quickAnswers(request: PhoneOrbitRequest): { label: string; answer: string; primary?: boolean }[] {
  if (request.options?.length) return request.options.map((option) => ({ label: option, answer: option, primary: option === request.recommended }));
  if (request.kind === "review") return [{ label: "Approve", answer: "Approved.", primary: true }];
  if (request.kind === "permission") return [{ label: "Allow", answer: "Allowed.", primary: true }, { label: "Don't allow", answer: "Not allowed." }];
  return [];
}

/** One line under an Orbit's name: what it's doing, or what it needs. */
export function orbitStatusLine(orbit: PhoneOrbit) {
  if (orbit.status === "paused") return "Paused";
  if (orbit.status === "needs-you") return orbit.requests.length === 1 ? "Needs you: 1 request" : `Needs you: ${orbit.requests.length} requests`;
  if (orbit.status === "working") return orbit.plan.current ? `Working on ${orbit.plan.current}` : "Working";
  if (!orbit.job) return "No job yet. Tell it one in its chat.";
  return orbit.plan.total ? `${orbit.plan.done} of ${orbit.plan.total} done` : "Waiting for something to do";
}

/** Snooze choices from `now`: an hour, this evening (before 6 pm), tomorrow at 9 and next Monday at 9, local time. */
export function snoozeChoices(now: Date): { label: string; until: string }[] {
  const at = (days: number, hour: number) => { const value = new Date(now); value.setDate(value.getDate() + days); value.setHours(hour, 0, 0, 0); return value; };
  const choices = [{ label: "In an hour", until: new Date(now.getTime() + 60 * 60 * 1000) }];
  if (now.getHours() < 17) choices.push({ label: "This evening", until: at(0, 18) });
  choices.push({ label: "Tomorrow morning", until: at(1, 9) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  choices.push({ label: "Next week", until: at(toMonday, 9) });
  return choices.map((choice) => ({ label: choice.label, until: choice.until.toISOString() }));
}

/** "shopping-cart" → "ShoppingCart", the name lucide-react-native exports an icon under. */
export const iconComponentName = (name: string) => name.split("-").map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1))).join("");

/** Open requests across Orbits, oldest first, each with its Orbit. */
export function needsYou(orbits: readonly PhoneOrbit[]) {
  return orbits.flatMap((orbit) => orbit.requests.map((request) => ({ orbit, request }))).sort((a, b) => a.request.createdAt.localeCompare(b.request.createdAt));
}
