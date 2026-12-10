import type { Dialect } from "./dialect.js"
import type { Driver } from "./driver.js"
import { activemq } from "./drivers/activemq.js"
import { dm } from "./drivers/dm.js"
import { elasticsearch } from "./drivers/elasticsearch.js"
import { mysql } from "./drivers/mysql.js"
import { oracle } from "./drivers/oracle.js"
import { pg } from "./drivers/pg.js"
import { rabbitmq } from "./drivers/rabbitmq.js"
import { redis } from "./drivers/redis.js"

/** One entry per dialect; the tools never branch on an engine, they look it up here. */
export const DRIVERS: Record<Dialect, Driver> = {
  dm,
  mysql,
  pg,
  oracle,
  redis,
  elasticsearch,
  rabbitmq,
  activemq,
}
