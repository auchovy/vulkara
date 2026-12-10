import { describe, expect, test } from "bun:test"
import * as RedisClient from "../src/redis.js"

describe("redis read-only gate", () => {
  test("admits the read commands the skill recommends", () => {
    for (const [command, args] of [
      ["GET", ["orders:42"]],
      ["hgetall", ["orders:42"]],
      ["LRANGE", ["queue", "0", "-1"]],
      ["ZRANGE", ["rank", "0", "-1", "WITHSCORES"]],
      ["SMEMBERS", ["tags"]],
      ["XRANGE", ["stream", "-", "+"]],
      ["FT.SEARCH", ["idx", "@title:hello"]],
      ["SCAN", ["0", "MATCH", "orders:*"]],
      ["INFO", []],
      ["PING", []],
    ] as const)
      expect(RedisClient.check(command, args)).toBe(command.toLowerCase())
  })

  test("admits only the read subcommands", () => {
    expect(RedisClient.check("object", ["encoding", "k"])).toBe("object")
    expect(RedisClient.check("memory", ["usage", "k"])).toBe("memory")
    expect(RedisClient.check("xinfo", ["groups", "s"])).toBe("xinfo")
    expect(RedisClient.check("json", ["get", "k", "$"])).toBe("json")

    expect(() => RedisClient.check("object", ["help"])).toThrow(RedisClient.Rejected)
    expect(() => RedisClient.check("memory", ["purge"])).toThrow(RedisClient.Rejected)
    expect(() => RedisClient.check("xinfo", ["help"])).toThrow(RedisClient.Rejected)
    expect(() => RedisClient.check("json", ["set", "k", "$", "{}"])).toThrow(RedisClient.Rejected)
    expect(() => RedisClient.check("json", ["del", "k"])).toThrow(RedisClient.Rejected)
  })

  test("rejects writes, scripting and server internals", () => {
    for (const command of [
      "set",
      "del",
      "unlink",
      "expire",
      "expireat",
      "persist",
      "incr",
      "decrby",
      "hset",
      "lpush",
      "rpush",
      "lpop",
      "sadd",
      "zadd",
      "rename",
      "move",
      "flushdb",
      "flushall",
      "getset",
      "getdel",
      "getex",
      "setrange",
      "setnx",
      "bitop",
      "pfadd",
      "geoadd",
      "eval",
      "evalsha",
      "script",
      "function",
      "config",
      "client",
      "debug",
      "acl",
      "shutdown",
      "keys",
      "sort",
      "copy",
      "restore",
      "migrate",
      "publish",
      "xadd",
      "xdel",
      "subscribe",
    ])
      expect(() => RedisClient.check(command, [])).toThrow(RedisClient.Rejected)
  })

  test("rejects an empty command", () => {
    expect(() => RedisClient.check("  ", [])).toThrow(RedisClient.Rejected)
  })
})
