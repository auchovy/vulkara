/**
 * Recall harness for the bundled bge model. Each case is one memorable fact plus a question that
 * asks for it in different words, so the answer is unique inside the whole pool. The pool mixes all
 * four categories: a tech question competes against 99 other tech entries and 200 unrelated ones.
 *
 * Start the server first (the desktop bundle's own binary works):
 *
 *   ./resources/embedding/darwin-x64/llama-server \
 *     -m resources/embedding/bge-large-zh-v1.5-q8_0.gguf --embedding --pooling cls --port 18099
 *   bun run spike/recall.ts http://127.0.0.1:18099
 *
 * Recall@k is the share of questions whose own entry lands in the top k. The threshold sweep at the
 * end is what re-calibrates VECTOR_FLOOR: it separates "the right entry was not found" from "the
 * wrong entry scored high enough to be injected".
 */
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { QUERY_PREFIX } from "../src/recipe.js"

const baseUrl = process.argv[2] ?? "http://127.0.0.1:18099"
const tag = process.argv[3]

type Category = "life" | "work" | "tech" | "ops"
type Case = { category: Category; text: string; query: string }

const CASES: Case[] = [
  // ---------- 生活 50 ----------
  { category: "life", text: "我的狗叫小白，是一只柯基。", query: "我养的宠物叫什么名字？" },
  { category: "life", text: "我的猫叫煤球，是只黑猫。", query: "家里那只猫叫什么？" },
  { category: "life", text: "我的生日是一九九三年五月十二日。", query: "我哪一天过生日？" },
  { category: "life", text: "我老家在湖南岳阳。", query: "我老家是哪里的？" },
  { category: "life", text: "我女儿叫林小雨。", query: "我孩子叫什么？" },
  { category: "life", text: "我的车牌是湘F八八六六。", query: "我的车牌号是多少？" },
  { category: "life", text: "物业电话是零七三零六二二八八八。", query: "小区物业电话多少？" },
  { category: "life", text: "我常去的医院是市第一人民医院。", query: "我平时看病去哪家医院？" },
  { category: "life", text: "我对花生过敏。", query: "我有什么食物过敏？" },
  { category: "life", text: "我穿四十二码的鞋。", query: "我鞋码多大？" },
  { category: "life", text: "我只喝美式，不加糖。", query: "我喝咖啡是什么口味？" },
  { category: "life", text: "我上班坐地铁二号线到科技园站。", query: "我上班怎么走？" },
  { category: "life", text: "我和妻子结婚纪念日是十月一号。", query: "结婚纪念日是哪天？" },
  { category: "life", text: "房东姓陈，电话是幺三八零零七七八八九。", query: "房东是谁？" },
  { category: "life", text: "我家收快递默认寄到公司前台。", query: "快递默认寄到哪里？" },
  { category: "life", text: "我家 WiFi 密码是 kuaile2024。", query: "家里无线网密码是什么？" },
  { category: "life", text: "备用钥匙放在门口消防栓箱里。", query: "备用钥匙放在哪？" },
  { category: "life", text: "我的车险明年三月到期。", query: "车险什么时候到期？" },
  { category: "life", text: "我牙医是周医生，在口腔医院三楼。", query: "我的牙医是谁？" },
  { category: "life", text: "我家狗每年四月打疫苗。", query: "宠物疫苗什么时候打？" },
  { category: "life", text: "我健身房在小区东门二楼。", query: "我在哪里健身？" },
  { category: "life", text: "我跑步配速大概六分半。", query: "我跑步是什么速度？" },
  { category: "life", text: "我常听播客是《忽左忽右》。", query: "我常听什么播客？" },
  { category: "life", text: "我最喜欢的乐队是万能青年旅店。", query: "我喜欢哪个乐队？" },
  { category: "life", text: "小区门禁密码是四个八。", query: "小区门禁密码是多少？" },
  { category: "life", text: "我老家邮编是四一四零零零。", query: "老家邮编是多少？" },
  { category: "life", text: "我父亲生日是腊月二十三。", query: "父亲生日是哪天？" },
  { category: "life", text: "我母亲生日是正月初八。", query: "母亲生日是哪天？" },
  { category: "life", text: "我姐的孩子叫豆豆。", query: "我外甥叫什么？" },
  { category: "life", text: "对门邻居姓周。", query: "邻居姓什么？" },
  { category: "life", text: "我外卖默认地址是阳光小区三栋。", query: "外卖默认送到哪？" },
  { category: "life", text: "我家常点湘菜，微辣。", query: "点外卖常点什么菜？" },
  { category: "life", text: "我不吃香菜。", query: "我有什么忌口？" },
  { category: "life", text: "我早餐固定两个包子一杯豆浆。", query: "我早餐吃什么？" },
  { category: "life", text: "我睡前要听半小时评书。", query: "我睡前有什么习惯？" },
  { category: "life", text: "我的自行车是捷安特 ATX。", query: "我的自行车什么牌子？" },
  { category: "life", text: "我登山杖用一百二十厘米。", query: "登山杖要多长？" },
  { category: "life", text: "我常去城郊青石水库钓鱼。", query: "我去哪里钓鱼？" },
  { category: "life", text: "我常去南门口菜市场买菜。", query: "我去哪个菜市场？" },
  { category: "life", text: "我的停车位是地下二层 B 区八十八号。", query: "我的车位在哪？" },
  { category: "life", text: "我家电费户号是零零八八六六。", query: "电费户号是多少？" },
  { category: "life", text: "我家燃气是港华燃气。", query: "燃气公司是哪家？" },
  { category: "life", text: "我家宽带是电信三百兆。", query: "家里宽带多大？" },
  { category: "life", text: "客厅空调是格力柜机。", query: "客厅空调什么牌子？" },
  { category: "life", text: "洗衣机是海尔十公斤滚筒。", query: "洗衣机是多少公斤的？" },
  { category: "life", text: "路由器是小米 AX6000。", query: "路由器是什么型号？" },
  { category: "life", text: "智能门锁密码是二四六八。", query: "门锁密码是多少？" },
  { category: "life", text: "小区垃圾分类投放时间是早七点到九点。", query: "垃圾什么时候扔？" },
  { category: "life", text: "我每天傍晚六点遛狗。", query: "我什么时候遛狗？" },
  { category: "life", text: "我儿子在实验小学三年级二班。", query: "孩子在哪个学校？" },

  // ---------- 工作 50 ----------
  { category: "work", text: "我们项目代号是凤凰。", query: "项目代号是什么？" },
  { category: "work", text: "周会每周一上午十点。", query: "周会什么时候开？" },
  { category: "work", text: "我老板叫王建国。", query: "我老板是谁？" },
  { category: "work", text: "我们团队一共十二个人。", query: "团队有多少人？" },
  { category: "work", text: "本季度 OKR 是日活翻倍。", query: "本季度目标是什么？" },
  { category: "work", text: "我汇报给技术总监李敏。", query: "我向谁汇报？" },
  { category: "work", text: "大客户叫恒远集团。", query: "大客户是哪家？" },
  { category: "work", text: "合同编号是 HT2024088。", query: "合同编号是多少？" },
  { category: "work", text: "出差审批找行政张姐。", query: "出差找谁审批？" },
  { category: "work", text: "报销走费控系统，每月二十五号截止。", query: "报销流程怎么走？" },
  { category: "work", text: "年假十五天。", query: "年假有多少天？" },
  { category: "work", text: "绩效周期是半年一次。", query: "绩效多久评一次？" },
  { category: "work", text: "晋升窗口在每年四月。", query: "什么时候能晋升？" },
  { category: "work", text: "HR 联系人是刘芳。", query: "HR 是谁？" },
  { category: "work", text: "我工位在八楼东区 A12。", query: "我工位在哪？" },
  { category: "work", text: "常用会议室是三零一。", query: "常用哪间会议室？" },
  { category: "work", text: "代码评审要两个 approve。", query: "代码评审什么规则？" },
  { category: "work", text: "发布窗口是每周二和周四下午。", query: "什么时候能发版？" },
  { category: "work", text: "我值班是每月最后一周。", query: "我什么时候值班？" },
  { category: "work", text: "需求池在 Jira 的 PHX 项目。", query: "需求在哪里提？" },
  { category: "work", text: "设计稿在蓝湖。", query: "设计稿在哪看？" },
  { category: "work", text: "测试环境地址是 test.phoenix.local。", query: "测试环境地址是什么？" },
  { category: "work", text: "预发环境是 staging.phoenix.local。", query: "预发环境地址是什么？" },
  { category: "work", text: "生产变更只能在周三凌晨。", query: "生产变更什么时候做？" },
  { category: "work", text: "周报周五下午六点前交。", query: "周报什么时候交？" },
  { category: "work", text: "月度复盘在每月最后一个周五。", query: "月度复盘什么时候？" },
  { category: "work", text: "服务器供应商是阿里云。", query: "服务器供应商是哪家？" },
  { category: "work", text: "采购超过五万要总监审批。", query: "采购审批权限怎么定？" },
  { category: "work", text: "发票抬头是长虹软件有限公司。", query: "发票抬头是什么？" },
  { category: "work", text: "部门年度预算八百万。", query: "部门预算是多少？" },
  { category: "work", text: "培训预算每人每年五千。", query: "培训预算多少？" },
  { category: "work", text: "团建定在九月千岛湖。", query: "团建去哪里？" },
  { category: "work", text: "部门群叫凤凰突击队。", query: "部门群叫什么？" },
  { category: "work", text: "项目里程碑是十二月上线。", query: "项目什么时候上线？" },
  { category: "work", text: "交付日期是十一月三十号。", query: "交付日期是哪天？" },
  { category: "work", text: "甲方对接人是赵磊。", query: "甲方谁来对接？" },
  { category: "work", text: "需求优先级用 P0 到 P3。", query: "优先级怎么分？" },
  { category: "work", text: "缺陷等级分致命、严重、一般、轻微。", query: "缺陷等级怎么划分？" },
  { category: "work", text: "上线检查单在 Confluence。", query: "上线检查单在哪？" },
  { category: "work", text: "回滚方案是先切流量再回退镜像。", query: "回滚怎么做？" },
  { category: "work", text: "灰度比例先放百分之五。", query: "灰度放多少？" },
  { category: "work", text: "AB 实验平台是火山引擎。", query: "AB 实验用哪个平台？" },
  { category: "work", text: "数据看板在 Superset。", query: "数据看板在哪？" },
  { category: "work", text: "埋点规范遵循公司 v2 文档。", query: "埋点规范是什么？" },
  { category: "work", text: "用户画像分八个人群。", query: "用户画像分几类？" },
  { category: "work", text: "次日留存目标百分之四十。", query: "留存目标是多少？" },
  { category: "work", text: "转化漏斗从曝光到支付五步。", query: "转化漏斗几步？" },
  { category: "work", text: "KPI 口径以财务确认版为准。", query: "KPI 怎么算？" },
  { category: "work", text: "数据导出要走审批。", query: "数据怎么导出？" },
  { category: "work", text: "我的工牌编号是 A0 八八六。", query: "工牌编号是多少？" },

  // ---------- 技术 100 ----------
  { category: "tech", text: "网关用 Kong 做统一入口。", query: "API 统一入口用什么？" },
  { category: "tech", text: "缓存用 Redis 集群三主三从。", query: "缓存用什么方案？" },
  { category: "tech", text: "消息队列选 Kafka。", query: "消息队列选型是什么？" },
  { category: "tech", text: "数据库主库是 MySQL 八点零。", query: "数据库用的什么版本？" },
  { category: "tech", text: "容器编排用 Kubernetes。", query: "容器编排用什么？" },
  { category: "tech", text: "CI 用 GitLab CI。", query: "持续集成用什么？" },
  { category: "tech", text: "对象存储用 MinIO。", query: "对象存储选型是什么？" },
  { category: "tech", text: "ORM 用 Drizzle。", query: "数据访问层用什么？" },
  { category: "tech", text: "序列化用 Protobuf。", query: "接口序列化格式是什么？" },
  { category: "tech", text: "RPC 框架用 gRPC。", query: "服务间调用用什么？" },
  { category: "tech", text: "日志存储选型是 Loki。", query: "日志存储在哪个系统？" },
  { category: "tech", text: "监控用 Prometheus 加 Grafana。", query: "监控方案是什么？" },
  { category: "tech", text: "链路追踪用 Jaeger。", query: "链路追踪用什么？" },
  { category: "tech", text: "配置中心用 Nacos。", query: "配置中心用什么？" },
  { category: "tech", text: "注册中心用 Consul。", query: "服务注册用什么？" },
  { category: "tech", text: "分布式锁用 Redisson。", query: "分布式锁怎么实现？" },
  { category: "tech", text: "幂等键用业务单号加请求 ID。", query: "幂等怎么设计？" },
  { category: "tech", text: "限流用令牌桶，单机每秒一千。", query: "限流用什么算法？" },
  { category: "tech", text: "熔断用 Sentinel。", query: "熔断组件是什么？" },
  { category: "tech", text: "降级开关在配置中心统一管理。", query: "降级怎么控制？" },
  { category: "tech", text: "缓存穿透用布隆过滤器。", query: "缓存穿透怎么防？" },
  { category: "tech", text: "缓存雪崩靠过期时间加随机抖动。", query: "缓存雪崩怎么防？" },
  { category: "tech", text: "缓存击穿用互斥锁重建。", query: "缓存击穿怎么处理？" },
  { category: "tech", text: "订单表按用户 ID 分十六库。", query: "订单怎么分库？" },
  { category: "tech", text: "读写分离用 ShardingSphere。", query: "读写分离用什么方案？" },
  { category: "tech", text: "主从延迟超过五百毫秒就报警。", query: "主从延迟阈值多少？" },
  { category: "tech", text: "事务隔离级别用可重复读。", query: "隔离级别是什么？" },
  { category: "tech", text: "MVCC 靠 undo log 实现。", query: "MVCC 怎么实现的？" },
  { category: "tech", text: "索引失效常见于函数包裹字段。", query: "索引为什么会失效？" },
  { category: "tech", text: "慢查询阈值设一秒。", query: "慢查询的标准是多少？" },
  { category: "tech", text: "连接池最大五十。", query: "数据库连接池多大？" },
  { category: "tech", text: "N+1 用批量查询解决。", query: "N+1 问题怎么优化？" },
  { category: "tech", text: "JVM 用 G1 垃圾回收器。", query: "垃圾回收器选型是什么？" },
  { category: "tech", text: "内存泄漏用 MAT 分析堆转储。", query: "内存泄漏怎么排查？" },
  { category: "tech", text: "线程池核心线程数是 CPU 核数加一。", query: "线程池参数怎么设？" },
  { category: "tech", text: "协程用 Kotlin 的 suspend。", query: "协程怎么用？" },
  { category: "tech", text: "事件循环是单线程加任务队列。", query: "事件循环原理是什么？" },
  { category: "tech", text: "闭包会持有外部变量。", query: "闭包是什么？" },
  { category: "tech", text: "反射有性能开销。", query: "反射的代价是什么？" },
  { category: "tech", text: "泛型在运行时被擦除。", query: "泛型擦除是什么？" },
  { category: "tech", text: "依赖注入用构造函数注入。", query: "依赖注入用哪种方式？" },
  { category: "tech", text: "AOP 用切面记录审计日志。", query: "AOP 用在哪里？" },
  { category: "tech", text: "单元测试覆盖率要求百分之七十。", query: "单测覆盖率要求多少？" },
  { category: "tech", text: "集成测试在流水线里跑。", query: "集成测试在哪跑？" },
  { category: "tech", text: "契约测试用 Pact。", query: "契约测试用什么工具？" },
  { category: "tech", text: "灰度发布先放百分之一流量。", query: "灰度初始放多少流量？" },
  { category: "tech", text: "蓝绿部署靠切换负载均衡。", query: "蓝绿部署怎么切？" },
  { category: "tech", text: "金丝雀发布观察半小时。", query: "金丝雀观察多久？" },
  { category: "tech", text: "服务网格用 Istio。", query: "服务网格选型是什么？" },
  { category: "tech", text: "Sidecar 注入由准入控制器完成。", query: "Sidecar 怎么注入？" },
  { category: "tech", text: "DNS 解析走 CoreDNS。", query: "集群内域名解析用什么？" },
  { category: "tech", text: "CDN 用阿里云全站加速。", query: "CDN 选型是什么？" },
  { category: "tech", text: "HTTP2 支持多路复用。", query: "HTTP2 有什么优势？" },
  { category: "tech", text: "TLS 握手用 TLS1.3。", query: "TLS 用哪个版本？" },
  { category: "tech", text: "WebSocket 用于实时推送。", query: "实时推送用什么协议？" },
  { category: "tech", text: "SSE 适合单向流。", query: "单向流式推送用什么？" },
  { category: "tech", text: "gRPC 流分四种模式。", query: "gRPC 流有几种模式？" },
  { category: "tech", text: "Protobuf 比 JSON 省百分之三十体积。", query: "Protobuf 有什么优势？" },
  { category: "tech", text: "JSON Schema 校验请求体。", query: "请求体怎么校验？" },
  { category: "tech", text: "JWT 存 access token 十五分钟。", query: "token 有效期多久？" },
  { category: "tech", text: "OAuth2 授权码模式用于第三方登录。", query: "第三方登录走什么流程？" },
  { category: "tech", text: "OIDC 在 OAuth2 上加身份层。", query: "OIDC 和 OAuth2 有什么区别？" },
  { category: "tech", text: "SSO 用 CAS 协议。", query: "单点登录用什么协议？" },
  { category: "tech", text: "CSRF 用 SameSite Cookie 防。", query: "CSRF 怎么防？" },
  { category: "tech", text: "XSS 输出转义加 CSP。", query: "XSS 怎么防护？" },
  { category: "tech", text: "SQL 注入用参数化查询防。", query: "SQL 注入怎么防？" },
  { category: "tech", text: "CSP 限制脚本来源。", query: "内容安全策略是什么？" },
  { category: "tech", text: "CORS 预检请求是 OPTIONS。", query: "跨域预检用什么方法？" },
  { category: "tech", text: "Cookie 设 HttpOnly 和 Secure。", query: "Cookie 有哪些安全属性？" },
  { category: "tech", text: "本地存储上限五兆。", query: "localStorage 容量多大？" },
  { category: "tech", text: "IndexedDB 适合存大量结构化数据。", query: "前端大容量存储用什么？" },
  { category: "tech", text: "Service Worker 做离线缓存。", query: "离线缓存怎么实现？" },
  { category: "tech", text: "PWA 需要 manifest 和 service worker。", query: "PWA 由什么组成？" },
  { category: "tech", text: "WebAssembly 用于高性能计算。", query: "WASM 用在哪里？" },
  { category: "tech", text: "SSR 首屏更快但要服务端渲染。", query: "服务端渲染有什么优点？" },
  { category: "tech", text: "CSR 适合后台管理系统。", query: "客户端渲染适合什么场景？" },
  { category: "tech", text: "ISR 是增量静态再生成。", query: "ISR 是什么？" },
  { category: "tech", text: "hydration 是服务端 HTML 接管。", query: "hydration 的作用是什么？" },
  { category: "tech", text: "虚拟列表只渲染可视区。", query: "长列表怎么优化？" },
  { category: "tech", text: "状态管理用 Zustand。", query: "状态管理用什么库？" },
  { category: "tech", text: "响应式用信号 Signal。", query: "响应式原理是什么？" },
  { category: "tech", text: "CSS 变量用两个减号前缀。", query: "CSS 自定义属性怎么写？" },
  { category: "tech", text: "Flex 适合一维布局。", query: "一维布局用什么？" },
  { category: "tech", text: "Grid 适合二维布局。", query: "二维布局用什么？" },
  { category: "tech", text: "BFC 可以清除浮动。", query: "BFC 有什么作用？" },
  { category: "tech", text: "层叠上下文由 z-index 加定位创建。", query: "层叠上下文怎么创建？" },
  { category: "tech", text: "选择器优先级是内联最高。", query: "选择器权重怎么算？" },
  { category: "tech", text: "动画用 transform 和 opacity 走合成层。", query: "动画性能怎么优化？" },
  { category: "tech", text: "重排重绘区别在布局是否变化。", query: "重排和重绘有什么区别？" },
  { category: "tech", text: "合成层用 will-change 提升。", query: "怎么提升合成层？" },
  { category: "tech", text: "HTTP 缓存用 Cache-Control 控制。", query: "强缓存怎么控制？" },
  { category: "tech", text: "ETag 做协商缓存。", query: "协商缓存用什么？" },
  { category: "tech", text: "Service Worker 缓存优先策略。", query: "缓存策略怎么定？" },
  { category: "tech", text: "预加载用 link rel 等于 preload。", query: "资源预加载怎么写？" },
  { category: "tech", text: "懒加载用 IntersectionObserver。", query: "图片懒加载怎么做？" },
  { category: "tech", text: "代码分割用动态 import。", query: "代码分割怎么做？" },
  { category: "tech", text: "Tree Shaking 依赖 ES 模块。", query: "摇树优化依赖什么？" },
  { category: "tech", text: "Source Map 用 hidden-source-map 上传。", query: "生产环境 sourcemap 怎么处理？" },
  { category: "tech", text: "包体积用 webpack-bundle-analyzer 分析。", query: "包体积怎么分析？" },
  { category: "tech", text: "Polyfill 用 core-js。", query: "兼容性补丁用什么？" },

  // ---------- 运维 100 ----------
  { category: "ops", text: "集群有十二个节点。", query: "集群有多少个节点？" },
  { category: "ops", text: "Pod 重启策略是 Always。", query: "重启策略是什么？" },
  { category: "ops", text: "Deployment 管无状态服务。", query: "无状态服务用什么控制器？" },
  { category: "ops", text: "StatefulSet 管有状态服务。", query: "有状态服务用什么控制器？" },
  { category: "ops", text: "DaemonSet 让每节点跑一个日志采集。", query: "每节点都要跑的组件怎么部署？" },
  { category: "ops", text: "Service 用 ClusterIP 供内部访问。", query: "集群内部怎么访问服务？" },
  { category: "ops", text: "Ingress 用 Nginx Ingress Controller。", query: "入口控制器用什么？" },
  { category: "ops", text: "ConfigMap 存非敏感配置。", query: "普通配置存在哪里？" },
  { category: "ops", text: "Secret 存密码和证书。", query: "敏感信息存在哪里？" },
  { category: "ops", text: "PVC 申请存储卷。", query: "存储卷怎么申请？" },
  { category: "ops", text: "污点加容忍控制调度。", query: "节点调度怎么限制？" },
  { category: "ops", text: "亲和性让 Pod 靠近缓存节点。", query: "Pod 亲和性用来做什么？" },
  { category: "ops", text: "HPA 按 CPU 百分之七十扩容。", query: "自动扩容的阈值是多少？" },
  { category: "ops", text: "存活探针检查进程。", query: "存活探针有什么用？" },
  { category: "ops", text: "就绪探针控制流量。", query: "就绪探针有什么用？" },
  { category: "ops", text: "滚动更新最大不可用一个。", query: "滚动更新策略怎么设？" },
  { category: "ops", text: "Helm 管理应用模板。", query: "应用打包工具用什么？" },
  { category: "ops", text: "Operator 封装运维知识。", query: "Operator 有什么作用？" },
  { category: "ops", text: "CRD 扩展 API 资源。", query: "自定义资源怎么定义？" },
  { category: "ops", text: "etcd 存集群状态。", query: "集群元数据存在哪里？" },
  { category: "ops", text: "kubelet 管节点上的 Pod。", query: "节点代理组件是什么？" },
  { category: "ops", text: "kube-proxy 做服务转发。", query: "服务转发组件是什么？" },
  { category: "ops", text: "CNI 插件用 Calico。", query: "网络插件用哪个？" },
  { category: "ops", text: "NodeLocal DNS 缓存降低解析延迟。", query: "节点本地 DNS 缓存怎么配？" },
  { category: "ops", text: "镜像仓库用 Harbor。", query: "私有镜像仓库用什么？" },
  { category: "ops", text: "多阶段构建减小镜像。", query: "镜像怎么瘦身？" },
  { category: "ops", text: "资源限制 CPU 两核内存四 G。", query: "资源配额怎么设？" },
  { category: "ops", text: "OOMKilled 是内存超限被杀。", query: "容器为什么被 OOM 杀掉？" },
  { category: "ops", text: "CrashLoopBackOff 是反复崩溃重启。", query: "容器一直重启是什么状态？" },
  { category: "ops", text: "ImagePullBackOff 是拉镜像失败。", query: "镜像拉不下来是什么状态？" },
  { category: "ops", text: "Pending 通常是资源不足。", query: "Pod 一直挂起是什么原因？" },
  { category: "ops", text: "驱逐由节点压力触发。", query: "Pod 被驱逐的原因是什么？" },
  { category: "ops", text: "磁盘压力会触发镜像回收。", query: "磁盘告警怎么处理？" },
  { category: "ops", text: "内存压力会驱逐低优先级 Pod。", query: "内存压力下会怎样？" },
  { category: "ops", text: "节点扩容用 Cluster Autoscaler。", query: "节点怎么自动扩容？" },
  { category: "ops", text: "集群升级先升控制面。", query: "集群升级的顺序是什么？" },
  { category: "ops", text: "etcd 每天备份一次。", query: "etcd 多久备份一次？" },
  { category: "ops", text: "证书一年一换。", query: "证书多久换一次？" },
  { category: "ops", text: "kubeconfig 存集群凭据。", query: "连接集群的凭据存在哪？" },
  { category: "ops", text: "RBAC 按角色授权。", query: "权限控制怎么做？" },
  { category: "ops", text: "ServiceAccount 给 Pod 身份。", query: "Pod 的身份怎么定义？" },
  { category: "ops", text: "NetworkPolicy 限制 Pod 间流量。", query: "网络隔离怎么做？" },
  { category: "ops", text: "PDB 保证滚动时最小可用。", query: "怎么保证最小可用副本？" },
  { category: "ops", text: "Prometheus 抓指标。", query: "指标采集用什么？" },
  { category: "ops", text: "Grafana 做可视化。", query: "监控大盘用什么？" },
  { category: "ops", text: "Alertmanager 做告警路由。", query: "告警分发用什么？" },
  { category: "ops", text: "告警分 P0 到 P3。", query: "告警怎么分级？" },
  { category: "ops", text: "告警抑制避免风暴。", query: "告警风暴怎么处理？" },
  { category: "ops", text: "日志用 Fluent Bit 采集。", query: "容器日志用什么采集？" },
  { category: "ops", text: "日志保留七天。", query: "日志保留多久？" },
  { category: "ops", text: "Jaeger 采样率百分之十。", query: "链路采样率是多少？" },
  { category: "ops", text: "OpenTelemetry 统一埋点标准。", query: "可观测性统一标准是什么？" },
  { category: "ops", text: "SLO 是百分之九十九点九。", query: "服务目标定多少？" },
  { category: "ops", text: "错误预算用完冻结发布。", query: "错误预算用完会怎样？" },
  { category: "ops", text: "容量规划按峰值一点五倍。", query: "容量怎么规划？" },
  { category: "ops", text: "压测用 JMeter。", query: "压测工具用什么？" },
  { category: "ops", text: "故障演练每月一次。", query: "故障演练多久一次？" },
  { category: "ops", text: "混沌工程用 Chaos Mesh。", query: "混沌工程用什么工具？" },
  { category: "ops", text: "灰度回滚三分钟内完成。", query: "回滚要多久完成？" },
  { category: "ops", text: "发布审批要两级。", query: "发布审批需要几级？" },
  { category: "ops", text: "变更窗口是周二和周四。", query: "变更窗口是哪天？" },
  { category: "ops", text: "值班轮换每周一次。", query: "值班多久换一次？" },
  { category: "ops", text: "on-call 十五分钟响应。", query: "响应时限是多少？" },
  { category: "ops", text: "工单升级先找二线。", query: "工单怎么升级？" },
  { category: "ops", text: "事故复盘四十八小时内出报告。", query: "复盘报告多久要出？" },
  { category: "ops", text: "RCA 要写根因和改进项。", query: "根因分析要写什么？" },
  { category: "ops", text: "MTTR 目标三十分钟。", query: "平均恢复时间目标多少？" },
  { category: "ops", text: "MTTD 目标五分钟。", query: "平均发现时间目标多少？" },
  { category: "ops", text: "备份保留三十天。", query: "备份保留多久？" },
  { category: "ops", text: "恢复演练每季度一次。", query: "恢复演练多久一次？" },
  { category: "ops", text: "异地多活两地主备。", query: "多活架构是什么样？" },
  { category: "ops", text: "容灾切换十分钟。", query: "容灾切换要多久？" },
  { category: "ops", text: "数据一致性用最终一致。", query: "一致性模型是什么？" },
  { category: "ops", text: "主备切换用 VIP 漂移。", query: "主备怎么切换？" },
  { category: "ops", text: "DB 迁移用 gh-ost。", query: "大表迁移用什么工具？" },
  { category: "ops", text: "Schema 变更要兼容旧版本。", query: "表结构变更的原则是什么？" },
  { category: "ops", text: "大表 DDL 在低峰执行。", query: "DDL 什么时候执行？" },
  { category: "ops", text: "慢查询治理先加索引。", query: "慢查询怎么治理？" },
  { category: "ops", text: "连接数打满先查泄漏。", query: "连接数满了怎么办？" },
  { category: "ops", text: "CPU 毛刺看 GC 和定时任务。", query: "CPU 抖动怎么排查？" },
  { category: "ops", text: "网络抖动先看丢包率。", query: "网络抖动怎么查？" },
  { category: "ops", text: "丢包超过百分之一就查链路。", query: "丢包多少算异常？" },
  { category: "ops", text: "DNS 故障先看 CoreDNS 日志。", query: "DNS 解析失败怎么查？" },
  { category: "ops", text: "证书续期用 cert-manager。", query: "证书怎么自动续期？" },
  { category: "ops", text: "密钥轮换九十天一次。", query: "密钥多久换一次？" },
  { category: "ops", text: "安全基线用 CIS 标准。", query: "安全基线参照什么标准？" },
  { category: "ops", text: "漏洞扫描每周一次。", query: "漏洞扫描多久一次？" },
  { category: "ops", text: "镜像扫描用 Trivy。", query: "镜像漏洞扫描用什么？" },
  { category: "ops", text: "WAF 防注入和爬虫。", query: "WAF 有什么作用？" },
  { category: "ops", text: "DDoS 清洗走云厂商。", query: "流量攻击怎么防？" },
  { category: "ops", text: "限流阈值按单机 QPS 设。", query: "限流阈值怎么定？" },
  { category: "ops", text: "配额按部门分配。", query: "资源配额怎么分？" },
  { category: "ops", text: "成本优化先看闲置资源。", query: "怎么降低云成本？" },
  { category: "ops", text: "闲置资源每周清一次。", query: "闲置资源多久清理一次？" },
  { category: "ops", text: "自动伸缩抖动用冷却时间。", query: "伸缩抖动怎么解决？" },
  { category: "ops", text: "蓝绿切换靠 DNS 权重。", query: "蓝绿流量怎么切换？" },
  { category: "ops", text: "配置漂移用 GitOps 收敛。", query: "配置漂移怎么处理？" },
  { category: "ops", text: "巡检每天自动跑一遍。", query: "巡检多久跑一次？" },
  { category: "ops", text: "健康检查分活性和就绪。", query: "健康检查分哪几种？" },
  { category: "ops", text: "回滚脚本放在运维仓库。", query: "回滚脚本在哪？" },
]

