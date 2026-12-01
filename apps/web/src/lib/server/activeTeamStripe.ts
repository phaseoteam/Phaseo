import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { getWorkspaceIdFromCookie } from "@/utils/workspaceCookie";
import { requireWorkspaceMembership } from "@/utils/serverActionAuth";
import { getStripe } from "@/lib/stripe";

type ActiveTeamStripeCustomer = {
    workspaceId: string;
    customerId: string;
    userId: string;
    userEmail: string | null;
    userDisplayName: string | null;
};

type RequireActiveTeamStripeCustomerOptions = {
    createIfMissing?: boolean;
    repairInvalidCustomer?: boolean;
    roles?: Array<"owner" | "admin" | "member">;
    workspaceId?: string;
    /** Refuse (Error "workspace_restricted") before any Stripe call when the workspace is restricted. */
    refuseRestricted?: boolean;
};

export type ActiveWorkspaceBillingAdmin = {
    workspaceId: string;
    userId: string;
    userEmail: string | null;
    userDisplayName: string | null;
};

export type ActiveTeamStripeSummary = {
    customer: { id: string; email: string | null };
    defaultPaymentMethodId: string | null;
    paymentMethods: Array<{
        id: string;
        brand: string | null;
        last4: string | null;
        expMonth: number | null;
        expYear: number | null;
        funding: string | null;
        created: number | null;
    }>;
};

function deriveCustomerName(user: { email?: string | null; user_metadata?: Record<string, unknown> }): string | undefined {
    const meta = user.user_metadata ?? {};
    const fromMeta =
        (typeof meta.full_name === "string" && meta.full_name.trim()) ||
        (typeof meta.name === "string" && meta.name.trim()) ||
        null;
    if (fromMeta) return fromMeta;
    const emailLocal = user.email?.split("@")[0]?.trim();
    return emailLocal || undefined;
}

function isMissingStripeCustomerError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;

    const candidate = error as {
        code?: string;
        param?: string;
        message?: string;
        raw?: { code?: string; param?: string; message?: string };
    };

    const code = String(candidate.code ?? candidate.raw?.code ?? "");
    const param = String(candidate.param ?? candidate.raw?.param ?? "");
    const message = String(candidate.message ?? candidate.raw?.message ?? "");

    return (
        code === "resource_missing" &&
        (param === "customer" || param === "id" || message.includes("No such customer"))
    );
}

async function upsertWorkspaceStripeCustomer(workspaceId: string, customerId: string) {
    const admin = createAdminClient();
    const { error: upsertError } = await admin
        .from("wallets")
        .upsert(
            { workspace_id: workspaceId, stripe_customer_id: customerId },
            { onConflict: "workspace_id", ignoreDuplicates: false }
        );

    if (upsertError) throw upsertError;
}

async function readWorkspaceStripeCustomer(workspaceId: string): Promise<string | null> {
	const admin = createAdminClient();
	const result = await admin
		.from("wallets")
		.select("stripe_customer_id")
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (result.error) throw result.error;
	return typeof result.data?.stripe_customer_id === "string"
		? result.data.stripe_customer_id.trim() || null
		: null;
}

function isStripeIdempotencyConflict(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const candidate = error as { code?: string; type?: string; raw?: { code?: string; type?: string } };
	return candidate.code === "idempotency_error" ||
		candidate.type === "StripeIdempotencyError" ||
		candidate.raw?.code === "idempotency_error" ||
		candidate.raw?.type === "StripeIdempotencyError";
}

