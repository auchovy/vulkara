import { defineConfig } from "drizzle-kit"

export default defineConfig({
  dialect: "sqlite",
  schema: [
    "./src/**/*.sql.ts",
    // PMT ISSUE [261228]: 知识库表定义迁入 @vulkara/knowledge；按原目录字母顺序分段扫描以保持生成 schema 顺序稳定。
    "./src/[a-j]*/**/sql.ts",
    // PMT ISSUE [261228]: 在 kv 等后续表之前扫描迁出的知识库表定义。
    "../knowledge/src/sql.ts",
    // PMT ISSUE [261228]: 继续扫描 kernel 剩余的 sql.ts 表定义。
    "./src/[k-z]*/**/sql.ts",
  ],
  out: "./migration",
  dbCredentials: {
    url: "/home/thdxr/.local/share/vulkara/vulkara.db",
  },
})
