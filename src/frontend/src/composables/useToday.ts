// Today's date as a local `YYYY-MM-DD`, kept current: it changes when the clock passes midnight, so a "today" label that was true
// when the page opened does not stay on screen the next day.
import { onUnmounted, ref } from 'vue';

export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function useToday() {
  const today = ref(localDay(new Date()));
  let timer: ReturnType<typeof setTimeout> | null = null;
  function schedule() {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    timer = setTimeout(() => {
      today.value = localDay(new Date());
      schedule();
    }, midnight.getTime() - now.getTime());
  }
  schedule();
  onUnmounted(() => {
    if (timer) clearTimeout(timer);
  });
  return today;
}