async function findOrCreateStripeCustomer(args: {
    workspaceId: string;
}): Promise<string> {
    const stripe = getStripe();
    let customerId: string | null = null;

    try {
        const search = await stripe.customers.search({
            query: `metadata['workspace_id']:'${args.workspaceId}'`,
            limit: 1,
        });
        if (search.data.length > 0) {
            customerId = search.data[0].id;
        }
    } catch {
        // Ignore search failures and fallback to create path.
    }

    if (!customerId) {
		try {
			const created = await stripe.customers.create(
				{ metadata: { workspace_id: args.workspaceId } },
				{ idempotencyKey: `phaseo:workspace:${args.workspaceId}:customer:v1` },
			);
			customerId = created.id;
		} catch (error) {
			if (!isStripeIdempotencyConflict(error)) throw error;
			customerId = await readWorkspaceStripeCustomer(args.workspaceId);
			if (!customerId) {
				const search = await stripe.customers.search({
					query: `metadata['workspace_id']:'${args.workspaceId}'`,
					limit: 1,
				});
				customerId = search.data[0]?.id ?? null;
			}
			if (!customerId) throw error;
		}
    }

    return customerId;
}

async function resolveWorkspaceStripeCustomer(args: {
    workspaceId: string;
    userId: string;
    email?: string | null;
    name?: string;
    storedCustomerId?: string | null;
    createIfMissing?: boolean;
    repairInvalidCustomer?: boolean;
}): Promise<string | null> {
    const storedCustomerId = args.storedCustomerId?.trim() ?? "";
    const stripe = getStripe();

    if (storedCustomerId) {
        try {
            const customer = await stripe.customers.retrieve(storedCustomerId);
            if ("deleted" in customer && customer.deleted) {
                console.warn("[stripe-customer] Stored customer is deleted; repairing binding", {
                    workspaceId: args.workspaceId,
                    customerId: storedCustomerId,
                });
            } else {
                const boundWorkspaceId =
                    typeof customer.metadata?.workspace_id === "string"
                        ? customer.metadata.workspace_id.trim()
                        : "";

                if (!boundWorkspaceId || boundWorkspaceId === args.workspaceId) {
                    return storedCustomerId;
                }

                console.warn("[stripe-customer] Stored customer belongs to another workspace; repairing binding", {
                    workspaceId: args.workspaceId,
                    customerId: storedCustomerId,
                    boundWorkspaceId,
                });
            }
        } catch (error) {
            if (!isMissingStripeCustomerError(error)) {
                throw error;
            }

            console.warn("[stripe-customer] Stored customer missing in current Stripe account; repairing binding", {
                workspaceId: args.workspaceId,
                customerId: storedCustomerId,
            });
        }
    } else if (!args.createIfMissing) {
        return null;
    }

    if (args.repairInvalidCustomer === false) {
        return null;
    }

    const customerId = await findOrCreateStripeCustomer({
        workspaceId: args.workspaceId,
    });

    if (customerId !== storedCustomerId) {
        await upsertWorkspaceStripeCustomer(args.workspaceId, customerId);
    }

    return customerId;
}

export async function requireActiveWorkspaceBillingAdmin(
    roles: Array<"owner" | "admin" | "member"> = ["owner", "admin"],
    requestedWorkspaceId?: string,
): Promise<ActiveWorkspaceBillingAdmin> {
    const supabase = await createClient();
    const {
        data: { user },
        error: userErr,
    } = await supabase.auth.getUser();

    if (userErr || !user?.id) {
        throw new Error("unauthorized");
    }

    const workspaceId = requestedWorkspaceId?.trim() || await getWorkspaceIdFromCookie();
    if (!workspaceId) {
        throw new Error("missing_team");
    }

    try {
        await requireWorkspaceMembership(
            supabase,
            user.id,
            workspaceId,
            roles,
        );
    } catch (error) {
        if (
            error instanceof Error &&
            error.message.toLowerCase() === "unauthorized"
        ) {
            throw new Error("unauthorized");
        }
        throw error;
    }

    return {
        workspaceId,
        userId: user.id,
        userEmail: user.email ?? null,
        userDisplayName: deriveCustomerName(user) ?? null,
    };
}

