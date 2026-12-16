import { request, result } from "@githubnext/projections-sdk/extractor";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { extractSchema } from "./schema.mjs";

const ROOT = "supabase/schemas/";
const files = request
	.files()
	.filter((f) => f.startsWith(ROOT) && /\/tables\/[^/]+\.sql$/.test(f))
	.sort();

result(extractSchema(files, file => readFileSync(join(request.root, file), "utf8")));
