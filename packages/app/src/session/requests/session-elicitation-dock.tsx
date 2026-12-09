import { For, Match, Show, Switch as Branch, createMemo } from "solid-js"
import { Option, Schema } from "effect"
import { createStore } from "solid-js/store"
import { useMutation } from "@tanstack/solid-query"
import type { FormAnswer, FormInfo, FormStringField, FormValue, LocationRef } from "@vulkara/client/promise"
import { Button } from "@vulkara/ui/button"
import { Checkbox } from "@vulkara/ui/checkbox"
import { Select } from "@vulkara/ui/select"
import { Switch } from "@vulkara/ui/switch"
import { TextInput } from "@vulkara/ui/text-input"
import { DockPrompt } from "@vulkara/session-ui/dock-prompt"
import { LinkedText } from "@vulkara/session-ui/linked-text"
import { showToast } from "@/shell/notifications/toast"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useData } from "@/runtime/server/current"
import "./session-elicitation-dock.css"

type Field = FormInfo["fields"][number]

const decodeMessage = Schema.decodeUnknownOption(Schema.String)

/**
 * The synthetic choice that opens a free-text reply. No server value reaches the form through it: an answer is read
 * from the text field instead, and a null control character cannot appear in one.
 */
const ownValue = "\u0000own"

const inputTypes = { email: "email", uri: "url", date: "text", "date-time": "text" } as const satisfies Record<
  NonNullable<FormStringField["format"]>,
  string
>

/** The label and readable value of each field the person actually filled in, kept for inbox history. */
function summarize(fields: Field[], answer: FormAnswer) {
  return fields.flatMap((field) => {
    if (!Object.hasOwn(answer, field.key)) return []

    const value = answer[field.key]

    return [{ label: field.title || field.key, value: Array.isArray(value) ? value.join(", ") : String(value) }]
  })
}