const BATCH = 16

async function embedAll(inputs: readonly string[]): Promise<number[][]> {
  const out: number[][] = []
  for (let start = 0; start < inputs.length; start += BATCH) {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: inputs.slice(start, start + BATCH) }),
    })
    if (!response.ok) throw new Error(`llama-server ${response.status}: ${(await response.text()).slice(0, 200)}`)
    const body = (await response.json()) as { data: { embedding: number[] }[] }
    out.push(...body.data.map((item) => item.embedding))
  }
  return out
}

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, index) => sum + value * b[index]!, 0)

/** Vectors are model-specific, so the cache is keyed by the tag the caller passes for this run. */
async function loadOrEmbed(inputs: readonly string[], part: "passages" | "queries"): Promise<number[][]> {
  const file = tag ? path.join(import.meta.dirname, ".cache", `${tag}-${part}.json`) : undefined
  if (file) {
    const cached = await readFile(file, "utf8")
      .then((text) => JSON.parse(text) as number[][])
      .catch(() => undefined)
    if (cached?.length === inputs.length) return cached
  }
  const vectors = await embedAll(inputs)
  if (file) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(vectors))
  }
  return vectors
}

const categories: Category[] = ["life", "work", "tech", "ops"]
const labels: Record<Category, string> = { life: "生活", work: "工作", tech: "技术", ops: "运维" }

