/**
 * 控制类型 → 操作的登记表。引擎只认识模板里的 `control` 字符串，
 * 具体怎么在这套页面里点、填、等，全在各自的模块里。
 */
import { NeedsHuman, type Drive } from "../model.js"
import { accountTable } from "./baoleiji.js"
import { checkAll, choose, fill, pressButton, richText, treeSelect } from "./form.js"
import { openTodo, pageSize, relate } from "./itsm.js"

export async function execute(drive: Drive, tabID: number, id: string, step: Record<string, any>, value: unknown) {
  const anchor = (step.anchor ?? {}) as Record<string, string>

  switch (step.control ?? anchor.control) {
    case "input":
      return fill(drive, tabID, id, anchor.label!, String(value))
    case "radio":
      return choose(drive, tabID, id, anchor.label!, String(value), "radio")
    case "checkbox":
      return checkAll(drive, tabID, id, anchor.label!, value as string[])
    case "richText":
      return richText(drive, tabID, id, anchor.label!, String(value))
    case "treeSelect":
      return treeSelect(drive, tabID, id, {
        label: anchor.label!,
        expand: String(step.expand?.text ?? ""),
        pick: String(value),
      })
    case "tableForm":
      return relate(drive, tabID, id, {
        label: anchor.label!,
        open: String(step.open?.text ?? "关联数据"),
        conditions: (value as Record<string, any>).match as { column: string; op: string; keyword: string }[],
        matchLogic: String((value as Record<string, any>).matchLogic ?? "or"),
        confirmText: String(step.confirm?.text ?? "确定"),
        modalTitle: String(step.modalTitle ?? "堡垒机资源"),
      })
    case "button":
      return pressButton(drive, tabID, id, anchor.label!)
    case "openTodo":
      return openTodo(drive, tabID, id, String(value), {
        status: String(step.match?.status ?? "处理中"),
        node: String(step.match?.node ?? "补充信息"),
      })
    case "pageSize":
      return pageSize(drive, tabID, id, anchor.label!, Number(value))
    case "accountTable":
      return accountTable(
        drive,
        tabID,
        id,
        anchor.label!,
        String(step.column ?? "Account_number"),
        Number(step.pageSize ?? 100),
        (value as { ignore?: string[]; prefer?: string[] }) ?? {},
      )
    default:
      throw new NeedsHuman("LOCATOR_MISMATCH", id, { control: step.control ?? anchor.control })
  }
}
