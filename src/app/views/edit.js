// #edit/profile/<profileId>: the resume editor on its own, filling the window (the side panel opens
// it in a pop-up window). Closing it goes to the Career hub.

import { h } from "../ui.js";
import { openEditor } from "../editor/editor.js";

export async function render({ go }, [kind = "profile", id = ""]) {
  setTimeout(() => {
    openEditor({ kind, profileId: id || undefined, fullWindow: true })
      .catch((e) => console.error(e))
      .then(() => go("#profile"));
  });
  return h("div", { class: "page" });
}
