import { icons, Orbit, type LucideIcon } from "lucide-react-native";
import { Text, View } from "react-native";
import type { PhoneOrbitPicture } from "@/features/desktops/protocol";
import { iconComponentName } from "./orbitModel";

const lucide = icons as unknown as Record<string, LucideIcon | undefined>;

/**
 * An Orbit's picture as the desktop draws it: a Lucide icon or one emoji on a tint of its colour, in a rounded square.
 * An icon this app's Lucide doesn't have yet falls back to the Orbit icon.
 */
export function OrbitPicture({ picture, size = 36 }: { picture: PhoneOrbitPicture; size?: number }) {
  const IconOf = picture.kind === "icon" ? lucide[iconComponentName(picture.icon)] ?? Orbit : null;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.22), backgroundColor: `${picture.color}29`, alignItems: "center", justifyContent: "center" }}
    >
      {IconOf ? <IconOf size={Math.round(size * 0.58)} color={picture.color} strokeWidth={2.2} /> : <Text style={{ fontSize: Math.round(size * 0.56), lineHeight: Math.round(size * 0.72) }}>{picture.kind === "emoji" ? picture.emoji : ""}</Text>}
    </View>
  );
}
