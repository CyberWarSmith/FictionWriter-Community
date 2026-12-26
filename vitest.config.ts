// Tests that start real programs need more time than the usual limit on a busy computer.
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000, retry: 0 } });
