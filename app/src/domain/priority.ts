export function taskPriority(value: number = 5) {
  if (!Number.isInteger(value) || value < 1 || value > 10) throw new Error('Приоритет должен быть целым числом от 1 до 10')
  return value
}

export function byPriority(a: { priority?: number }, b: { priority?: number }) {
  return taskPriority(b.priority) - taskPriority(a.priority)
}
