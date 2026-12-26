/** Arguments for stripe_apply_refund_once. Only an identified claim can be released. */
export type StripeRefundArgs = {
    p_workspace_id: string;
    p_payment_intent_id: string;
} & (
    | { p_refund_id: string; p_claim_ref_id: string | null; p_refund_net_nanos: number | null; p_status: string }
    | { p_refund_id: null; p_claim_ref_id: string; p_refund_net_nanos: null; p_status: "failed" | "canceled" }
);
