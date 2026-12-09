import { isServiceUnavailableError } from "@vulkara/client/promise"
import { retry } from "@vulkara/util/retry"

// A cold Location lists its catalogs once its plugins activate, which can take longer than the server's 5 s wait.
// Syncs that can run before activation finishes must retry, or one 503 leaves the catalog empty for the session.
export const syncWhileBooting = <A>(load: () => Promise<A>) =>
  retry(load, { attempts: 12, delay: 1000, maxDelay: 5000, retryIf: isServiceUnavailableError })
