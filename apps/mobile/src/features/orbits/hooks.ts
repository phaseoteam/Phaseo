import { useCallback, useEffect, useState } from "react";
import type { ClientEvent, DesktopClient } from "@/features/desktops/client";
import { useClientEvents, useConnection } from "@/features/desktops/connections";
import type { PhoneOrbit, PhoneOrbitAction, PhoneOrbitDetail, PhoneRequest } from "@/features/desktops/protocol";
import { ORBIT_SETUP_PROTOCOL, ORBITS_PROTOCOL } from "./orbitModel";

type OrbitActionFields = { requestId?: string; answer?: string; until?: string; text?: string; memoryId?: string; watchId?: string };
type OrbitChange = Omit<Extract<PhoneRequest, { type: "update_orbit" }>, "id" | "type" | "orbitId">;

export type DesktopOrbits =
  | { state: "loading" }
  /** The computer's Phaseo is from before Orbits reached the phone. */
  | { state: "unsupported" }
  | { state: "error"; message: string }
  | { state: "ready"; orbits: PhoneOrbit[] };

/**
 * A computer's Orbits, kept current by orbits_changed and read again after each reconnect, as its projects are. An
 * action answers with the Orbit after it, which takes its place at once.
 */
export function useDesktopOrbits(client: DesktopClient | null) {
  const connection = useConnection(client);
  const protocol = connection.status === "connected" ? connection.protocol : 0;
  const [value, setValue] = useState<DesktopOrbits>({ state: "loading" });
  const load = useCallback(() => {
    if (!client || protocol < ORBITS_PROTOCOL) return;
    client.request("list_orbits", {}).then(
      (result) => setValue({ state: "ready", orbits: result.orbits }),
      (error: unknown) => setValue({ state: "error", message: error instanceof Error ? error.message : "Couldn't read this computer's Orbits." }),
    );
  }, [client, protocol]);
  useEffect(load, [load]);
  useClientEvents(client, useCallback((event: ClientEvent) => {
    if (event.type === "orbits_changed") setValue({ state: "ready", orbits: event.orbits });
  }, []));
  const act = useCallback(async (orbitId: string, action: PhoneOrbitAction, fields: OrbitActionFields = {}) => {
    if (!client) throw new Error("This computer isn't paired any more.");
    const { orbit } = await client.request("orbit_action", { orbitId, action, ...fields });
    // Archived, it leaves the list as it does on the computer.
    setValue((current) => (current.state === "ready" ? { state: "ready", orbits: action === "archive" ? current.orbits.filter((item) => item.id !== orbit.id) : current.orbits.map((item) => (item.id === orbit.id ? orbit : item)) } : current));
    return orbit;
  }, [client]);
  // An older computer is known as soon as it says hello; it never lists Orbits.
  const shown: DesktopOrbits = protocol && protocol < ORBITS_PROTOCOL ? { state: "unsupported" } : value;
  return { ...shown, act, reload: load, setup: protocol >= ORBIT_SETUP_PROTOCOL } as DesktopOrbits & { act: typeof act; reload: typeof load; setup: boolean };
}

/**
 * One Orbit in full (protocol 11): its instructions, model, memory, watches and webhook address, read again whenever the
 * computer says its Orbits changed. `change` and `act` answer with the Orbit after them. Null on an older computer.
 */
export function useOrbitDetail(client: DesktopClient | null, orbitId: string) {
  const connection = useConnection(client);
  const protocol = connection.status === "connected" ? connection.protocol : 0;
  const [orbit, setOrbit] = useState<PhoneOrbitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!client || protocol < ORBIT_SETUP_PROTOCOL) return;
    client.request("read_orbit", { orbitId }).then((result) => { setOrbit(result.orbit); setError(null); }, (problem: unknown) => setError(problem instanceof Error ? problem.message : "Couldn't read this Orbit."));
  }, [client, protocol, orbitId]);
  useEffect(load, [load]);
  useClientEvents(client, useCallback((event: ClientEvent) => { if (event.type === "orbits_changed") load(); }, [load]));
  const change = useCallback(async (fields: OrbitChange) => {
    if (!client) throw new Error("This computer isn't paired any more.");
    const result = await client.request("update_orbit", { orbitId, ...fields });
    setOrbit(result.orbit);
    return result.orbit;
  }, [client, orbitId]);
  return { orbit: protocol >= ORBIT_SETUP_PROTOCOL ? orbit : null, error, reload: load, change };
}

/** Makes an Orbit on the computer (protocol 11): its model is picked as a new Code thread's is. */
export async function createOrbit(client: DesktopClient, fields: Omit<Extract<PhoneRequest, { type: "create_orbit" }>, "id" | "type">): Promise<PhoneOrbit> {
  return (await client.request("create_orbit", fields)).orbit;
}
