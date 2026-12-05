import type { PostingCard } from '../../postings/types/postingCard'

export type HomeCardIntent = { kind: 'follow-up' | 'application'; card: PostingCard; workspaceFile?: string }

export type ApplicationHistoryDateRange = 'all' | 30 | 90
export type ApplicationHistoryStatusFilter = 'all' | ApplicationStatus
export type HomeApplicationHistoryReturn = {
  applicationId: string; versionFilter: string; dateRange: ApplicationHistoryDateRange; statusFilter: ApplicationHistoryStatusFilter
  expectedCardKey?: string
  workspaceFile?: string
}
export type ApplicationActivityIntent = {
  kind: 'application'; cardKey: string; title: string | null; missing: boolean; returnTo: HomeApplicationHistoryReturn
}
export type ActivityIntent = { kind: 'job'; card: PostingCard } | ApplicationActivityIntent

export type ApplicationStatus = 'applied' | 'interviewing' | 'offer' | 'rejected' | 'withdrawn'
export type ApplicationStatusChange = { change_id: string; expected_updated_at: string; status: ApplicationStatus }
export type ApplicationStatusChangeReceipt = {
  change_id: string; application_id: string; card_key: string; status: ApplicationStatus; occurred_at: string
}
export type EventKind = 'interview' | 'deadline' | 'other'
export type ActivityKind = 'card_saved' | 'card_updated' | 'task_completed' | 'application_recorded'
  | 'application_status_changed' | 'event_recorded' | 'event_adjusted'
export type CreateTaskRequest = { task_id: string; title: string; due_on?: string | null }
export type Task = CreateTaskRequest & { due_on: string | null; created_at: string; completed_at: string | null }
export type CreateEventRequest = {
  event_id: string; kind: EventKind; title: string; starts_at: string
  ends_at?: string | null; card_key?: string | null; cancelled?: boolean
  application_id?: string | null
}
export type ScheduleEvent = CreateEventRequest & {
  ends_at: string | null; card_key: string | null; cancelled: boolean; created_at: string; revision?: number
}
export type EventCreationReceipt = { creation: CreateEventRequest; event: ScheduleEvent }
export type AdjustEventRequest = Partial<Omit<CreateEventRequest, 'event_id' | 'application_id'>> & {
  expected_revision?: number; adjustment_id?: string
}
export type ApplicationAssessment = { match_id: string; revision: number }
export type CreateApplicationRequest = {
  application_id: string; card_key: string; applied_on: string; status?: ApplicationStatus
  cv_version?: string | null; cover_letter_version?: string | null
  cv_text?: string | null; cover_letter_text?: string | null
  assessment?: ApplicationAssessment | null
}
export type ApplicationRecord = Omit<CreateApplicationRequest, 'cv_text' | 'cover_letter_text'> & {
  status: ApplicationStatus; created_at: string; updated_at: string
  has_cv_text?: true; has_cover_letter_text?: true
}
export type ApplicationMaterials = {
  application_id: string
  cv_version: string | null; cover_letter_version: string | null
  cv_text: string | null; cover_letter_text: string | null
}
export type ActivityEvent = {
  event_id: string; kind: ActivityKind; occurred_at: string; subject_key: string; card_key: string | null
}
export type ActivityLinkedJob = { card_key: string; card_title: string | null; card_missing: boolean }
export type ActivityApplicationStatus = {
  event_id: string; status: ApplicationStatus
  cv_version?: string | null; cover_letter_version?: string | null
  application_id?: string; applied_on?: string; assessment?: ApplicationAssessment | null
  transition_origin?: { application_id: string; transition_id: string }
}
export type ActivityApplicationDetail = ActivityLinkedJob & {
  application_id: string; company: string | null; applied_on: string; status: ApplicationStatus
  next_interview: Pick<ScheduleEvent, 'event_id' | 'title' | 'starts_at'> | null
}
export type HomeActivityData = {
  events: ActivityEvent[]; recording_started_at: string | null; linked_jobs?: ActivityLinkedJob[]
  application_statuses?: ActivityApplicationStatus[]
  application_detail?: ActivityApplicationDetail | null
  interview_origins?: {
    activity_id: string; event_id: string; application_id: string; title?: string; starts_at?: string; adjusted_revision?: number; cancelled?: boolean
    recorded_title?: string; recorded_starts_at?: string; recorded_cancelled?: boolean
  }[]
}
export type EventView = { event: ScheduleEvent; card_missing: boolean }
export type BriefJob = { card_key: string; title: string; deadline: string | null; hourly_eur: boolean; suggested_task_id: string | null }
export type HomeOverview = {
  today: { tasks: Task[]; completed_count: number; completed_tasks: Task[]; events: EventView[] }
  upcoming: { events: EventView[]; tasks: Task[] }
  your_search: { active: number; awaiting_reply: number; interviews: number }
  applications: { record: ApplicationRecord; card_missing: boolean; card_title?: string | null }[]
  recent_jobs: { card: PostingCard; application: ApplicationRecord | null }[]
  saved_jobs?: BriefJob[]
  brief_interviews?: EventView[]
  recent_activity: { event: ActivityEvent; card_missing: boolean }[]
  ai_usage: {
    status: 'not_recorded'; tokens: null; estimated_cost_usd: null
    providers: {
      provider_key: string; display_name: string; provider: string; monthly_budget_usd: number | null
      budget_status: 'not_set' | 'zero' | 'set'
    }[]
  }
}
export type OverviewWindow = {
  today: string; day_start: string; day_end: string; upcoming_end: string; interviews_end: string
}
