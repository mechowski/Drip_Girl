// Отдельной вкладки «Производство» больше нет: содержимое живёт в общем
// компоненте ProductionWork и используется в «Лотах» и окне на «Сегодня».
// Старый адрес /production перенаправляет в единый раздел (см. App).
export { ProductionContent as default } from '@/ui/ProductionWork'
