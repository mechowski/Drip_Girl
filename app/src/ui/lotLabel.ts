export function displayLot(country: string, name: string) {
  return !country || country === 'МойСклад' ? name : `${country} / ${name}`
}
