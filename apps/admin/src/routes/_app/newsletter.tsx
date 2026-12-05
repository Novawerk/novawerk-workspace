import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { NewspaperIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@nw/ui/compound/empty-state"
import { PageHeader } from "@nw/ui/compound/page-header"
import { Badge } from "@nw/ui/core/components/ui/badge"
import { Button } from "@nw/ui/core/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nw/ui/core/components/ui/dialog"
import { Input } from "@nw/ui/core/components/ui/input"
import { Skeleton } from "@nw/ui/core/components/ui/skeleton"
import { Textarea } from "@nw/ui/core/components/ui/textarea"

import { FormField } from "@/components/form-field"
import { ConfirmAction } from "@/components/inbox/confirm-action"
import { Page } from "@/components/page"
import { errorMessage, issueFor } from "@/lib/errors"
import { formatDateTime, formatRelative } from "@/lib/format"
import {
  newsletterAudienceQueryOptions,
  newsletterIssuesQueryOptions,
  useDeleteNewsletterIssue,
  useSaveNewsletterIssue,
  useSendNewsletterIssue,
  useTestNewsletterIssue,
} from "@/lib/queries"
import type { NewsletterIssue } from "@/lib/types"

type Search = { id?: string }

export const Route = createFileRoute("/_app/newsletter")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    id: typeof search.id === "string" && search.id ? search.id : undefined,
  }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(newsletterIssuesQueryOptions),
      context.queryClient.ensureQueryData(newsletterAudienceQueryOptions),
    ]),
  component: NewsletterPage,
})

const STATUS: Record<NewsletterIssue["status"], { label: string; className: string }> = {
  draft: { label: "Draft", className: "text-muted-foreground" },
  sending: { label: "Sending", className: "border-warning/25 bg-warning/10 text-warning" },
  sent: { label: "Sent", className: "border-success/25 bg-success/10 text-success" },
}

function IssueStatus({ status }: { status: NewsletterIssue["status"] }) {
  const { label, className } = STATUS[status]
  return (
    <Badge variant="outline" className={className}>
      {label}
    </Badge>
  )
}

