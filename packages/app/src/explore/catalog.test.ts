import { expect, test } from "bun:test"
import { updateOf, type CatalogPlugin } from "./catalog"

const entry = (...versions: string[]): CatalogPlugin => ({
  id: "acme.notes",
  name: "Notes",
  category: undefined,
  author: "",
  description: "",
  package: "acme.notes",
  repository: "",
  versions: versions.map((version) => ({ version, file: `acme.notes-${version}.vix` })),
})

test("only a newer catalog release turns an installed plugin into an update", () => {
  // The installed version sits later in the newest-first list, so a newer release is out.
  expect(updateOf(entry("0.2.0", "0.1.0"), "0.1.0")).toBeDefined()
  // Already newest: the card must not offer the version it runs.
  expect(updateOf(entry("0.2.0", "0.1.0"), "0.2.0")).toBeUndefined()
  // A build the catalog never published says nothing about an update either way.
  expect(updateOf(entry("0.2.0", "0.1.0"), "0.3.0")).toBeUndefined()
  expect(updateOf(entry("0.2.0"), undefined)).toBeUndefined()
  expect(updateOf(undefined, "0.1.0")).toBeUndefined()
})
