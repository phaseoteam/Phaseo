import {
	createContext,
	useContext,
	type ReactNode,
} from "react";

type ChatFeatureFlags = {
	realtimeEnabled: boolean;
	videoEnabled: boolean;
	/** The mcp_connections gate: Connections in the composer. */
	connectionsEnabled?: boolean;
};

const ChatFeatureFlagsContext = createContext<ChatFeatureFlags>({
	realtimeEnabled: false,
	videoEnabled: false,
	connectionsEnabled: false,
});

export function ChatFeatureFlagsProvider({
	children,
	realtimeEnabled,
	videoEnabled,
	connectionsEnabled = false,
}: ChatFeatureFlags & { children: ReactNode }) {
	return (
		<ChatFeatureFlagsContext.Provider value={{ realtimeEnabled, videoEnabled, connectionsEnabled }}>
			{children}
		</ChatFeatureFlagsContext.Provider>
	);
}

export function useChatFeatureFlags(): ChatFeatureFlags {
	return useContext(ChatFeatureFlagsContext);
}