const passages = await loadOrEmbed(CASES.map((item) => item.text), "passages")
const queries = await loadOrEmbed(CASES.map((item) => QUERY_PREFIX + item.query), "queries")

type Ranked = { index: number; score: number }
const rankings: Ranked[][] = queries.map((query) =>
  passages
    .map((passage, index) => ({ index, score: dot(query, passage) }))
    .sort((a, b) => b.score - a.score),
)

const rankOf = (index: number) => rankings[index]!.findIndex((row) => row.index === index) + 1

const recall = (k: number, filter?: (item: Case) => boolean) => {
  const rows = CASES.map((item, index) => ({ item, index })).filter((row) => !filter || filter(row.item))
  const hits = rows.filter((row) => rankOf(row.index) <= k).length
  return hits / rows.length
}

const mrr = (filter?: (item: Case) => boolean) => {
  const rows = CASES.map((item, index) => ({ item, index })).filter((row) => !filter || filter(row.item))
  return rows.reduce((sum, row) => sum + 1 / rankOf(row.index), 0) / rows.length
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`

console.log(`cases=${CASES.length}  model=${baseUrl}  tag=${tag ?? "-"}\n`)
console.log(`总体  Recall@1 ${percent(recall(1))}  Recall@3 ${percent(recall(3))}  Recall@5 ${percent(recall(5))}  MRR ${mrr().toFixed(3)}\n`)

for (const category of categories) {
  const filter = (item: Case) => item.category === category
  console.log(
    `${labels[category]}  n=${CASES.filter(filter).length}  R@1 ${percent(recall(1, filter))}  R@3 ${percent(recall(3, filter))}  R@5 ${percent(recall(5, filter))}  MRR ${mrr(filter).toFixed(3)}`,
  )
}

// Retrieval-score separation: what the right answer scored, and what the best wrong answer scored.
const right = CASES.map((_, index) => rankings[index]!.find((row) => row.index === index)!.score)
const wrong = CASES.map((_, index) => rankings[index]!.find((row) => row.index !== index)!.score)
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
}

console.log("\n分数分离（余弦）")
console.log(
  `  正确答案   p10 ${quantile(right, 0.1).toFixed(3)}  p50 ${quantile(right, 0.5).toFixed(3)}  p90 ${quantile(right, 0.9).toFixed(3)}  min ${Math.min(...right).toFixed(3)}`,
)
console.log(
  `  最佳错误   p10 ${quantile(wrong, 0.1).toFixed(3)}  p50 ${quantile(wrong, 0.5).toFixed(3)}  p90 ${quantile(wrong, 0.9).toFixed(3)}  max ${Math.max(...wrong).toFixed(3)}`,
)

// Sweep the injection threshold. A query counts as hit only when its own entry tops the ranking and
// clears the threshold; a wrong top-1 above the threshold is a false injection, the thing a knowledge
// floor must not do.
console.log("\n阈值扫描（top1 + 阈值，选 F1 最高点）")
let best = { threshold: 0, f1: 0, precision: 0, recallHit: 0, falseInjections: 0 }
for (let step = 300; step <= 800; step += 5) {
  const threshold = step / 1000
  let hits = 0
  let falseInjections = 0
  for (let index = 0; index < CASES.length; index += 1) {
    const top = rankings[index]![0]!
    if (top.score < threshold) continue
    if (top.index === index) hits += 1
    else falseInjections += 1
  }
  const precision = hits + falseInjections === 0 ? 0 : hits / (hits + falseInjections)
  const recallHit = hits / CASES.length
  const f1 = precision + recallHit === 0 ? 0 : (2 * precision * recallHit) / (precision + recallHit)
  if (f1 > best.f1) best = { threshold, f1, precision, recallHit, falseInjections }
}
console.log(
  `  threshold ${best.threshold.toFixed(2)}  precision ${percent(best.precision)}  recall ${percent(best.recallHit)}  F1 ${best.f1.toFixed(3)}  误注入 ${best.falseInjections}/${CASES.length}`,
)
for (const threshold of [0.4, 0.5, 0.6]) {
  let hits = 0
  let falseInjections = 0
  for (let index = 0; index < CASES.length; index += 1) {
    const top = rankings[index]![0]!
    if (top.score < threshold) continue
    if (top.index === index) hits += 1
    else falseInjections += 1
  }
  const precision = hits + falseInjections === 0 ? 0 : hits / (hits + falseInjections)
  console.log(
    `  threshold ${threshold.toFixed(2)}  命中 ${hits}/${CASES.length}  误注入 ${falseInjections}  precision ${percent(precision)}`,
  )
}

const failures = CASES.map((item, index) => ({ item, index, rank: rankOf(index) }))
  .filter((row) => row.rank > 1)
  .sort((a, b) => a.rank - b.rank)
  .slice(0, 10)

console.log(`\n未在前三命中 ${CASES.filter((_, index) => rankOf(index) > 3).length} 条，示例：`)
for (const failure of failures) {
  const wrongTop = rankings[failure.index]![0]!
  console.log(
    `  [${labels[failure.item.category]}] rank ${failure.rank} 「${failure.item.query}」→ 错召回「${CASES[wrongTop.index]!.text}」`,
  )
}
