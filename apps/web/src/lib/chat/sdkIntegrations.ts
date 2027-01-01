import type { SdkLanguage, SdkSample } from "./sdkExport";

export type Integration = {
  id: SdkSample;
  group: "HTTP" | "SDK" | "Agent SDK";
  title: string;
  packageName: string;
  language: SdkLanguage | "bash";
  isAgent?: boolean;
};

const clientLanguages: Array<[SdkLanguage, string, string]> = [
  ["typescript", "TypeScript", "@phaseo/sdk"], ["python", "Python", "phaseo"],
  ["go", "Go", "sdk-go/v3"], ["csharp", "C#", "Phaseo.Sdk"],
  ["java", "Java", "app.phaseo:phaseo-sdk"], ["php", "PHP", "phaseo/sdk"],
  ["ruby", "Ruby", "phaseo_sdk"], ["cpp", "C++", "phaseo-cpp"], ["rust", "Rust", "phaseo"],
];
const agentLanguages = clientLanguages.filter(([language]) => language !== "cpp");
const agentPackages: Partial<Record<SdkLanguage, string>> = {
  typescript: "@phaseo/agent-sdk", python: "phaseo-agent-sdk", go: "agent-sdk-go",
  csharp: "Phaseo.AgentSdk", java: "app.phaseo:phaseo-agent-sdk", php: "phaseo/agent-sdk",
  ruby: "phaseo_agent_sdk", rust: "phaseo-agent",
};
export const integrations: Integration[] = [
  { id: "curl", group: "HTTP", title: "cURL", packageName: "Raw HTTP", language: "bash" },
  ...clientLanguages.map(([language, title, packageName]) => ({ id: `sdk-${language}` as SdkSample, group: "SDK" as const, title, packageName, language })),
  ...agentLanguages.map(([language, title]) => ({ id: `agent-${language}` as SdkSample, group: "Agent SDK" as const, title, packageName: agentPackages[language]!, language, isAgent: true })),
];
