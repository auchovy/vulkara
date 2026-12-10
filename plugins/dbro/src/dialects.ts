export * as Dialects from "./dialects.js"

/**
 * Every engine shares one idea: a read-only statement is admitted, anything that could change state is refused. They do
 * not share a statement language, so the dialects are grouped by how a statement is expressed — SQL, a Redis command,
 * or an HTTP request — and the tools follow those groups.
 */
export const SQL = ["dm", "mysql", "pg", "oracle"] as const
export const HTTP = ["elasticsearch", "rabbitmq", "activemq"] as const
export const VALUES = [...SQL, "redis", ...HTTP] as const

export type SqlDialect = (typeof SQL)[number]
export type HttpDialect = (typeof HTTP)[number]
export type Dialect = (typeof VALUES)[number]

export const LABEL: Record<Dialect, string> = {
  dm: "达梦 8",
  mysql: "MySQL",
  pg: "PostgreSQL",
  oracle: "Oracle",
  redis: "Redis",
  elasticsearch: "Elasticsearch",
  rabbitmq: "RabbitMQ",
  activemq: "ActiveMQ",
}

export const DEFAULT_PORT: Record<Dialect, number> = {
  dm: 5236,
  mysql: 3306,
  pg: 5432,
  oracle: 1521,
  redis: 6379,
  elasticsearch: 9200,
  rabbitmq: 15672,
  activemq: 8161,
}

export const DEFAULT_USER: Record<Dialect, string> = {
  dm: "SYSDBA",
  mysql: "root",
  pg: "postgres",
  oracle: "system",
  redis: "",
  elasticsearch: "",
  rabbitmq: "guest",
  activemq: "admin",
}

/** Only defaults that the engine itself ships with; everything else waits for the configuration. */
export const DEFAULT_PASSWORD: Record<Dialect, string | undefined> = {
  dm: "SYSDBA",
  mysql: undefined,
  pg: undefined,
  oracle: undefined,
  redis: undefined,
  elasticsearch: undefined,
  rabbitmq: "guest",
  activemq: "admin",
}

/** The password environment variable each driver reads, matching the documented lookup order. */
export const PASSWORD_ENV: Record<Dialect, string> = {
  dm: "DM8_PASSWORD",
  mysql: "MYSQL_PASSWORD",
  pg: "PGPASSWORD",
  oracle: "ORACLE_PASSWORD",
  redis: "REDIS_PASSWORD",
  elasticsearch: "ELASTICSEARCH_PASSWORD",
  rabbitmq: "RABBITMQ_PASSWORD",
  activemq: "ACTIVEMQ_PASSWORD",
}

const ALIASES: Record<string, Dialect> = {
  dameng: "dm",
  postgres: "pg",
  postgresql: "pg",
  ora: "oracle",
  oracledb: "oracle",
  rediss: "redis",
  es: "elasticsearch",
  elastic: "elasticsearch",
  rabbit: "rabbitmq",
  amqp: "rabbitmq",
}

/** Resolves a source protocol, accepting the common aliases. */
export function parse(value: string): Dialect | undefined {
  const key = value.toLowerCase().replace(/:$/, "")
  if ((VALUES as readonly string[]).includes(key)) return key as Dialect
  return ALIASES[key]
}

export function is(value: string): value is Dialect {
  return parse(value) !== undefined
}

export function isSql(dialect: Dialect): dialect is SqlDialect {
  return (SQL as readonly string[]).includes(dialect)
}

export function isHttp(dialect: Dialect): dialect is HttpDialect {
  return (HTTP as readonly string[]).includes(dialect)
}

/** A single-quoted SQL string literal. Callers only ever compare names, never splice identifiers. */
export function literal(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

export function tables(dialect: SqlDialect, database?: string) {
  switch (dialect) {
    case "dm":
      return database
        ? `SELECT owner, table_name FROM all_tables WHERE owner = upper(${literal(database)}) ORDER BY table_name`
        : "SELECT table_name FROM user_tables ORDER BY table_name"
    case "oracle":
      return database
        ? `SELECT owner, table_name FROM all_tables WHERE owner = upper(${literal(database)}) ORDER BY table_name`
        : "SELECT table_name FROM user_tables ORDER BY table_name"
    case "mysql":
      return `SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = ${database ? literal(database) : "DATABASE()"} ORDER BY table_name`
    case "pg":
      return `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema = ${database ? literal(database) : "current_schema()"} AND table_type IN ('BASE TABLE', 'VIEW') ORDER BY table_name`
  }
}

export function columns(dialect: SqlDialect, table: string, database?: string) {
  switch (dialect) {
    case "dm":
      return database
        ? `SELECT column_name, data_type, data_length, nullable FROM all_tab_columns WHERE owner = upper(${literal(database)}) AND table_name = upper(${literal(table)}) ORDER BY column_id`
        : `SELECT column_name, data_type, data_length, nullable FROM user_tab_columns WHERE table_name = upper(${literal(table)}) ORDER BY column_id`
    case "oracle":
      return database
        ? `SELECT column_name, data_type, data_length, nullable FROM all_tab_columns WHERE owner = upper(${literal(database)}) AND table_name = upper(${literal(table)}) ORDER BY column_id`
        : `SELECT column_name, data_type, data_length, nullable FROM user_tab_columns WHERE table_name = upper(${literal(table)}) ORDER BY column_id`
    case "mysql":
      return `SELECT column_name, column_type, is_nullable, column_default, column_key FROM information_schema.columns WHERE table_schema = ${database ? literal(database) : "DATABASE()"} AND table_name = ${literal(table)} ORDER BY ordinal_position`
    case "pg":
      return `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ${database ? literal(database) : "current_schema()"} AND table_name = ${literal(table)} ORDER BY ordinal_position`
  }
}
