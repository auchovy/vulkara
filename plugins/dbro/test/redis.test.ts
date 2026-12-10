import { describe, expect, test } from "bun:test"
import { Rejected } from "../src/driver.js"
import { check, tokenize } from "../src/drivers/redis.js"

describe("redis statement", () => {
  test("splits a command line, honouring quotes and escapes", () => {
    expect(tokenize("HGETALL orders:42")).toEqual(["HGETALL", "orders:42"])
    expect(tokenize('FT.SEARCH idx "@title:hello world"')).toEqual(["FT.SEARCH", "idx", "@title:hello world"])
    expect(tokenize("GET 'a b'")).toEqual(["GET", "a b"])
    expect(tokenize('SET k "a\\"b"')).toEqual(["SET", "k", 'a"b'])
    expect(tokenize("  PING  ")).toEqual(["PING"])
    expect(tokenize("")).toEqual([])
  })
})

describe("redis read-only gate", () => {
  test("admits the read commands the skill recommends", () => {
    for (const [statement, command] of [
      ["GET orders:42", "get"],
      ["hgetall orders:42", "hgetall"],
      ["LRANGE queue 0 -1", "lrange"],
      ["ZRANGE rank 0 -1 WITHSCORES", "zrange"],
      ["SMEMBERS tags", "smembers"],
      ["XRANGE stream - +", "xrange"],
      ['FT.SEARCH idx "@title:hello"', "ft.search"],
      ["SCAN 0 MATCH orders:*", "scan"],
      ["INFO", "info"],
      ["PING", "ping"],
    ] as const)
      expect(check(statement).command).toBe(command)
  })

  test("admits only the read subcommands", () => {
    expect(check("OBJECT ENCODING k").command).toBe("object")
    expect(check("MEMORY USAGE k").command).toBe("memory")
    expect(check("XINFO GROUPS s").command).toBe("xinfo")
    expect(check("JSON.GET k $").command).toBe("json.get")

    for (const statement of ["OBJECT HELP", "MEMORY PURGE", "XINFO HELP", "JSON.SET k $ {}", "JSON.DEL k"])
      expect(() => check(statement)).toThrow(Rejected)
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
      expect(() => check(`${command} key`)).toThrow(Rejected)
  })

  test("rejects an empty statement", () => {
    expect(() => check("   ")).toThrow(Rejected)
  })
})
