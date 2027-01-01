import { act, useEffect } from "react";
import { createRoot, type Root } from "test-renderer";
import { AuthProvider, supabase, useAuth } from "./AuthProvider";

jest.mock("@/lib/config", () => ({ SUPABASE_URL: "https://example.invalid", SUPABASE_PUBLISHABLE_KEY: "test" }));
jest.mock("@/lib/storage", () => ({}));
jest.mock("@/lib/api/http", () => ({ setAccessTokenSource: jest.fn() }));
jest.mock("expo-web-browser", () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      startAutoRefresh: jest.fn(),
      mfa: {
        getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" } }),
        listFactors: jest.fn().mockResolvedValue({ data: { totp: [{ id: "factor", status: "verified" }] } }),
      },
    },
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const auth = supabase!.auth;
let root: Root;
let state: ReturnType<typeof useAuth>;
function Probe() {
  const value = useAuth();
  useEffect(() => { state = value; }, [value]);
  return null;
}

beforeEach(async () => {
  jest.clearAllMocks();
  root = createRoot();
  await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
});
afterEach(() => act(() => root.unmount()));

it("waits for the initial session without a separate session read", async () => {
  expect(auth.getSession).not.toHaveBeenCalled();
  expect(state.ready).toBe(false);
  const emit = jest.mocked(auth.onAuthStateChange).mock.calls[0]![0];
  await act(async () => { await emit("INITIAL_SESSION", null); });
  expect(state).toMatchObject({ ready: true, session: null, mfaPending: false });
  expect(auth.mfa.getAuthenticatorAssuranceLevel).not.toHaveBeenCalled();
});

it("checks a restored session once and keeps it private until MFA succeeds", async () => {
  const emit = jest.mocked(auth.onAuthStateChange).mock.calls[0]![0];
  const session = { user: { id: "user" } } as NonNullable<typeof state.session>;
  await act(async () => { await emit("INITIAL_SESSION", session); });
  expect(auth.mfa.getAuthenticatorAssuranceLevel).toHaveBeenCalledTimes(1);
  expect(state).toMatchObject({ ready: true, session: null, mfaPending: true });
  jest.mocked(auth.mfa.getAuthenticatorAssuranceLevel).mockResolvedValueOnce({
    data: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: [] }, error: null,
  });
  await act(async () => { await emit("MFA_CHALLENGE_VERIFIED", session); });
  expect(state).toMatchObject({ session, mfaPending: false });
  await act(async () => { await emit("SIGNED_OUT", null); });
  expect(state.session).toBeNull();
});
