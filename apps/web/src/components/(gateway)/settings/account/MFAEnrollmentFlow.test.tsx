/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MFAEnrollmentFlow } from "./MFAEnrollmentFlow";

const { enroll, redirect } = vi.hoisted(() => ({ enroll: vi.fn(), redirect: vi.fn() }));
vi.mock("@/features/settings/account/actions", () => ({ enrollMFAAction: enroll }));
vi.mock("@/features/sign-in/actions", () => ({ handleOAuthRedirect: redirect }));
vi.mock("@/i18n/react", () => ({
	useLocale: () => "en-GB",
	useTranslations: () => (key: string, values?: { provider?: string }) => values?.provider ?? key,
}));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/components/image", () => ({ default: () => null }));

let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	root = createRoot(document.createElement("div"));
});
afterEach(() => {
	act(() => root.unmount());
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function renderDialog(hasPassword: boolean) {
	act(() => root.render(<MFAEnrollmentFlow open hasPassword={hasPassword} onOpenChange={vi.fn()} />));
	return Array.from(document.querySelectorAll("button")).find(button => button.textContent === "strings.Continue")!;
}

it("requires password entry for a password account", () => {
	const button = renderDialog(true);
	expect(document.querySelector('input[type="password"]')).toBeTruthy();
	expect(button.disabled).toBe(true);
});

it("offers only Google when a passwordless account needs a fresh Google sign-in", async () => {
	enroll.mockResolvedValue({ reauthProvider: "google" });
	redirect.mockReturnValue(new Promise(() => {}));
	const button = renderDialog(false);
	expect(document.querySelector('input[type="password"]')).toBeNull();
	await act(async () => button.click());
	expect(enroll).toHaveBeenCalledWith({ data: undefined });
	const providers = document.querySelectorAll<HTMLButtonElement>('button[type="submit"]');
	expect(providers).toHaveLength(1);
	expect(providers[0].textContent).toContain("Google");
	await act(async () => providers[0].click());
	const form = redirect.mock.calls[0][0].data as FormData;
	expect(form.get("provider")).toBe("google");
	expect(form.get("returnUrl")).toBe("/settings/account/mfa");
});
