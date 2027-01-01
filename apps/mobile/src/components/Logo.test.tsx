import { phaseoMarkPath } from "@phaseo/app-kit/logos";
import { act } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { PhaseoMark } from "./Logo";

let mockTone = "#0a0a0a";
jest.mock("@/components/ui", () => ({
  Text: () => null,
  useToneColor: () => mockTone,
}));
jest.mock("expo-image", () => ({ Image: () => null }));
jest.mock("@/lib/logos", () => ({ logoResolverStore: { get: () => null, use: () => null } }));
jest.mock("@/providers/AppearanceProvider", () => ({ useAppearance: () => ({ resolved: "light" }) }));
jest.mock("react-native-svg", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { __esModule: true, default: View, Path: View };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  mockTone = "#0a0a0a";
  root = createRoot();
});
afterEach(() => act(() => root.unmount()));

const paths = () => root.container.queryAll((node: TestInstance) => typeof node.props.d === "string" && "fill" in node.props);

test("draws the shared Phaseo mark in the current foreground and follows theme changes", async () => {
  await act(() => root.render(<PhaseoMark size={28} />));
  expect(paths()).toHaveLength(1);
  expect(paths()[0]!.props.d).toBe(phaseoMarkPath);
  expect(paths()[0]!.props.fill).toBe("#0a0a0a");

  mockTone = "#fafafa";
  await act(() => root.render(<PhaseoMark size={28} />));
  expect(paths()[0]!.props.fill).toBe("#fafafa");
});
