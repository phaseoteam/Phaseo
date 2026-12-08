import { useCallback, useEffect, useState } from "react";
import type { ClientEvent, DesktopClient } from "@/features/desktops/client";
import { useClientEvents, useConnection } from "@/features/desktops/connections";
import type { PhoneOrbit, PhoneOrbitAction } from "@/features/desktops/protocol";
import { ORBITS_PROTOCOL } from "./orbitModel";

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
  const act = useCallback(async (orbitId: string, action: PhoneOrbitAction, fields: { requestId?: string; answer?: string; until?: string } = {}) => {
    if (!client) throw new Error("This computer isn't paired any more.");
    const { orbit } = await client.request("orbit_action", { orbitId, action, ...fields });
    setValue((current) => (current.state === "ready" ? { state: "ready", orbits: current.orbits.map((item) => (item.id === orbit.id ? orbit : item)) } : current));
    return orbit;
  }, [client]);
  // An older computer is known as soon as it says hello; it never lists Orbits.
  const shown: DesktopOrbits = protocol && protocol < ORBITS_PROTOCOL ? { state: "unsupported" } : value;
  return { ...shown, act, reload: load } as DesktopOrbits & { act: typeof act; reload: typeof load };
}
