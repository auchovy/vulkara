import type { DatabaseMigration } from "./migration.js"
import m00 from "./migration/20261215090000_rename_session.js"

export const migrations = [m00] satisfies DatabaseMigration.Migration[]
