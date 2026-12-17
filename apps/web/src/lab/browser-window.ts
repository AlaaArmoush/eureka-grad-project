// Browser windows that the lab's page draws into.

// A window's own title and address bar, above its page.
const WINDOW_FRAME_PIXELS = 80;

// Opens the named window with the lab's styles, or returns it when it is already open. Call it from a click, or the
// browser blocks it; null means it was blocked. The second window opens below the first, later pairs a little to the
// right, so they don't hide each other.
export function openToolWindow(name: string, widthPixels: number, heightPixels: number, alreadyOpen: number): Window | null {
  const left = window.screenX + 60 + 40 * Math.floor(alreadyOpen / 2);
  const top = window.screenY + 40 + (alreadyOpen % 2) * (heightPixels + WINDOW_FRAME_PIXELS);
  const view = window.open("", name, `popup,width=${widthPixels},height=${heightPixels},left=${left},top=${top}`);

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
