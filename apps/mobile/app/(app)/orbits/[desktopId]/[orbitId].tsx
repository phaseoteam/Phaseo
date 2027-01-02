import { useLocalSearchParams } from "expo-router";
import { OrbitScreen } from "@/features/orbits/OrbitScreen";

export default function OrbitRoute() {
  const { desktopId, orbitId } = useLocalSearchParams<{ desktopId: string; orbitId: string }>();
  return <OrbitScreen key={`${desktopId}:${orbitId}`} desktopId={desktopId} orbitId={orbitId} />;
}
