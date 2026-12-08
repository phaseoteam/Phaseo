import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { resolveLogo } from "@/lib/logos";
import { markdownToPlainText } from "@/lib/models/modelDescription";
import { absoluteUrl } from "@/lib/seo";
import {
	buildDiscordModelComponentEmbed,
	DiscordComponentEmbed,
	discordAccentColor,
	serializeDiscordComponentEmbed,
} from "./DiscordComponentEmbed";

describe("Discord component embed", () => {
	const options = {
		modelId: "z-ai/glm-5.3-flashx",
		modelName: "GLM 5.3 FlashX",
		organisationName: "Z.ai",
		modelPath: "/models/z-ai/glm-5.3-flashx",
		organisationId: "z-ai",
		description:
			"A fast native multimodal model with a long context window.</script>",
		contextLength: 1_000_000,
		organisationColour: "#12abef",
		organisationLogoUrl: "https://cdn.example.com/z-ai.png",
	};

	it("serializes a model preview with branded actions", () => {
		const payload = JSON.parse(serializeDiscordComponentEmbed(options)) as {
			component: {
				type: number;
				accent_color: number;
				components: Array<{
					type: number;
					content?: string;
					components?: Array<{
						type: number;
						style?: number;
						url?: string;
						content?: string;
					}>;
					accessory?: { type: number; media?: { url?: string } };
				}>;
			};
		};

		expect(payload.component.type).toBe(17);
		expect(payload.component.accent_color).toBe(0x12abef);
		expect(payload.component.components).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 9 }),
				expect.objectContaining({ type: 14 }),
				expect.objectContaining({ type: 1 }),
			]),
		);

		const sections = payload.component.components.filter(
			(component) => component.type === 9,
		);
		expect(sections).toHaveLength(1);
		expect(sections[0]?.components?.[0]?.content).toContain(
			"# [GLM 5.3 FlashX](",
		);
		expect(sections[0]?.accessory?.type).toBe(11);
		expect(sections[0]?.accessory?.media?.url).toContain(
			"/logos/discord/zai.png",
		);
		const poweredByLine = payload.component.components.find(
			(component) =>
				component.type === 10 &&
				component.content?.includes("Powered by [Phaseo]"),
		);
		expect(poweredByLine).toEqual(
			expect.objectContaining({
				type: 10,
				content: expect.stringContaining("Powered by [Phaseo]"),
			}),
		);
		expect(serializeDiscordComponentEmbed(options)).not.toContain(
			"png_logo_discord.png",
		);

		const actionRow = payload.component.components.find(
			(component) => component.type === 1,
		);
		expect(actionRow?.components).toHaveLength(4);
		expect(actionRow?.components).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 2, style: 5, label: "Open" }),
				expect.objectContaining({ type: 2, style: 5, label: "Chat" }),
				expect.objectContaining({ type: 2, style: 5, label: "Compare" }),
				expect.objectContaining({ type: 2, style: 5, label: "API" }),
			]),
		);
		expect(
			actionRow?.components?.every((button) => button.url?.startsWith("http")),
		).toBe(true);
		expect(serializeDiscordComponentEmbed(options)).not.toContain("</script>");
		expect(serializeDiscordComponentEmbed(options)).toContain("GLM 5.3 FlashX");
	});

	it("keeps plain text while escaping angle brackets in the JSON script payload", () => {
		const serialized = serializeDiscordComponentEmbed({
			...options,
			description:
				"Valid comparison: 1 < 2 > 0. Literal &lt;script&gt;. </script><script>alert(1)</script>",
		});
		const payload = JSON.parse(serialized);
		const text = payload.component.components[0]?.components?.[0]?.content;

		expect(serialized).not.toContain("<");
		expect(serialized).toContain("\\u003c");
		expect(text).toContain(String.raw`1 \< 2 \> 0`);
		expect(text).toContain(String.raw`\<script\>`);
	});

	it("keeps Markdown in model names from creating an unintended link", () => {
		const unsafeModelNames = [
			"safe](https://attacker.example) [x",
			"safe&#93;(https://attacker.example) [x",
			"safe\\](https://attacker.example) [x",
		];

		for (const modelName of unsafeModelNames) {
			const payload = JSON.parse(
				serializeDiscordComponentEmbed({ ...options, modelName }),
			) as {
				component: {
					components: Array<{
						type: number;
						components?: Array<{ type: number; content?: string }>;
					}>;
				};
			};
			const modelTitle = payload.component.components
				.find((component) => component.type === 9)
				?.components?.find((component) => component.type === 10)?.content;

			expect(modelTitle).toContain("\\](");
			expect(modelTitle).toContain("\\[x");
			expect(modelTitle).toMatch(/^# safe/);
			expect(modelTitle).not.toContain("[safe](https://attacker.example)");
			const actionRow = buildDiscordModelComponentEmbed({ ...options, modelName })
				.component.components.find((component) => component.type === 1);
			const openButton = actionRow && "components" in actionRow
				? actionRow.components?.[0]
				: undefined;
			expect(openButton).toMatchObject({
				label: "Open",
				url: absoluteUrl(options.modelPath),
			});
		}
	});

	it.each([true, false])("escapes nested links in all text fields (lab logo: %s)", (withLogo) => {
		const payload = JSON.parse(serializeDiscordComponentEmbed({
			...options,
			organisationId: withLogo ? options.organisationId : null,
			organisationLogoUrl: null,
			modelName: "safe\\&#93;(https://attacker.example) &#91;x",
			organisationName: "[safe[x](https://inner.example)](https://attacker.example)",
			// Match the route's first normalization before the component normalizes again.
			description: markdownToPlainText(
				"[safe[x[y](https://inner.example)](https://middle.example)](https://attacker.example)",
			),
		}));
		const first = payload.component.components[0];
		const text = withLogo ? first.components[0].content : first.content;

		expect(text.split("\n")).toEqual([
			String.raw`# safe\\\](https\://attacker.example) \[x`,
			String.raw`safe\[x\](https\://attacker.example) · 1M context`,
			String.raw`safex\[y\](https\://attacker.example)`,
		]);
	});

	it("preserves literal punctuation and escapes a truncated description after slicing", () => {
		const payload = JSON.parse(serializeDiscordComponentEmbed({
			...options,
			modelName: String.raw`Model [preview] (fast) C:\models`,
			organisationName: "Lab | research",
			description: "a".repeat(358) + "[" + "b".repeat(10),
		}));
		const lines = payload.component.components[0].components[0].content.split("\n");

		expect(lines[0]).toBe(
			String.raw`# Model \[preview\] (fast) C\:\\models`,
		);
		expect(lines[1]).toBe(String.raw`Lab \| research · 1M context`);
		expect(lines[2]).toBe("a".repeat(358) + String.raw`\[` + "…");
	});

	it.each([true, false])("keeps decoded autolinks as text (lab logo: %s)", (withLogo) => {
		const payload = JSON.parse(serializeDiscordComponentEmbed({
			...options,
			organisationId: withLogo ? options.organisationId : null,
			organisationLogoUrl: null,
			organisationName: "&lt;https://attacker.example&gt;",
			description: markdownToPlainText("&lt;https://attacker.example&gt; https://attacker.example"),
		}));
		const first = payload.component.components[0];
		const text = withLogo ? first.components[0].content : first.content;
		expect(text.split("\n").slice(1)).toEqual([
			String.raw`\<https\://attacker.example\> · 1M context`,
			String.raw`\<https\://attacker.example\> https\://attacker.example`,
		]);
	});

	it("falls back to the Phaseo accent when a lab colour is unavailable", () => {
		expect(discordAccentColor(null)).toBe(0x2563eb);
		expect(
			buildDiscordModelComponentEmbed({
				...options,
				organisationColour: "not-a-colour",
			}).component.accent_color,
		).toBe(0x2563eb);
	});

	it("uses the Discord-safe known lab logo when an external logo is unavailable", () => {
		const payload = buildDiscordModelComponentEmbed({
			...options,
			organisationLogoUrl: null,
		});
		const sections = payload.component.components.filter(
			(component) => component.type === 9,
		);

		expect(sections).toHaveLength(1);
		expect(sections[0]).toEqual(
			expect.objectContaining({
				accessory: expect.objectContaining({
					media: expect.objectContaining({
						url: expect.stringContaining("/logos/discord/zai.png"),
					}),
				}),
			}),
		);
		expect(payload.component.components).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: 10,
					content: expect.stringContaining("Powered by [Phaseo]"),
				}),
			]),
		);
	});

	it("does not show a Phaseo logo when no lab logo is available", () => {
		const payload = buildDiscordModelComponentEmbed({
			...options,
			organisationId: null,
			organisationLogoUrl: null,
		});
		const sections = payload.component.components.filter(
			(component) => component.type === 9,
		);

		expect(sections).toHaveLength(0);
		expect(JSON.stringify(payload)).not.toContain("png_logo_light.png");
	});

	it("keeps an uploaded PNG when there is no bundled lab logo", () => {
		const payload = buildDiscordModelComponentEmbed({
			...options,
			organisationId: null,
			organisationLogoUrl: "https://cdn.example.com/custom-lab.png",
		});
		const labSection = payload.component.components.find(
			(component) => component.type === 9,
		);

		expect(labSection).toEqual(
			expect.objectContaining({
				accessory: expect.objectContaining({
					media: expect.objectContaining({
						url: "https://cdn.example.com/custom-lab.png",
					}),
				}),
			}),
		);
	});

	it("ships PNGs for every catalog lab with a known logo", () => {
		const discordLogoPath = path.resolve(
			__dirname,
			"../../../public/logos/discord",
		);
		// Snapshot of catalogue organisation ids (the database is the source of truth).
		// fastino is left out: it has a bundled logo but no Discord PNG yet.
		const organisationIds = [
			"ai21", "aion-labs", "aisingapore", "alibaba", "allenai", "amazon", "anthropic",
			"arcee-ai", "baai", "baichuan", "baidu", "black-forest-labs", "bytedance",
			"bytedance-seed", "cogito", "cognitivecomputations", "cohere", "crofai", "cursor",
			"databricks", "deepseek", "dots-studio", "early-access", "eleven-labs",
			"essential-ai", "fish-audio", "google", "gpt-5.6-luna", "gryphe",
			"hexgrad", "ibm", "inception", "inclusionai", "inference-net", "inflection",
			"jetbrains", "kblab", "kling", "kwaipilot", "lg", "lightricks", "liquid-ai",
			"mancer", "medaibase", "meituan", "meta", "microsoft", "mindai", "minimax",
			"mistral", "moonshotai", "morph", "naver-hyperclova", "nex-agi", "nous",
			"nousresearch", "nvidia", "openai", "opencompass", "orcarouter", "ornith",
			"perplexity", "phala", "poolside", "prime-intellect", "qwen", "recursive", "reka", "relace",
			"runway", "sakana", "sapiens-ai", "sentence-transformers", "snowflake",
			"sourceful", "spacex-ai", "speakleash", "stability-ai", "stealth", "stepfun",
			"subquadratic", "suno", "tencent", "thedrummer", "thinking-machines", "undi95", "upstage",
			"venice", "vercel", "voyage", "windsurf", "writer", "xiaomi", "z-ai", "zyphra",
		];
		const knownLogos = organisationIds
			.map((organisationId) => resolveLogo(organisationId, { variant: "dark" }))
			.filter((logo) => logo.id && logo.src);
		const missingPngs = knownLogos
			.map((logo) => `${logo.id}.png`)
			.filter((fileName) => !existsSync(path.join(discordLogoPath, fileName)));

		expect(knownLogos.length).toBeGreaterThan(0);
		expect(missingPngs).toEqual([]);
	});

	it.each(["preview", "production", "development", undefined])("never publishes deployment credentials (%s)", (environment) => {
		const previousEnvironment = {
			PHASEO_ENV: process.env.PHASEO_ENV,
			PUBLIC_DEPLOY_URL: process.env.PUBLIC_DEPLOY_URL,
			VERCEL_AUTOMATION_BYPASS_SECRET:
				process.env.VERCEL_AUTOMATION_BYPASS_SECRET,
		};
		if (environment === undefined) {
			delete process.env.PHASEO_ENV;
		} else {
			process.env.PHASEO_ENV = environment;
		}
		process.env.PUBLIC_DEPLOY_URL = "phaseo-web-preview.workers.dev";
		const secret = "preview-test-secret/+?&=sensitive";
		process.env.VERCEL_AUTOMATION_BYPASS_SECRET = secret;

		try {
			const logoCases = [
				{ organisationId: "z-ai", organisationLogoUrl: null, expected: "https://phaseo.app/logos/discord/zai.png" },
				{ organisationId: null, organisationLogoUrl: "/logos/custom.png", expected: "https://phaseo.app/logos/custom.png" },
				{ organisationId: null, organisationLogoUrl: "logos/custom.png", expected: "https://phaseo.app/logos/custom.png" },
				{ organisationId: null, organisationLogoUrl: "https://cdn.example.com/custom.png", expected: "https://cdn.example.com/custom.png" },
				{ organisationId: null, organisationLogoUrl: "//other.example/logo.png", expected: null },
				{ organisationId: null, organisationLogoUrl: String.raw`/\other.example/logo.png`, expected: null },
				{ organisationId: null, organisationLogoUrl: "//[invalid", expected: null },
				{ organisationId: null, organisationLogoUrl: null, expected: null },
			];
			for (const { expected, ...logoOptions } of logoCases) {
				const embedOptions = { ...options, ...logoOptions };
				const serialized = serializeDiscordComponentEmbed(embedOptions);
				const script = DiscordComponentEmbed(embedOptions);
				for (const output of [
					JSON.stringify(buildDiscordModelComponentEmbed(embedOptions)),
					serialized,
					script.props.dangerouslySetInnerHTML.__html,
				]) {
					expect(output).not.toContain(secret);
					expect(output).not.toContain(encodeURIComponent(secret));
					expect(output).not.toContain("x-vercel-protection-bypass");
					expect(output).not.toContain("phaseo-web-preview.workers.dev");
				}
				const payload = JSON.parse(serialized);
				const labSection = payload.component.components.find(
					(component: { type: number }) => component.type === 9,
				);
				expect(labSection?.accessory.media.url ?? null).toBe(expected);
			}
		} finally {
			for (const [name, value] of Object.entries(previousEnvironment)) {
				if (value === undefined) {
					delete process.env[name];
				} else {
					process.env[name] = value;
				}
			}
		}
	});
});
