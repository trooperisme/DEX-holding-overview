const vietnamDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" });

export function completedTodayInVietnam(completedAt: Date | undefined, now = new Date()): boolean {
  return Boolean(completedAt && vietnamDate.format(completedAt) === vietnamDate.format(now));
}
