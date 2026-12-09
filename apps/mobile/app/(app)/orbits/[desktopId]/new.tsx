import { useLocalSearchParams } from "expo-router";
import { NewOrbitScreen } from "@/features/orbits/NewOrbitScreen";

export default function NewOrbitRoute() {
  const { desktopId } = useLocalSearchParams<{ desktopId: string }>();
  return <NewOrbitScreen key={desktopId} desktopId={desktopId} />;
}
