export function localDateTimeValue(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function scheduledAtUtc(localValue: string): string {
  return new Date(localValue).toISOString();
}
