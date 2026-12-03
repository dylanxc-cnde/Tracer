import type { BriefJob } from './types/home'

export type DeadlineJob = BriefJob & { deadline: string }

export function daysUntil(date: string, today: string) {
  return (Date.parse(date) - Date.parse(today)) / 86_400_000
}

export function briefDeadlines(jobs: BriefJob[], today: string) {
  return jobs.filter((job): job is DeadlineJob => Boolean(job.deadline && job.deadline >= today && daysUntil(job.deadline, today) <= 30))
    .sort((a, b) => a.deadline.localeCompare(b.deadline) || a.title.localeCompare(b.title))
}
