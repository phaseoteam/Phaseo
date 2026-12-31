import { useEffect, useRef, useState } from "react";

/** Keep plain code in SSR and start highlighting once the example is near view. */
export function useCodeExampleReady<T extends HTMLElement>() {
	const sectionRef = useRef<T>(null);
	const [started, setStarted] = useState(false);

	useEffect(() => {
		const section = sectionRef.current;
		if (!section || typeof IntersectionObserver === "undefined") {
			setStarted(true);
			return;
		}
		const observer = new IntersectionObserver(([entry]) => {
			if (!entry.isIntersecting) return;
			observer.disconnect();
			setStarted(true);
		}, { rootMargin: "900px 0px" });
		observer.observe(section);
		return () => observer.disconnect();
	}, []);

	return [sectionRef, started] as const;
}
