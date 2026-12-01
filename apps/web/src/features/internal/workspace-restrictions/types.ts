/** A row of public.admin_list_workspace_restrictions. */
export type WorkspaceRestrictionRow = {
	workspace_id: string;
	workspace_name: string | null;
	owner_user_id: string | null;
	owner_email: string | null;
	created_at: string | null;
	restricted_at: string | null;
	last_action: "restricted" | "unrestricted" | null;
	last_source: "admin" | "automatic" | null;
	last_reason: string | null;
	last_actor_id: string | null;
	last_changed_at: string | null;
};

/** A row of public.signup_domain_blocklist. */
export type BlocklistDomain = {
	domain: string;
	enabled: boolean;
	note: string | null;
	created_at: string;
	created_by: string | null;
	updated_at: string;
	updated_by: string | null;
};
