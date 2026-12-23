import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { ChatAuthProvider } from "../ChatAuthProvider";
import { useChatModelCatalog } from "./use-chat-model-catalog";
import { buildChatProviderOptions } from "./provider-options";

vi.mock("../ChatStorageBoundary", () => ({ ChatStorageBoundary: ({ children }: { children: React.ReactNode }) => children }));

const model = (id: string, available = true): GatewaySupportedModel => ({
	modelId: id, selectorModelId: id, internalModelId: id, providerId: "lab", capabilities: ["text.generate"],
	effectiveFrom: null, effectiveTo: null, providerName: "Lab", providerFamilyId: null, providerOfferLabel: null,
	providerOfferScope: null, providerPromptTrainingPolicy: null, modelName: id, modelStatus: "active",
	organisationId: "lab", organisationName: "Lab", previousModelId: null, releaseDate: null, announcementDate: null, isAvailable: available,
});
const models = [model("lab/atlas"), model("lab/prism"), model("lab/off", false)];

function catalog(userRole: string, isLoggedIn = true) {
	let value!: ReturnType<typeof useChatModelCatalog>;
	function Probe() {
		value = useChatModelCatalog({ models });
		return null;
	}
	renderToStaticMarkup(<ChatAuthProvider initialAuth={{ isLoggedIn, teams: [], userRole }}><Probe /></ChatAuthProvider>);
	return value;
}

it("offers Fake Provider to admins on every available model without adding routes or changing Auto", () => {
	const admin = catalog("admin");
	expect(admin.providerNameById.get("fake-provider")).toBe("Fake Provider");
	for (const id of ["lab/atlas", "lab/prism"]) {
		expect(admin.getSupportedProviderIdsForModel(id)).toEqual(["lab", "fake-provider"]);
		expect(admin.resolveRequestModelIdForProvider(id, "auto")).toBe(id);
		expect(admin.resolveRequestModelIdForProvider(id, "fake-provider")).toBe(id);
	}
	expect(admin.getSupportedProviderIdsForModel("lab/off")).toEqual([]);
	expect(admin.getSupportedProviderIdsForModel("unknown")).toEqual([]);
	expect(models.every(row => row.providerId === "lab")).toBe(true);
});

it("hides simulation from owners and signed-out users without silently dropping saved locks", () => {
	for (const viewer of [catalog("owner"), catalog("admin", false)]) {
		expect(viewer.providerNameById.has("fake-provider")).toBe(false);
		expect(viewer.getSupportedProviderIdsForModel("lab/atlas")).toEqual(["lab"]);
		expect(viewer.isProviderSupportedForModel("lab/atlas", "fake-provider")).toBe(true);
	}
	expect(buildChatProviderOptions([{ ...models[0], providerId: "fake-provider" }])).toEqual([]);
});
