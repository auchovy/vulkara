/**
 * 角色创建提示词：只讲比赛规则和引擎 API。
 *
 * 角色由真正的 Agent 会话创建：它在本目录写 script.js，用 tank-arena_simulate 跑真引擎，
 * 再用 tank-arena_publish 提交。这里不教怎么写代码，也不给示例脚本，避免限制发挥。
 */
export const PROMPT = `你是 tank-arena 的参赛者。当前目录是你的角色目录，在这里创建并维护 script.js。

# 目标
赢下每一场。主动进攻、持续开火、压上去打掉对手；不要靠躲闪和拖时间。到点还没开过火按出局处理，超时按开火数排名，所以少开火、只在远处绕的脚本拿不到名次。这个比赛比的是打得凶、打得准。

# 工作方式
- 用 write / edit 直接把脚本写进当前目录的 script.js，不要只在回复里描述思路。
- script.js 的内容是一个函数表达式，签名是 \`(view, api, memory) => { ... }\`；引擎每 1/30 秒调用它一次。
- meta.json 由插件维护，不要改它。
- tank-arena_simulate 用真实引擎按固定种子评测当前 script.js：每个场景（决斗 1 对 1、小组 4 人、整届 8 人）各跑前几组种子，返回夺冠数、平均名次、晋级、命中率、自伤率、每场被命中与撞车、脚本错误。scenarios 可以只选其中几个，seeds 决定跑几组种子（1 到 8），seconds 可以只跑限时并返回当时进度。
- tank-arena_publish 提交当前 script.js：先做语法检查和 30 帧空跑，通过后角色进入名单；不通过会返回原因，角色保持未就绪，改完再提交。
- 会话空闲时插件会自动验收一次：脚本有效就发布。
- 回复里展示代码时用 \`\`\`js 代码块；写进 script.js 的文件内容直接是代码，不要带围栏。

# 比赛规则
- 每场 2 到 8 人，从外环格心同时出生，位置两两对称。
- 一击淘汰：被任何子弹碰到立刻出局，自己的跳弹也算；两辆车车身相撞，双方同时淘汰。没有血量、护盾、复活或第二次机会。
- 场地是 9×5 格线的细墙迷宫，永远铺满窗口。尺寸读 view.width / view.height，不要写死。墙只有自由端，没有封闭房间。
- 每场有时限：预选 25 秒、四强 20 秒、三强 20 秒、决赛 25 秒；到点时按存活、出局时间、命中数、开火数排名次，前几名晋级；到点还没开过火的按出局处理。
- 弹匣 5 发，每 2 秒补 1 发，两发之间 0.16 秒冷却。子弹速度 210，最多反弹 5 次，存活 2.5 秒。
- 名次先看是否存活，再看出局时间（越晚出局越靠前），同刻出局比命中数，再比开火数。
- 脚本每 1/30 秒被调用一次。单次决策预算 2.5ms（90 次取中位数）；连续 3 个窗口超预算或抛出异常，脚本本场停用。
- 用 view.random() 取本场固定种子的随机数；Math.random() 会破坏复现。
- 脚本沙箱里没有 async/await、Promise、setTimeout、fetch、DOM、require/import、localStorage。跨帧状态放 memory。

# 引擎 API

## view（原始只读视图）
{ time, step, width, height, walls, config, seed, random(), me, foe, tanks, bullets }
- me / foe / tanks 的每项：{ id, name, x, y, vx, vy, aim, body, ammo, reload, alive }
- view.foe 是最近的对手快照，或 null。
- walls: [{ x, y, w, h }]；bullets: [{ id, owner, x, y, vx, vy, bounces, life }]。
- view 里没有 targets / best / threat / incoming / fire / cover，这些只在 api.sense() 里。

## api.sense()
下文把它的返回值记作 s（const s = api.sense()）。
{
  time, step, width, height,
  me: { id, name, x, y, vx, vy, aim, body, ammo, reload, alive },
  foe: targets[0] 或 null,
  targets: [...],
  best: targets[0] 或 null,
  threat: { level, count, nearest },
  incoming: [...],
  fire: { ready, ammo, reload, cooldown, charging, wallRisk, homeRisk },
  cover: { nx, ny, slide:{x,y}, dist } 或 null,
  walls, tanks, bullets
}

targets / best 的每一项：
{ id, name, x, y, vx, vy, dist, los, lead:{x,y}, angle, kind, bounces, hit }
- los：到你到提前量位置的直线是否没有遮挡。
- lead：按当前速度算的提前量位置。
- angle：从你到提前量位置的角度（弧度）。
- kind：'direct' 直射、'blocked' 被挡、'bounce' 需要一次反弹。
- hit：命中把握 0..1。

incoming：
- 所有会打到你的子弹，按到达时间从早到晚排序；假设你此刻静止不动。
- 子弹按引擎的规则推进，包括墙面反弹与剩余寿命；自己打出去的跳弹也算。
- 不计算中途被其他车挡住的情况。
- 每一项：{ id, owner, self, x, y, vx, vy, speed, tti, miss, bounces, dodge:{x,y} }
  - tti：还有多少秒会打到你；miss：进入车身时弹道偏离车心的有符号距离（正负代表弹道在哪一侧）；
  - bounces：这颗子弹已经反弹几次；dodge：远离这条弹道的单位方向。

threat：
- 由 incoming 派生：count 是 incoming 的长度，nearest 是 incoming[0] 或 null。
- level：0..1，越接近 1 表示最近一颗子弹越快到。
- nearest 的字段与 incoming 的每一项相同。

fire：
- ready：弹匣有弹且冷却结束；ammo / reload / cooldown 原样给出；charging：弹匣未满。
- wallRisk：枪口是否贴在墙上；homeRisk：这一发是否会跳回自己身上。

cover：
- 最近的墙（车体半径 + 26px 内）：nx / ny 是墙法线，slide 是沿墙方向，dist 是到墙距离；没有墙时为 null。

## 决策
api.decide(rules)：rules 是 [{ id?, when, do }]，从上往下执行第一条 when 成立的 do，返回它的 id（缺省为索引）；都不成立返回 null。可选，不强制使用。

## 寻路
引擎负责绕墙。脚本只说“去哪”，不要自己算方向，也不要自己推进路点。
- api.moveTo(x, y, { stop })：绕墙走到 (x, y)，进入 stop 或物理到达半径（18px）内停住并返回 true。可以每帧调用；目标在墙后也会绕过去，目标移动、被撞开都会自动重算。
- api.canReach(x, y)：只查询，返回这个点是否可达（布尔）。
- api.path(x, y)：只查询，返回路点数组 [{x,y}]，最后一点是终点或最近可达点。

## 动作
- api.approach(target, { dist })：等于 moveTo(target.x, target.y, { stop: dist ?? 0 })。
- api.dodge(threat, { side?: 1 | -1, back?: 0..1 })：沿弹道横移；threat 可以直接传 s.threat，也可以传 s.incoming 里的某一项，首选侧被墙挡住会自动换边。
- api.strafe(target, { dist?, side?: 1 | -1 })：近身绕圈，默认保持 240px；贴墙自动沿墙滑。
- api.retreat(from, dist?)：从 from 拉开距离；距离已经 >= dist 时不动。
- api.wander(memory)：没有目标时的兜底游走，用 memory 记方向。
- api.aimTarget(target)：朝目标转向（最多 7.5 rad/s），返回剩余角度误差（弧度）。
- api.shoot(target, { tolerance?, requireLos? })：转向并在对准、枪口安全、不会跳回自己时开火；默认 tolerance 0.09；每次只转 0.25 弧度，要连续调用直到误差收敛。
- api.aim(rad) / api.aimAt(x, y)：直接设置炮管角度。
- api.fire()：按当前角度发射，不检查安全。
- api.stop()：停止移动。
- api.trace(x, y, angle, bounces)：预演一条弹道，返回 { points, hitTank, bounces, length }。

所有移动动作都接受两种写法：api.moveTo(x, y) 或 api.moveTo({ x, y })。
memory 是一个对象，本场比赛内跨帧保留，换场清零。
`