export function SessionElicitationDock(props: {
  request: FormInfo & { location?: LocationRef }
  /**
   * Called as soon as the person submits or dismisses. The summary names the fields that were filled in so a caller
   * can keep the answer in history; it is empty when the question was dismissed.
   */
  onSubmit: (result: { answer?: FormAnswer; summary: Array<{ label: string; value: string }> }) => void
  /** The server the request belongs to, when it is not the routed one (for example a cross-server inbox item). */
  data?: ReturnType<typeof useData>
}) {
  const language = useLanguage()
  const platform = usePlatform()
  // The routed server owns the session timeline; an inbox item can belong to another server and passes its own data.
  const data = () => props.data ?? useData()
  const fields = createMemo(() => props.request.fields.filter((field) => !("hidden" in field && field.hidden)))

  const message = () => Option.getOrUndefined(decodeMessage(props.request.metadata?.message))

  // The extra choice that hands the field over to a text box the person writes themselves.
  const ownOption = createMemo(() => ({ value: ownValue, label: language.t("session.elicitation.customOption") }))

  // Number inputs keep their raw text so a half-typed value such as "-" is not discarded.
  const [values, setValues] = createStore<{
    text: Record<string, string>
    number: Record<string, string>
    flag: Record<string, boolean>
    list: Record<string, string[]>
    own: Record<string, boolean>
  }>({
    text: Object.fromEntries(
      props.request.fields.flatMap((field) => (field.type === "string" ? [[field.key, field.default ?? ""]] : [])),
    ),
    number: Object.fromEntries(
      props.request.fields.flatMap((field) =>
        (field.type === "number" || field.type === "integer") && field.default !== undefined
          ? [[field.key, String(field.default)]]
          : [],
      ),
    ),
    flag: Object.fromEntries(
      props.request.fields.flatMap((field) => (field.type === "boolean" ? [[field.key, field.default ?? false]] : [])),
    ),
    list: Object.fromEntries(
      props.request.fields.flatMap((field) =>
        field.type === "multiselect" ? [[field.key, [...(field.default ?? [])]]] : [],
      ),
    ),
    own: {},
  })

  const fail = (error: Error) => showToast({ title: language.t("common.requestFailed"), description: error.message })

  const input = () => ({ sessionID: props.request.sessionID, formID: props.request.id })

  const reply = useMutation(() => ({
    mutationFn: (answer: FormAnswer) => data().session.form.reply({ ...input(), answer }, props.request.location),
    onError: fail,
  }))

  const cancel = useMutation(() => ({
    mutationFn: () => data().session.form.cancel(input(), props.request.location),
    // Dismissing is also how a question leaves the list, so history records it as dismissed rather than answered.
    onMutate: () => props.onSubmit({ summary: [] }),
    onError: fail,
  }))

  const sending = () => reply.isPending || cancel.isPending

  const submit = () => {
    if (sending()) return

    const answer = Object.fromEntries(
      fields().flatMap((field): Array<[string, FormValue]> => {
        if (field.type === "external") return [[field.key, true]]

        if (field.type === "boolean") return [[field.key, values.flag[field.key] ?? false]]

        if (field.type === "multiselect") {
          const list = values.list[field.key] ?? []

          return list.length ? [[field.key, list]] : []
        }

        const text = (field.type === "string" ? values.text[field.key] : values.number[field.key])?.trim()

        if (!text) return []

        return [[field.key, field.type === "string" ? text : Number(text)]]
      }),
    )

    props.onSubmit({ answer, summary: summarize(fields(), answer) })
    reply.mutate(answer)
  }

  return (
    <div data-component="session-elicitation-dock">
      <DockPrompt
        kind="question"
        onKeyDown={(event) => {
          if (event.defaultPrevented) return

          if (event.key === "Escape") {
            event.preventDefault()

            if (!sending()) cancel.mutate()

            return
          }

          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey) {
            event.preventDefault()
            submit()
          }
        }}
        header={
          <>
            <div data-slot="question-header-top">
              <div data-slot="question-header-title" data-multiline>
                <bdi>{props.request.title}</bdi>
              </div>
            </div>
            <Show when={message()}>
              {(text) => (
                <div data-slot="question-details" data-scrollable>
                  <div data-slot="question-text">
                    <bdi>
                      <LinkedText text={text()} />
                    </bdi>
                  </div>
                </div>
              )}
            </Show>
          </>
        }
        footer={
          <>
            <Button variant="neutral" size="large" disabled={sending()} onClick={() => cancel.mutate()}>
              {language.t("ui.common.dismiss")}
            </Button>
            <div data-slot="question-footer-actions">
              <div data-slot="question-advance">
                <Button variant="submit" size="large" disabled={sending()} onClick={submit}>
                  {language.t("ui.common.submit")}
                </Button>
              </div>
            </div>
          </>
        }
      >
        <div data-slot="elicitation-fields">
          <For each={fields()}>
            {(field) => (
              <div data-slot="elicitation-field">
                <Branch>
                  <Match when={field.type === "boolean" && field}>
                    <Label field={field} />
                    <Switch
                      hideLabel
                      checked={values.flag[field.key] === true}
                      onChange={(checked) => setValues("flag", field.key, checked)}
                      disabled={sending()}
                    >
                      {field.title ?? field.key}
                    </Switch>
                  </Match>
                  <Match when={(field.type === "number" || field.type === "integer") && field}>
                    <Label field={field} />
                    <TextInput
                      type="number"
                      numeric
                      step={field.type === "integer" ? 1 : "any"}
                      value={values.number[field.key] ?? ""}
                      disabled={sending()}
                      aria-label={field.title ?? field.key}
                      onInput={(event) => setValues("number", field.key, event.currentTarget.value)}
                    />
                  </Match>
                  <Match when={field.type === "string" && field.options?.length ? field : undefined}>
                    {(select) => {
                      // An option list the server marks as open ends with the choice that writes a reply by hand.
                      const own = createMemo(() => select().custom === true)
                      const choices = createMemo(() =>
                        own() ? [...(select().options ?? []), ownOption()] : (select().options ?? []),
                      )
                      const picked = createMemo(() =>
                        values.own[select().key]
                          ? ownOption()
                          : select().options?.find((option) => option.value === values.text[select().key]),
                      )

                      return (
                        <>
                          <Label field={select()} />
                          <Select
                            aria-label={select().title ?? select().key}
                            appearance="base"
                            options={choices()}
                            current={picked()}
                            value={(option) => option.value}
                            label={(option) => option.label || option.value}
                            onSelect={(option) => {
                              const key = select().key
                              const free = option?.value === ownValue

                              setValues("own", key, free)
                              setValues("text", key, free ? "" : (option?.value ?? ""))
                            }}
                            placeholder={language.t("session.elicitation.selectPlaceholder")}
                            disabled={sending()}
                          />
                          <Show when={values.own[select().key]}>
                            <TextInput
                              dir="auto"
                              aria-label={language.t("ui.question.custom.answerPlaceholder")}
                              placeholder={language.t("ui.question.custom.answerPlaceholder")}
                              value={values.text[select().key] ?? ""}
                              disabled={sending()}
                              onInput={(event) => setValues("text", select().key, event.currentTarget.value)}
                            />
                          </Show>
                        </>
                      )
                    }}
                  </Match>
                  <Match when={field.type === "string" && field}>
                    {(text) => (
                      <>
                        <Label field={text()} />
                        <TextInput
                          type={inputType(text().format)}
                          value={values.text[text().key] ?? ""}
                          placeholder={text().placeholder}
                          disabled={sending()}
                          aria-label={text().title ?? text().key}
                          onInput={(event) => setValues("text", text().key, event.currentTarget.value)}
                        />
                      </>
                    )}
                  </Match>
                  <Match when={field.type === "multiselect" && field}>
                    {(multi) => (
                      <>
                        <Label field={multi()} />
                        <For each={multi().options}>
                          {(option) => (
                            <Checkbox
                              checked={(values.list[multi().key] ?? []).includes(option.value)}
                              disabled={sending()}
                              onChange={(checked) =>
                                setValues("list", multi().key, (current = []) =>
                                  checked
                                    ? [...current, option.value]
                                    : current.filter((value) => value !== option.value),
                                )
                              }
                            >
                              {option.label}
                            </Checkbox>
                          )}
                        </For>
                      </>
                    )}
                  </Match>
                  <Match when={field.type === "external" && field}>
                    {(external) => (
                      <>
                        <Label field={external()} />
                        <div data-slot="elicitation-external">
                          <span data-slot="elicitation-url">{external().url}</span>
                          <Button
                            variant="neutral"
                            size="small"
                            disabled={sending()}
                            onClick={() => platform.openExternal(external().url)}
                          >
                            {language.t("common.open")}
                          </Button>
                        </div>
                      </>
                    )}
                  </Match>
                </Branch>
              </div>
            )}
          </For>
        </div>
      </DockPrompt>
    </div>
  )
}

function Label(props: { field: Field }) {
  return (
    <Show when={props.field.title || props.field.description}>
      <div data-slot="elicitation-label">
        <Show when={props.field.title}>
          <span data-slot="elicitation-title">{props.field.title}</span>
        </Show>
        <Show when={props.field.description}>
          {(description) => (
            <span data-slot="elicitation-description">
              <LinkedText text={description()} />
            </span>
          )}
        </Show>
      </div>
    </Show>
  )
}

function inputType(format: FormStringField["format"]) {
  return format ? inputTypes[format] : "text"
}
