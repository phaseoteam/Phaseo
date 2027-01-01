import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";

function write<T>(key: string, value: T) {
	try {
		if (value === undefined) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, JSON.stringify(value));
	} catch { /* Keep the current session usable when browser storage is unavailable. */ }
}

export function usePersistedState<T>(key: string, initialValue: T) {
	const [value, setValue] = useState<T>(() => {
		try {
			const persisted = window.localStorage.getItem(key);
			return persisted ? (JSON.parse(persisted) as T) : initialValue;
		} catch {
			return initialValue;
		}
	});
	const latest = useRef(value);
	latest.current = value;

	// Persist immediately: a component that updates state and then unmounts in the
	// same tick (clearing a draft before navigating away) never renders the update.
	const setPersisted = useCallback((next: SetStateAction<T>) => {
		const resolved = typeof next === "function" ? (next as (value: T) => T)(latest.current) : next;
		latest.current = resolved;
		write(key, resolved);
		setValue(resolved);
	}, [key]);

	// Another window (a popped-out thread) changed it: follow, so neither window writes back a stale copy.
	useEffect(() => {
		const changed = (event: StorageEvent) => {
			if (event.key !== key || event.storageArea !== window.localStorage) return;
			let next = initialValue;
			try { if (event.newValue) next = JSON.parse(event.newValue) as T; } catch { return; }
			latest.current = next;
			setValue(next);
		};
		window.addEventListener("storage", changed);
		return () => window.removeEventListener("storage", changed);
		// The initial value only matters when the key is removed; reading it from the first render is enough.
	}, [key]);

	return [value, setPersisted] as const;
}

/** State that starts from, but never writes, its stored value: a popped-out thread's window keeps its own place. */
export function useWindowState<T>(key: string, initialValue: T) {
	const [value, setValue] = useState<T>(() => {
		try { const persisted = window.localStorage.getItem(key); return persisted ? (JSON.parse(persisted) as T) : initialValue; } catch { return initialValue; }
	});
	return [value, setValue as (next: SetStateAction<T>) => void] as const;
}
