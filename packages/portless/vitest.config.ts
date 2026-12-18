import { defineConfig } from "vitest/config";
import { skillCatalogDefines } from "./skill-catalog.js";

export default defineConfig({ define: skillCatalogDefines() });
