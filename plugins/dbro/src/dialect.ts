/** The eight backends the plugin fronts, and the per-engine defaults each one needs. */
export const SQL = ["dm", "mysql", "pg", "oracle"] as const
export const HTTP = ["elasticsearch", "rabbitmq", "activemq"] as const
export const VALUES = [...SQL, "redis", ...HTTP] as const

export type Sql = (typeof SQL)[number]
export type Http = (typeof HTTP)[number]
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

/** Only defaults the engine itself ships with; everything else waits for the configuration. */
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

export function parse(value: string): Dialect | undefined {
  const key = value.toLowerCase().replace(/:$/, "")
  if ((VALUES as readonly string[]).includes(key)) return key as Dialect
  return ALIASES[key]
}

export function is(value: string): value is Dialect {
  return parse(value) !== undefined
}

/** TLS applies to Redis (`rediss`) and the three HTTP engines (HTTPS); SQL drivers stay on plain connections. */
export function supportsTls(dialect: Dialect) {
  return dialect === "redis" || (HTTP as readonly string[]).includes(dialect)
}