export async function requireActiveTeamStripeCustomer(
    options: RequireActiveTeamStripeCustomerOptions = {}
): Promise<ActiveTeamStripeCustomer> {
    const admin = await requireActiveWorkspaceBillingAdmin(
        options.roles ?? ["owner", "admin"],
        options.workspaceId,
    );
    const supabase = await createClient();
    const { workspaceId, userId, userEmail, userDisplayName } = admin;

    if (options.refuseRestricted) {
        // Workspace restricted mode: no purchases, and no Stripe customer, while staff review it.
        const { data: workspace, error: workspaceErr } = await supabase
            .from("workspaces")
            .select("restricted_at")
            .eq("id", workspaceId)
            .maybeSingle();
        if (workspaceErr) throw workspaceErr;
        if (workspace?.restricted_at) throw new Error("workspace_restricted");
    }

    const { data: wallet, error: walletErr } = await supabase
        .from("wallets")
        .select("workspace_id, stripe_customer_id")
        .eq("workspace_id", workspaceId)
        .maybeSingle();

    if (walletErr) throw walletErr;
    const customerId = await resolveWorkspaceStripeCustomer({
        workspaceId,
        userId,
        email: userEmail ?? undefined,
        name: userDisplayName ?? undefined,
        storedCustomerId: wallet?.stripe_customer_id ?? null,
        createIfMissing: options.createIfMissing ?? false,
        repairInvalidCustomer: options.repairInvalidCustomer ?? true,
    });

    if (!customerId) {
        throw new Error("missing_stripe_customer");
    }

    return {
        workspaceId,
        customerId,
        userId,
        userEmail,
        userDisplayName,
    };
}

export async function getActiveTeamStripeSummary(): Promise<ActiveTeamStripeSummary> {
    let customerId: string;
    try {
        ({ customerId } = await requireActiveTeamStripeCustomer({
            createIfMissing: false,
            repairInvalidCustomer: false,
            roles: ["owner", "admin", "member"],
        }));
    } catch (error) {
        if (error instanceof Error && error.message === "missing_stripe_customer") {
            return {
                customer: { id: "", email: null },
                defaultPaymentMethodId: null,
                paymentMethods: [],
            };
        }
        throw error;
    }
    const stripe = getStripe();
    const [customerResponse, methods] = await Promise.all([
        stripe.customers.retrieve(customerId),
        stripe.paymentMethods.list({ customer: customerId, type: "card", limit: 100 }),
    ]);
    const customer = "deleted" in customerResponse && customerResponse.deleted
        ? null
        : customerResponse;
    const rawDefault = customer?.invoice_settings.default_payment_method ?? null;

    return {
        customer: { id: customerId, email: customer?.email ?? null },
        defaultPaymentMethodId:
            typeof rawDefault === "string" ? rawDefault : rawDefault?.id ?? null,
        paymentMethods: methods.data.map((method) => ({
            id: method.id,
            brand: method.card?.brand ?? null,
            last4: method.card?.last4 ?? null,
            expMonth: method.card?.exp_month ?? null,
            expYear: method.card?.exp_year ?? null,
            funding: method.card?.funding ?? null,
            created: method.created ?? null,
        })),
    };
}

export async function ensureWorkspaceStripeWallet(args?: {
    workspaceId?: string;
    userId?: string;
    email?: string | null;
    name?: string;
}) {
    if (args?.workspaceId && args?.userId) {
        const customerId = await resolveWorkspaceStripeCustomer({
            workspaceId: args.workspaceId,
            userId: args.userId,
            email: args.email ?? undefined,
            name: args.name,
            createIfMissing: true,
        });
        if (!customerId) {
            throw new Error("missing_stripe_customer");
        }

        return {
            workspaceId: args.workspaceId,
            customerId,
            userId: args.userId,
        };
    }

    return requireActiveTeamStripeCustomer({ createIfMissing: true });
}

export const requireActiveWorkspaceStripeCustomer = requireActiveTeamStripeCustomer;
