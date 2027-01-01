import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ModelEditButton from "./ModelEditButton";

const viewer = vi.hoisted(() => ({ isAdmin: false }));
vi.mock("@tanstack/react-query", () => ({ useSuspenseQuery: () => ({ data: viewer }) }));
vi.mock("@/components/(data)/catalogueViewer.functions", () => ({ catalogueInternalAuthStatusQuery: vi.fn() }));
vi.mock("@/i18n/react", () => ({ useTranslations: () => () => "Edit" }));
vi.mock("@/components/link", () => ({ default: "a" }));
vi.mock("@/components/(data)/CatalogIssueButton", () => ({ CatalogIssueButton: () => "Report" }));

it.each([true, false])("only offers the exact model to admins when editable=%s", editable => {
	const view = () => renderToStaticMarkup(<ModelEditButton modelId="lab/model+variant:fast" editable={editable} />);
	viewer.isAdmin = false;
	expect(view()).toEqual(editable ? "Report" : "");
	viewer.isAdmin = true;
	const markup = view();
	expect(markup).toContain("/settings/provider/hub?demo=fake&amp;model=lab%2Fmodel%2Bvariant%3Afast");
	expect(markup.includes("/internal/data/models/edit/")).toBe(editable);
});
