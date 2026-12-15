import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next";

export default defineConfig([
  ...next,
  globalIgnores([
    "src-tauri/**",
    "node_modules/**",
    ".next/**",
    "out/**",
    ".retranca-local/**",
  ]),
]);