function NewsletterPage() {
  const { id } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data = [], isPending } = useQuery(newsletterIssuesQueryOptions)
  const { data: audience } = useQuery(newsletterAudienceQueryOptions)
  const [adding, setAdding] = React.useState(false)
  const open = id ? data.find((i) => i.id === id) : undefined
  const confirmed = audience?.confirmed ?? 0

  return (
    <Page
      header={
        <PageHeader
          eyebrow="Organisation"
          title="Newsletter"
          description={`Write an issue, send a test to yourself, then approve it once: it goes to every confirmed subscriber (${confirmed} now), each with their own unsubscribe link.`}
          actions={
            <Button onClick={() => setAdding(true)}>
              <PlusIcon /> New issue
            </Button>
          }
        />
      }
    >
      {isPending ? (
        <Skeleton className="h-20 w-full rounded-lg" />
      ) : data.length === 0 ? (
        <EmptyState
          icon={<NewspaperIcon />}
          title="No issues yet"
          description="The first one could say what we shipped this month and which tasks are open."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {data.map((issue) => (
            <li key={issue.id}>
              <button
                type="button"
                onClick={() => void navigate({ search: { id: issue.id } })}
                className="flex w-full flex-col gap-1 rounded-lg border bg-card px-4 py-3 text-left text-sm shadow-xs outline-none hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <IssueStatus status={issue.status} />
                  <span className="truncate font-medium">{issue.subject}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {issue.status === "draft"
                    ? `Edited ${formatRelative(issue.updatedAt)}`
                    : `${issue.deliveries.sent} sent${issue.deliveries.failed ? `, ${issue.deliveries.failed} failed` : ""}` +
                      (issue.sentAt ? ` · ${formatRelative(issue.sentAt)}` : "")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Plain text: a blank line starts a new paragraph, and links that start with https:// become links. A sent issue
        can't be changed. We count sends only: no open or click tracking.
      </p>
      {adding && (
        <IssueDialog
          confirmed={confirmed}
          onClose={(created) => {
            setAdding(false)
            if (created) void navigate({ search: { id: created } })
          }}
        />
      )}
      {open && <IssueDialog key={open.id} issue={open} confirmed={confirmed} onClose={() => void navigate({ search: {} })} />}
    </Page>
  )
}

/** Write (no `issue`), edit, test and send an issue. A sent one opens read-only. */
function IssueDialog({
  issue,
  confirmed,
  onClose,
}: {
  issue?: NewsletterIssue
  confirmed: number
  onClose: (createdId?: string) => void
}) {
  const save = useSaveNewsletterIssue()
  const remove = useDeleteNewsletterIssue()
  const test = useTestNewsletterIssue()
  const send = useSendNewsletterIssue()
  const [subject, setSubject] = React.useState(issue?.subject ?? "")
  const [body, setBody] = React.useState(issue?.body ?? "")
  const editable = !issue || issue.status === "draft"
  const dirty = !issue || subject !== issue.subject || body !== issue.body

  const saveDraft = (then?: (saved: NewsletterIssue) => void) =>
    save.mutate(issue ? { id: issue.id, patch: { subject, body } } : { input: { subject, body } }, {
      onSuccess: (saved) => {
        if (then) return then(saved)
        toast.success(issue ? "Saved" : "Draft saved")
        if (!issue) onClose(saved.id)
      },
      onError: (err) => {
        if (!issueFor(err, "subject") && !issueFor(err, "body")) toast.error("We couldn't save it", { description: errorMessage(err) })
      },
    })

  const sendTest = () => {
    if (!issue) return
    const go = () =>
      test.mutate(issue.id, {
        onSuccess: ({ to }) => toast.success(`Test sent to ${to}`),
        onError: (err) => toast.error("The test didn't go out", { description: errorMessage(err) }),
      })
    if (dirty) saveDraft(go)
    else go()
  }

  const approveAndSend = () => {
    if (!issue) return
    send.mutate(
      { id: issue.id, recipients: confirmed },
      {
        onSuccess: (p) => {
          if (p.status === "sent") toast.success(`Sent to ${p.sent} ${p.sent === 1 ? "subscriber" : "subscribers"}`)
          else toast.error(`${p.sent} sent, ${p.failed} failed`, { description: p.error ?? "Open it and press Send again to retry." })
          if (p.status === "sent") onClose()
        },
        onError: (err) => toast.error("It didn't send", { description: errorMessage(err) }),
      },
    )
  }

  const onDelete = () => {
    if (!issue) return
    remove.mutate(issue.id, {
      onSuccess: () => {
        toast.success("Draft deleted")
        onClose()
      },
      onError: (err) => toast.error("We couldn't delete it", { description: errorMessage(err) }),
    })
  }

  const busy = save.isPending || test.isPending || send.isPending || remove.isPending

  return (
    <Dialog open onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            saveDraft()
          }}
          className="contents"
        >
          <DialogHeader>
            <DialogTitle>{issue ? (editable ? "Edit issue" : issue.subject) : "New issue"}</DialogTitle>
            <DialogDescription>
              {!issue
                ? "Save it as a draft first. Then send a test to yourself, and send it when it reads right."
                : issue.status === "draft"
                  ? `A draft. Sending goes to the ${confirmed} confirmed ${confirmed === 1 ? "subscriber" : "subscribers"}.`
                  : issue.status === "sending"
                    ? `Approved ${issue.approvedAt ? formatDateTime(issue.approvedAt) : ""}. ${issue.deliveries.sent} sent, ${issue.deliveries.failed} failed so far. Press Send to go on.`
                    : `Sent ${issue.sentAt ? formatDateTime(issue.sentAt) : ""} to ${issue.deliveries.sent} ${issue.deliveries.sent === 1 ? "subscriber" : "subscribers"}.`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <FormField label="Subject" htmlFor="issue-subject" error={issueFor(save.error, "subject")}>
              <Input
                id="issue-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                readOnly={!editable}
                required
                autoFocus={!issue}
              />
            </FormField>
            <FormField
              label="Text"
              htmlFor="issue-body"
              error={issueFor(save.error, "body")}
              hint="Plain text. A blank line starts a new paragraph. The footer with the unsubscribe link is added for you."
            >
              <Textarea
                id="issue-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                readOnly={!editable}
                required
                className="min-h-64 font-mono text-sm"
              />
            </FormField>
          </div>
          <DialogFooter className="sm:justify-between">
            <div className="flex flex-wrap gap-2">
              {issue?.status === "draft" && (
                <ConfirmAction
                  trigger={
                    <Button type="button" variant="destructive" disabled={busy}>
                      <Trash2Icon /> Delete
                    </Button>
                  }
                  variant="destructive"
                  title="Delete this draft?"
                  description="It hasn't gone to anyone. This can't be undone."
                  confirmLabel="Delete"
                  onConfirm={onDelete}
                />
              )}
              {issue && editable && (
                <Button type="button" variant="outline" onClick={sendTest} disabled={busy}>
                  {test.isPending ? "Sending test…" : "Send me a test"}
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {editable && (
                <Button type="submit" variant={issue ? "outline" : "default"} disabled={busy || !dirty}>
                  {save.isPending ? "Saving…" : issue ? "Save" : "Save draft"}
                </Button>
              )}
              {issue && issue.status !== "sent" && (
                <ConfirmAction
                  trigger={
                    <Button type="button" disabled={busy || dirty || (issue.status === "draft" && confirmed === 0)}>
                      <SendIcon /> {send.isPending ? "Sending…" : issue.status === "draft" ? "Approve and send" : "Send"}
                    </Button>
                  }
                  title={issue.status === "draft" ? `Send to ${confirmed} ${confirmed === 1 ? "subscriber" : "subscribers"}?` : "Go on sending?"}
                  description={
                    issue.status === "draft"
                      ? "This is the approval: it goes out now, to every confirmed subscriber, and can't be called back or edited after."
                      : "It goes to the confirmed subscribers who haven't got it yet. Nobody gets it twice."
                  }
                  confirmLabel={issue.status === "draft" ? "Approve and send" : "Send"}
                  onConfirm={approveAndSend}
                />
              )}
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
