import { Stack } from "expo-router";
import { useLayout } from "@/hooks/useLayout";

// The Orbits tab: a computer's Orbits, then one Orbit over it.
export default function OrbitsLayout() {
  const { split } = useLayout();
  return <Stack screenOptions={{ headerShown: false, animation: split ? "fade" : "default" }} />;
}
