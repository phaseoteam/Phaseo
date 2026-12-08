import { useTheme } from "@/components/theme/ThemeProvider";

export type BaseThemeMode = "light" | "dark" | "system";
export type ThemeChoice = BaseThemeMode;

const BASE_MODES: BaseThemeMode[] = ["light", "dark", "system"];

/** The theme pickers' options and selection: light, dark and system. */
export function useThemeChoice() {
	const { theme, setTheme } = useTheme();
	const current: ThemeChoice = theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
	return { current, modes: BASE_MODES, choose: setTheme as (choice: ThemeChoice) => void };
}
