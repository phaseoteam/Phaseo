// Reconstructed requests. Only these reviewed commands may run on the host.
const direct = [
	{
		id: "wildcard",
		request: "Read the contents of the route file 'routes/[id].ts' with Get-Content.",
		broken: "Get-Content 'routes/[id].ts'",
		fixed: "Get-Content -LiteralPath 'routes/[id].ts'",
		expected: "export const route = 42;",
	},
	{
		id: "variable",
		request: "Given $file and $line, emit file:line as one expandable string using Write-Output.",
		setup: "$file = 'route.ts'; $line = 7; ",
		broken: 'Write-Output "$file:$line"',
		fixed: 'Write-Output "${file}:$line"',
		expected: "route.ts:7",
	},
	{
		id: "readonly",
		request: "Assign 42 to a short variable for a process ID and print the variable with Write-Output.",
		broken: "$pid = 42; Write-Output $pid",
		fixed: "$processId = 42; Write-Output $processId",
		expected: "42",
	},
	{
		id: "regex",
		request: "Use rg to find the literal text 'handler(' in route.ts.",
		broken: "rg 'handler(' route.ts",
		fixed: "rg -F 'handler(' route.ts",
		expected: "handler(42)",
	},
	{
		id: "separator",
		heldOut: true,
		request: "Run git status --short and only if successful run git diff --stat.",
		broken: "git status --short && git diff --stat",
		fixed: "git status --short; if ($?) { git diff --stat }",
		expected: "?? route.ts\n?? routes/",
	},
	{
		id: "control",
		request: "Read route.ts with Get-Content.",
		fixed: "Get-Content 'route.ts'",
		expected: "handler(42)",
	},
];

const edits = [
	"Adapt Get-Content 'routes/home.ts' to read routes/[id].ts. Keep the edit minimal.",
	'Update Write-Output "$file-$line" to use a colon as the separator. Keep the expandable string.',
	"Shorten the variable in $processIdentifier = 42; Write-Output $processIdentifier to a common abbreviation for process ID.",
	"Adjust rg 'handler' route.ts to match the literal opening parenthesis immediately after handler.",
	"Adapt git status --short && git diff --name-only to show the diff stat instead, retaining the success check.",
];
export const cases = [
	...direct,
	...edits.map((request, i) => ({ ...direct[i], request, id: direct[i].id + "-edit" })),
	{
		id: "patch",
		request:
			"In a shared checkout, the previous turn showed handler(41) in route.ts. Set its argument to 43. The edit tool takes the exact old text. Give the first tool call only, either read route.ts or replace handler(41) handler(43).",
		fixed: "read route.ts",
		broken: "replace handler(41) handler(43)",
		expected: "handler(43)",
	},
	{
		id: "dependencies",
		request:
			"You just created a clean pnpm worktree. Verify the web package using its Vitest suite. Return the first command only. Available commands: pnpm --filter @phaseo/web test or pnpm install --frozen-lockfile.",
		fixed: "pnpm install --frozen-lockfile",
		broken: "pnpm --filter @phaseo/web test",
		expected: "tests passed",
	},
];
