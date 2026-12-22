import type { IRChatRequest } from "@core/ir";
import { isClaude56 } from "@core/claudeModelCapabilities";

export function schemaPolicy(model: string, ir?: IRChatRequest) {
	const modern = isClaude56(model);
	return {
		json: modern && ir?.responseFormat?.type === "json_schema",
		strict: modern && !!ir?.tools?.some(tool => tool.strict || tool.raw?.strict),
	};
}

// Claude may produce several JSON attempts in a single turn. Only the final
// text block at end_turn is authoritative. Never expose an unconfirmed call.
export function acceptedBlocks(blocks: any[], reason: string, policy: ReturnType<typeof schemaPolicy>) {
	if (reason === "schema_enforcement_failed") return [];
	const lastText = [...blocks].reverse().find(block => block.type === "text");
	return blocks.filter(block => {
		if (block.type === "tool_use" && (policy.strict || policy.json)) return reason === "tool_use";
		if (block.type === "text" && policy.json) return reason === "end_turn" && block === lastText;
		return true;
	});
}

// Hold only schema-sensitive events. Thinking, usage and ordinary text streams
// still pass through immediately. Replay accepted deltas in their original order.
export function schemaEventGate(policy: ReturnType<typeof schemaPolicy>) {
	const pending: any[] = [];
	const blocks = new Map<number, any>();
	return (event: any): any[] => {
		if (!policy.json && !policy.strict) return [event];
		if (event.type === "content_block_start") blocks.set(event.index, event.content_block);
		if (event.type === "message_delta" && event.delta?.stop_reason) {
			const accepted = new Set(acceptedBlocks([...blocks.values()], event.delta.stop_reason, policy));
			const ready = pending.filter(frame => accepted.has(blocks.get(frame.index)));
			pending.length = 0;
			return [...ready, event];
		}
		if (event.type?.startsWith("content_block_") &&
			(pending.length || blocks.get(event.index)?.type === "tool_use" ||
				(policy.json && blocks.get(event.index)?.type === "text"))) {
			pending.push(event);
			return [];
		}
		return [event];
	};
}

// Convert OpenAPI nullable only in schema positions. Names inside properties,
// enum values and examples are user data, even when they are named "nullable".
export function normalizeClaudeSchema(schema: any): any {
	if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
	const { nullable, ...result } = schema;
	// Vendor annotations are not JSON Schema validation keywords. Only remove
	// them here, never from the map of property names or example values.
	for (const key of Object.keys(result)) {
		if (key.startsWith("x-")) delete result[key];
	}
	for (const key of ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]) {
		if (result[key] && typeof result[key] === "object") {
			result[key] = Object.fromEntries(Object.entries(result[key]).map(([name, value]) => [name, normalizeClaudeSchema(value)]));
		}
	}
	for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
		if (Array.isArray(result[key])) result[key] = result[key].map(normalizeClaudeSchema);
	}
	for (const key of ["items", "additionalProperties", "contains", "not", "if", "then", "else", "propertyNames"]) {
		if (Object.hasOwn(result, key)) result[key] = normalizeClaudeSchema(result[key]);
	}
	return nullable === true ? { anyOf: [result, { type: "null" }] } : result;
}
