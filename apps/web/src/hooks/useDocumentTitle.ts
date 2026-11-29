import { useEffect } from 'react';

/** Names the tab, history entry and window after the page: "Cases – Ear Witness". */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} – Ear Witness` : 'Ear Witness';
  }, [title]);
}
