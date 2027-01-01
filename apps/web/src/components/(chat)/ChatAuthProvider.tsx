import { createContext, useContext, type ReactNode } from "react";
import type { InternalAuthHeaderData } from "@/lib/fetchers/internal/authTypes";
import { ChatStorageBoundary, type ChatStorageFallbackState } from "./ChatStorageBoundary";

const ChatAuthContext = createContext<InternalAuthHeaderData | null>(null);

export function ChatAuthProvider({
	children,
	initialAuth,
	fallback,
}: {
	children: ReactNode;
	initialAuth: InternalAuthHeaderData;
	fallback?: ReactNode | ((state: ChatStorageFallbackState) => ReactNode);
}) {
	return (
		<ChatAuthContext.Provider value={initialAuth}>
			<ChatStorageBoundary fallback={fallback}>{children}</ChatStorageBoundary>
		</ChatAuthContext.Provider>
	);
}

export function useInitialChatAuth() {
	return useContext(ChatAuthContext);
}

export function useCanSimulateProvider() {
	const auth = useInitialChatAuth();
	return auth?.isLoggedIn === true && auth.userRole === "admin";
}
