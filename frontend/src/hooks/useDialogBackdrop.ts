import { useEffect, type RefObject } from 'react';

// Require both ends of a click on the backdrop so a drag out never dismisses.
export function useDialogBackdrop(ref: RefObject<HTMLDialogElement | null>, excludePadding = false) {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    let startedOutside = false;
    const isBackdrop = (event: MouseEvent) => {
      if (event.target !== dialog) return false;
      if (!excludePadding) return true;
      const r = dialog.getBoundingClientRect();
      return event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom;
    };
    const start = (event: PointerEvent) => { startedOutside = isBackdrop(event); };
    const finish = (event: MouseEvent) => {
      if (startedOutside && isBackdrop(event)) dialog.close();
      startedOutside = false;
    };
    dialog.addEventListener('pointerdown', start);
    dialog.addEventListener('click', finish);
    return () => {
      dialog.removeEventListener('pointerdown', start);
      dialog.removeEventListener('click', finish);
    };
  }, [ref, excludePadding]);
}
