declare module "lang-map" {
  /**
   * The package's default export is callable and also carries the two lookup
   * helpers as static methods. `export =` cannot be combined with other exports
   * in an ambient module under the Vite/rolldown scanner, so the shape is
   * declared as a default-exported value instead.
   */
  interface LangMap {
    /** Calling `map()` gives you the raw lookup tables. */
    (): {
      /** All extensions keyed by language name */
      extensions: Record<string, string[]>
      /** All languages keyed by file-extension */
      languages: Record<string, string[]>
    }
    /** Static method: get extensions for a given language */
    extensions(language: string): string[]
    /** Static method: get languages for a given extension */
    languages(extension: string): string[]
  }

  const map: LangMap
  export default map
}
