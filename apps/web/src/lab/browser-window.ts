// A second browser window that the lab's page draws into.

// Opens the named window with the lab's styles, or returns it when it is already open. Call it from a click, or the
// browser blocks it; null means it was blocked.
export function openToolWindow(name: string, widthPixels: number, heightPixels: number): Window | null {
  const view = window.open("", name, `popup,width=${widthPixels},height=${heightPixels}`);

  if (view !== null && view.document.head.childElementCount === 0) {
    view.document.documentElement.lang = "en";

    for (const style of document.querySelectorAll("link[rel='stylesheet'], style")) {
      view.document.head.append(view.document.importNode(style, true));
    }
  }

  view?.focus();
  return view;
}

export function labelToolWindow(view: Window, title: string, theme: string): void {
  view.document.title = title;
  view.document.documentElement.dataset.theme = theme;
}
