import { defineConfig } from "vitest/config";

// Node, not jsdom: the components here are presentational and render the same on a Next server
// as in Electron, so tests assert on renderToStaticMarkup output (the same approach CouchRig's
// component tests use).
export default defineConfig({
  test: { environment: "node" },
});
