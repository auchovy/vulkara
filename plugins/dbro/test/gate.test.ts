import { describe, expect, test } from "bun:test"
import * as Gate from "../src/gate.js"

describe("read-only gate", () => {
  test("admits one select-shaped statement and drops the trailing semicolon", () => {
    expect(Gate.check("select 1;", "pg")).toBe("select 1")
    expect(Gate.check("  EXPLAIN select * from orders  ", "mysql")).toBe("EXPLAIN select * from orders")
    expect(Gate.check("show tables", "mysql")).toBe("show tables")
    expect(Gate.check("desc orders", "dm")).toBe("desc orders")
  })

  test("rejects more than one statement", () => {
    expect(() => Gate.check("select 1; select 2", "pg")).toThrow(Gate.Rejected)
    expect(() => Gate.check("select 1; delete from t", "mysql")).toThrow(Gate.Rejected)
    expect(() => Gate.check("select 1;;", "pg")).not.toThrow()
  })

  test("rejects anything that does not start with an allowed keyword", () => {
    for (const sql of ["delete from t", "update t set a = 1", "insert into t values (1)", "with x as (select 1) select * from x", "call p()"])
      expect(() => Gate.check(sql, "pg")).toThrow(Gate.Rejected)
    expect(() => Gate.check("", "pg")).toThrow(Gate.Rejected)
    expect(() => Gate.check("/* only a comment */", "pg")).toThrow(Gate.Rejected)
  })

  test("rejects write-shaped forms inside a select", () => {
    for (const sql of [
      "select * into new_table from orders",
      "select * from orders for update",
      "select * from orders for share",
      "select * from orders lock in share mode",
      "select nextval('orders_id_seq')",
      "select setval('orders_id_seq', 1)",
      "select pg_terminate_backend(123)",
      "select dblink_exec('db', 'delete from t')",
      "select lo_import('/etc/passwd')",
    ])
      expect(() => Gate.check(sql, "pg")).toThrow(Gate.Rejected)
  })

  test("does not read keywords out of strings, identifiers or comments", () => {
    expect(Gate.check("select 'into' as word", "pg")).toBe("select 'into' as word")
    expect(Gate.check("select 'a;b' as value", "mysql")).toBe("select 'a;b' as value")
    expect(Gate.check('select "for update" from t', "pg")).toBe('select "for update" from t')
    expect(Gate.check("select 1 -- ; select 2", "pg")).toBe("select 1 -- ; select 2")
    expect(Gate.check("select 1 # ; select 2", "mysql")).toBe("select 1 # ; select 2")
    expect(Gate.check("select /* ; delete */ 1", "pg")).toBe("select /* ; delete */ 1")
  })

  test("handles escapes and PostgreSQL dollar quoting", () => {
    expect(Gate.check("select 'it''s' as value", "pg")).toBe("select 'it''s' as value")
    expect(Gate.check("select 'it\\'s' as value", "mysql")).toBe("select 'it\\'s' as value")
    expect(Gate.check("select $$a;b$$ as value", "pg")).toBe("select $$a;b$$ as value")
    expect(Gate.check("select $tag$a;b$tag$ as value", "pg")).toBe("select $tag$a;b$tag$ as value")
  })

  test("does not let a MySQL executable comment smuggle a second statement", () => {
    expect(() => Gate.check("select 1 /*!50000 ; delete from t */", "mysql")).toThrow(Gate.Rejected)
  })

  test("handles Oracle and 达梦 alternative quoting", () => {
    expect(Gate.check("select q'[it's]' from dual", "oracle")).toBe("select q'[it's]' from dual")
    expect(Gate.check("select q'{a;b}' from dual", "oracle")).toBe("select q'{a;b}' from dual")
    expect(Gate.check("select q'!a;b!' from dual", "dm")).toBe("select q'!a;b!' from dual")
    // The forbidden word is inside the literal, so it must not count.
    expect(Gate.check("select q'[into]' from dual", "oracle")).toBe("select q'[into]' from dual")
    // And a separator after the literal must still be seen as a separator.
    expect(() => Gate.check("select q'[it's]' from dual; delete from t", "oracle")).toThrow(Gate.Rejected)
  })
})
