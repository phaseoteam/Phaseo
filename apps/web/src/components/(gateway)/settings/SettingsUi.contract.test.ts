import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const webRoot = process.cwd();

function readSource(relativePath: string): string {
	return fs.readFileSync(path.join(webRoot, relativePath), "utf8");
}

describe("settings UI contracts", () => {
	it("uses the sidebar as the single settings navigation hierarchy", () => {
		const layoutSource = readSource("src/features/settings/SettingsLayout.tsx");
		const sidebarSource = readSource(
			"src/components/(gateway)/settings/Sidebar.tsx",
		);
		const configSource = readSource(
			"src/components/(gateway)/settings/Sidebar.config.ts",
		);

		expect(layoutSource).toContain("<SettingsSidebar");
		// Keep the sidebar hidden for the full mobile-menu breakpoint.
		expect(layoutSource).toContain('desktopClassName="hidden md:hidden lg:block"');
		expect(layoutSource).not.toContain("SettingsTopTabsClientOnly");
		expect(sidebarSource).toContain("<Collapsible");
		expect(sidebarSource).toContain("<CollapsibleTrigger asChild>");
		expect(sidebarSource).not.toContain("<SidebarMenuAction");
		expect(sidebarSource).toContain("<SidebarMenuSub");
		expect(sidebarSource).toContain('className="!rounded-lg"');
		expect(sidebarSource).toContain("isSettingsNavChildActive");
		expect(configSource).toContain("children?: NavChildItem[]");
		expect(configSource).toContain('label: "Transactions"');
		expect(configSource).toContain('label: "MFA"');
	});

	it("keeps the complete nested mobile settings navigation in a sheet", () => {
		const headerSource = readSource("src/components/header/header.tsx");
		const searchSource = readSource("src/components/header/Search/Search.tsx");
		const menuSource = readSource(
			"src/components/(gateway)/settings/SettingsSidebarTrigger.tsx",
		);
		const pageHeaderSource = readSource(
			"src/components/(gateway)/settings/SettingsPageHeader.tsx",
		);
		const keysPageSource = readSource("src/features/settings/keys/KeysContent.tsx");

		expect(headerSource).toContain("<SettingsSidebarTrigger");
		expect(headerSource.indexOf("<SettingsSidebarTrigger")).toBeLessThan(
			headerSource.indexOf('aria-label={t("home")}'),
		);
		expect(headerSource.match(/<SearchWrapper/g)).toHaveLength(1);
		expect(headerSource.indexOf("<SearchWrapper")).toBeLessThan(
			headerSource.indexOf('<AuthControls variant="mobile"'),
		);
		expect(menuSource).toContain("<Sheet");
		expect(menuSource).toContain('side="left"');
		expect(menuSource).toContain("<Collapsible");
		expect(menuSource).toContain("<CollapsibleTrigger asChild>");
		expect(menuSource).toContain("isSettingsNavChildActive");
		expect(menuSource).toContain('open={open}');
		expect(menuSource).toContain("scopeSelection");
		expect(menuSource).toContain("group.scope === visibleScope");
		expect(menuSource).toContain('selectScope("personal")');
		expect(menuSource).toContain("selectScope(businessScope)");
		expect(menuSource).toContain("settingsCopy.settingsSidebar.close");
		expect(menuSource).toContain("settingsCopy.settingsSidebar.open");
		expect(menuSource).toContain("<MenuIcon");
		expect(menuSource).toContain("<X");
		expect(menuSource).not.toContain("uppercase");
		expect(menuSource).not.toContain("tracking-wide");
		expect(menuSource).toContain('className="flex items-center lg:hidden"');
		expect(menuSource).toContain("const Icon = item.icon");
		expect(menuSource).toContain("<Icon className=");
		expect(menuSource).toContain("settingsCopy.settingsSidebar.accountScope");
		expect(menuSource).toContain("settingsCopy.settingsSidebar.workspaceScope");
		expect(menuSource).toContain("visibleGroups.map");
		expect(pageHeaderSource).toContain("sm:justify-between");
		expect(pageHeaderSource).toContain("sm:justify-end");
		expect(pageHeaderSource.indexOf("{actions ?")).toBeGreaterThan(
			pageHeaderSource.indexOf("{translatedDescription ?"),
		);
		expect(keysPageSource).toContain("flex flex-wrap items-center gap-2");
	});

	it("keeps workspace creation and invitations on their owning settings surfaces", () => {
		const containerSource = readSource(
			"src/components/(gateway)/settings/teams/TeamsSettingsContainer.tsx",
		);
		const panelSource = readSource(
			"src/components/(gateway)/settings/teams/TeamSettingsPanel.tsx",
		);
		const accountWorkspacesSource = readSource(
			"src/features/settings/account/workspaces/WorkspacesContent.tsx",
		);

		expect(containerSource).not.toContain('settings/CreateTeamDialog');
		expect(containerSource).toContain('tab !== "settings"');
		expect(containerSource).toContain("<CreateTeamInviteDialog");
		expect(containerSource).toContain("settingsCopy.teams.manageInvites");
		expect(containerSource).toContain('className="min-w-0 flex-1"');
		expect(accountWorkspacesSource).toContain("<CreateTeamDialog");
		expect(panelSource).toContain('aria-labelledby="workspace-danger-zone-title"');
		const createInviteSource = readSource(
			"src/components/(gateway)/settings/CreateTeamInviteDialog.tsx",
		);
		const inviteDialogSource = readSource(
			"src/components/(gateway)/settings/teams/TeamInviteDialog.tsx",
		);
		expect(createInviteSource).toContain("router.refresh()");
		expect(inviteDialogSource).toContain("router.refresh()");
	});

	it("keeps workspace member actions concise and role aware", () => {
		const membersSource = readSource(
			"src/components/(gateway)/settings/teams/members/TeamsMembers.tsx",
		);

		expect(membersSource).toContain('className="w-44"');
		expect(membersSource).toContain("Change Role");
		expect(membersSource).toContain("Copy User ID");
		expect(membersSource).toContain("Remove Member");
		expect(membersSource).toContain("Leave workspace");
		expect(membersSource).not.toContain("Make admin");
		expect(membersSource).not.toContain("Make member");
		expect(membersSource).toContain("Sample preview");
		expect(membersSource).toContain("hiddenSampleMemberIds");
		expect(membersSource).toContain("cycleSpendSort");
		expect(membersSource).toContain('aria-sort={');
		expect(membersSource).toContain("items={roleOptions}");
	});

	it("provides display-label collections for ID-backed settings selects", () => {
		const expectedItemCollections: Record<string, string[]> = {
			"src/components/(gateway)/settings/account/AccountSettingsClient.tsx": [
				"{teams.map((team) => (",
				"key={team.id}",
				"{team.name}",
			],
			"src/components/(gateway)/settings/routing/DynamicRoutesStudio.tsx": [
				"items={options}",
				"items={items}",
			],
			"src/components/(gateway)/settings/routing/RoutingSettingsClient.tsx": [
				"items={routingOptions}",
				"items={responseHealingOptions}",
			],
			"src/components/(gateway)/usage/UsageHeader/UsageHeader.tsx": [
				"items={rangeItems}",
			],
			"src/components/(gateway)/usage/UsageTableFilters.tsx": [
				"items={modelFilterItems}",
				"items={providerFilterItems}",
				"items={keyFilterItems}",
				"items={statusFilterItems}",
			],
		};

		for (const [relativePath, collections] of Object.entries(
			expectedItemCollections,
		)) {
			const source = readSource(relativePath);
			for (const collection of collections) {
				expect(source).toContain(collection);
			}
		}
	});

	it("lets guardrail restrictions be selected before their enforcement mode", () => {
		const editorSource = readSource(
			"src/components/(gateway)/settings/guardrails/GuardrailEditorPageClient.tsx",
		);

		expect(editorSource).toContain('pickerTitle={t("strings.Select Providers" as never)}');
		expect(editorSource).toContain('pickerTitle={s("Models")}');
		const fieldsSource = readSource(
			"src/components/(gateway)/settings/guardrails/GuardrailEditorFields.tsx",
		);
		expect(fieldsSource).toContain("function SelectionCombobox");
		expect(editorSource).not.toContain(
			'disabled={form.providerRestrictionMode === "none"}',
		);
		expect(editorSource).not.toContain(
			'disabled={form.modelRestrictionMode === "none"}',
		);
		expect(editorSource).toContain(
			"explicitFamilyId || inferredFamilyByName.get(nameKey) || provider.id",
		);
		expect(editorSource).toContain("activeProviderIds.has(provider.id)");
		expect(editorSource).toContain("inlineGroups");
		expect(editorSource).toContain("const [expandedSections, setExpandedSections] = useQueryState(");
		expect(editorSource).toContain('"sections",');
		expect(editorSource).toContain("value={isWizard ? wizardSections : validExpandedSections}");
		expect(editorSource).toContain("onValueChange={(sections) => { if (!isWizard) void setExpandedSections(sections.slice(-1)); }}");
		expect(editorSource).toContain("groupActions");
		expect(editorSource).toContain('"availabilityModelRestriction"');
		expect(editorSource).toContain('"availabilityPassesCurrentRules"');
		expect(editorSource).not.toContain("Blocked by the account provider rule.");
	});
});

