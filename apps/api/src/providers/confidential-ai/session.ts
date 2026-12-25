import type { SharedSession } from "@confidential.ai/c8s-verify/holder";
import type { GatewayBindings } from "@/runtime/env.types";
import { openSession } from "./holder";

type Stored = { id: string; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; idleUntil: number };
const minute = 60_000;
const renewalAt = (s: SharedSession) => {
	const lifetime = (s.maxAgeSeconds ?? 18000) * 1000;
	return expires(s) - Math.min(10 * minute, lifetime / 10);
};
const expires = (s: SharedSession) => (s.establishedAt + (s.maxAgeSeconds ?? 18000)) * 1000;
const idleMs = (s: SharedSession) => Math.min(300, s.idleTtlSeconds ?? 300) * 1000;

// Only accessible through the private namespace. No inference payload traverses the DO.
export class ConfidentialSession {
	private pending?: Promise<SharedSession>;
	private readonly store: DurableObjectStorage;
	private readonly key: Promise<CryptoKey>;
	private readonly pins: { taImages: string; operatorKeys: string };

	constructor(ctx: DurableObjectState, env: GatewayBindings) {
		this.store = ctx.storage;
		const { CONFIDENTIAL_AI_TA_IMAGES: taImages, CONFIDENTIAL_AI_OPERATOR_KEYS: operatorKeys,
			CONFIDENTIAL_AI_SESSION_KEY: key } = env;
		if (!taImages || !operatorKeys || !key) throw new Error("confidential_ai_unconfigured");
		this.pins = { taImages, operatorKeys };
		const bytes = Uint8Array.from(atob(key), c => c.charCodeAt(0));
		if (bytes.length !== 32) throw new Error("confidential_ai_invalid_session_key");
		this.key = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
	}

	private cipher(iv: Uint8Array<ArrayBuffer>) {
		// A pin change must never restore a session established under the old policy.
		return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(JSON.stringify(this.pins)) };
	}

	private async read() {
		const stored = await this.store.get<Stored>("session");
		if (!stored || stored.idleUntil <= Date.now()) return;
		const key = await this.key;
		try {
			const bytes = await crypto.subtle.decrypt(this.cipher(stored.iv), key, stored.data);
			const session: SharedSession = JSON.parse(new TextDecoder().decode(bytes));
			if (expires(session) > Date.now()) return session;
		} catch {
			// Key rotation or invalid state requires a new hardware handshake.
			return;
		}
	}

	private async save(session: SharedSession, usedAt: number) {
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const bytes = new TextEncoder().encode(JSON.stringify(session));
		const data = await crypto.subtle.encrypt(this.cipher(iv), await this.key, bytes);
		const idleUntil = usedAt + idleMs(session);
		const next = Math.min(usedAt + Math.min(3 * minute, idleMs(session) * 0.6),
			renewalAt(session));
		if (next <= Date.now()) throw new Error("confidential_ai_session_too_short");
		await this.store.transaction(async txn => {
			await txn.put("session", { id: session.sessionId, iv, data, idleUntil });
			await txn.setAlarm(next);
		});
		return session;
	}

	private async replace() {
		const { attest } = await import("./attest");
		const session = await attest(this.pins.taImages, this.pins.operatorKeys);
		return this.save(session, session.establishedAt * 1000);
	}

	private async maintain() {
		const session = await this.read();
		if (session && renewalAt(session) > Date.now()) {
			const holder = await openSession(session);
			const started = Date.now();
			try {
				const res = await holder.fetch("/health", { signal: AbortSignal.timeout(15_000) });
				if (res.status === 200 && JSON.parse(await res.text()).status === "ok") {
					return this.save(session, started);
				}
			} catch {
				// Only health checks may trigger replacement. Never replay an inference.
			} finally {
				holder.close();
			}
		}
		return this.replace();
	}

	private refresh() {
		this.pending ??= this.maintain().finally(() => { this.pending = undefined; });
		return this.pending;
	}

	async alarm() {
		await this.refresh();
	}

	async fetch(request?: Request) {
		if (request?.method === "POST") {
			// A late failure on a retiring session must not evict its replacement.
			const id = await request.text();
			await this.store.transaction(async txn => {
				const current = await txn.get<Stored>("session");
				if (current?.id === id) await txn.delete("session");
			});
			return new Response(null, { status: 204 });
		}
		const session = await this.read() ?? await this.refresh();
		return Response.json(session, { headers: { "Cache-Control": "no-store" } });
	}
}
