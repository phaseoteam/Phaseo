import { request, result } from "@githubnext/projections-sdk/extractor";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractGateway } from "./registry.mjs";

result(extractGateway(file => readFileSync(join(request.root, file), "utf8")));
