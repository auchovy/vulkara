export * as Errors from "./errors.js"

/**
 * The request did not finish inside the configured timeout. Every engine translates its own timeout signal into this
 * one, so the tools can report a single, accurate message instead of a driver-specific string.
 */
export class Timeout extends Error {}

/** The caller aborted the request. */
export class Cancelled extends Error {}
